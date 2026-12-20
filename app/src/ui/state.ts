import { batch, signal } from '@preact/signals';

import { DeviceService, ensurePrimaryRecord, linkedLocalDevice, linkedRecordOf, type DeviceHooks, type LinkedEvent, type PairRequest, type PairingInfo } from '../app/device-service';
import { AccountService, Session, VaultAuthError, VaultBusyError } from '../app/session';
import { TabChannel } from '../app/tabs';
import { b64u, randomBytes } from '../core/bytes';
import {
  decodePairOffer,
  deviceRecordValid,
  loadLastDeviceUsername,
  loadLocalDevice,
  newLocalDevice,
  platformOf,
  removeLocalDevice,
  safeKeyValueStore,
  saveLocalDevice,
  setLastDeviceUsername,
  type DeviceRecord,
  type LocalDevice,
} from '../core/devices';
import type { CallInfo } from '../domain/call-service';
import { UserError, type Messenger, type MessengerEvent, type OwnProfile, type Settings } from '../domain/engine';
import type { Group } from '../domain/groups';
import type { Contact, IncomingRequest, OutgoingRequest } from '../domain/types';
import { BrowserRtc } from '../net/rtc';
import type { ConnectionState } from '../net/signaling';
import { PluginHost, type PluginInfo } from '../plugins/host';
import { WorkerRunner, browserWorkerFactory } from '../plugins/runner';
import { forgetRememberedCredentials, loadRememberedCredentials, saveRememberedCredentials } from '../core/remember';
import { Vault, VaultCorruptError } from '../core/vault';
import { setFormatLocale } from './format';
import { applyDocumentLanguage, detectBrowserLanguage, translate, type I18nKey } from './i18n';
import { parseHash, toHash, type Route } from './route';
import { applyTheme, loadTheme, saveTheme, type Theme } from './theme';

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
    }
  },
};

export function defaultServerUrl(): string {
  const configured = import.meta.env.VITE_ANONYMX_SERVER;
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim();
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}/ws`;
}

export const language = signal<string | null>(store.get('ax.lang'));
export const languagePickerOpen = signal(false);
export const detectedLanguage = detectBrowserLanguage(
  typeof navigator === 'undefined' ? [] : navigator.languages && navigator.languages.length > 0 ? navigator.languages : [navigator.language],
);

applyDocumentLanguage(language.value ?? detectedLanguage);
setFormatLocale(language.value ?? detectedLanguage);

export function setLanguage(code: string): void {
  const clean = code.trim() || 'en';
  store.set('ax.lang', clean);
  language.value = clean;
  languagePickerOpen.value = false;
  applyDocumentLanguage(clean);
  setFormatLocale(clean);
}

export function openLanguagePicker(): void {
  languagePickerOpen.value = true;
}

export function closeLanguagePicker(): void {
  if (language.value) languagePickerOpen.value = false;
}

export function t(key: I18nKey): string {
  return translate(language.value, key);
}

export const disclaimerAccepted = signal(store.get('ax.ack.v1') !== null);
export function acceptDisclaimer(): void {
  store.set('ax.ack.v1', String(Date.now()));
  disclaimerAccepted.value = true;
}

export const theme = signal<Theme>(loadTheme());
export function setTheme(next: Theme): void {
  theme.value = next;
  saveTheme(next);
  applyTheme(next);
}

export type CurtainMode = 'off' | 'hidden' | 'blur';
const storedCurtain = store.get('ax.curtain');
export const curtainMode = signal<CurtainMode>(storedCurtain === 'off' || storedCurtain === 'blur' ? storedCurtain : 'hidden');
export function setCurtainMode(mode: CurtainMode): void {
  curtainMode.value = mode;
  store.set('ax.curtain', mode);
  if (mode === 'off') curtainVisible.value = false;
}
export const curtainVisible = signal(false);

const DEFAULT_AUTO_LOCK = 5;
const validAutoLock = (minutes: number): boolean => Number.isFinite(minutes) && minutes >= 0 && minutes <= 240;
const storedLock = Number(store.get('ax.autolock') ?? String(DEFAULT_AUTO_LOCK));
export const autoLockMinutes = signal(validAutoLock(storedLock) ? storedLock : DEFAULT_AUTO_LOCK);
const storedLastLock = Number(store.get('ax.autolock.last') ?? '');
export const lastAutoLockMinutes = signal(
  validAutoLock(storedLastLock) && storedLastLock > 0
    ? storedLastLock
    : autoLockMinutes.value > 0
      ? autoLockMinutes.value
      : DEFAULT_AUTO_LOCK,
);
export function setAutoLockMinutes(minutes: number): void {
  const next = validAutoLock(minutes) ? Math.round(minutes) : DEFAULT_AUTO_LOCK;
  autoLockMinutes.value = next;
  store.set('ax.autolock', String(next));
  if (next > 0) {
    lastAutoLockMinutes.value = next;
    store.set('ax.autolock.last', String(next));
  }
}
export function setAutoLockEnabled(enabled: boolean): void {
  if (!enabled) {
    if (autoLockMinutes.value > 0) {
      lastAutoLockMinutes.value = autoLockMinutes.value;
      store.set('ax.autolock.last', String(autoLockMinutes.value));
    }
    setAutoLockMinutes(0);
    return;
  }
  if (autoLockMinutes.value > 0) return;
  setAutoLockMinutes(lastAutoLockMinutes.value > 0 ? lastAutoLockMinutes.value : DEFAULT_AUTO_LOCK);
}

export const serverUrl = signal(store.get('ax.server') ?? defaultServerUrl());
export function setServerUrl(url: string): void {
  serverUrl.value = url;
  if (url === defaultServerUrl()) store.remove('ax.server');
  else store.set('ax.server', url);
}

export const rememberedUsername = signal(store.get('ax.user') ?? '');
export function rememberUsername(name: string | null): void {
  rememberedUsername.value = name ?? '';
  if (name) store.set('ax.user', name);
  else store.remove('ax.user');
}

const REMEMBER_LOCK_KEY = 'ax.remember.locked';
export const deviceRemembered = signal(false);
export const authResuming = signal(false);
let resumeStarted = false;

function clearRememberLock(): void {
  store.remove(REMEMBER_LOCK_KEY);
}

async function applyRememberPreference(username: string, password: string, remember: boolean): Promise<void> {
  try {
    if (remember) {
      await saveRememberedCredentials(username.trim(), password);
      deviceRemembered.value = true;
    } else {
      const had = deviceRemembered.value;
      await forgetRememberedCredentials();
      deviceRemembered.value = false;
      if (had) notify("Questo dispositivo non ricorderà più l'accesso.", 'info');
    }
    clearRememberLock();
  } catch {
    if (remember) notify('Non riesco a ricordare il dispositivo su questo browser.', 'warn');
  }
}

export async function updateRememberedPassword(newPassword: string): Promise<void> {
  if (!deviceRemembered.value) return;
  const username = session.value?.username;
  if (!username) return;
  try {
    const current = await loadRememberedCredentials();
    if (!current || current.username !== username) return;
    await saveRememberedCredentials(username, newPassword);
  } catch {
    return;
  }
}

export async function resumeRememberedSession(): Promise<void> {
  if (resumeStarted) return;
  resumeStarted = true;
  if (session.value) return;
  authResuming.value = true;
  let attemptUser = '';
  try {
    const locked = store.get(REMEMBER_LOCK_KEY) === '1';
    const creds = await loadRememberedCredentials();
    const linked = lastLinkedLocal();
    if (linked) {
      deviceRemembered.value = creds !== null && sameUser(creds.username, linked.username);
      rememberUsername(linked.username);
      clearRememberLock();
      await startLinkedService(linked);
      return;
    }
    if (!creds) {
      deviceRemembered.value = false;
      return;
    }
    deviceRemembered.value = true;
    rememberUsername(creds.username);
    if (locked) return;
    attemptUser = creds.username;
    const s = await accountService().login({ username: creds.username, password: creds.password });
    clearRememberLock();
    await attach(s);
  } catch (e) {
    if (e instanceof VaultAuthError) {
      await forgetRememberedCredentials().catch(() => undefined);
      deviceRemembered.value = false;
      notify("Non riesco a riprendere l'accesso automatico: accedi di nuovo.", 'warn');
    } else if (e instanceof VaultBusyError) {
      if (attemptUser) tabBusy.value = { username: attemptUser, mode: 'busy' };
    } else {
      notify("Non riesco a riprendere l'accesso automatico: accedi di nuovo.", 'warn');
    }
  } finally {
    authResuming.value = false;
  }
}

export { parseHash, toHash } from './route';
export type { Route, SettingsSection } from './route';

export const route = signal<Route>(parseHash(window.location.hash));

window.addEventListener('hashchange', () => {
  route.value = parseHash(window.location.hash);
});

export function navigate(r: Route, replace = false): void {
  const hash = toHash(r);
  if (window.location.hash === hash || (hash === '#/' && window.location.hash === '')) {
    route.value = r;
    return;
  }
  if (replace) window.history.replaceState(null, '', hash);
  else window.history.pushState(null, '', hash);
  route.value = r;
}

export type ToastKind = 'info' | 'ok' | 'warn' | 'error';
export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}
export const toasts = signal<Toast[]>([]);
let toastId = 0;

export function notify(text: string, kind: ToastKind = 'info', ms = 5000): void {
  const id = ++toastId;
  toasts.value = [...toasts.value.slice(-3), { id, kind, text }];
  setTimeout(() => dismissToast(id), ms);
}

export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

export function describeError(e: unknown): string {
  if (e instanceof UserError) return e.message;
  if (e instanceof VaultAuthError) {
    return 'Nome utente o password non validi. Tocca l’occhio per controllare la password: la tastiera del telefono può cambiare maiuscole o aggiungere spazi. L’account è salvato solo su questo dispositivo.';
  }
  if (e instanceof VaultBusyError) return 'Questo account è già aperto in un’altra scheda o finestra di AnonymX. Chiudila e riprova.';
  if (e instanceof VaultCorruptError) return 'I dati salvati su questo dispositivo risultano danneggiati.';
  if (e instanceof Error && e.name === 'QuotaExceededError') return 'Spazio sul dispositivo esaurito.';
  return 'Qualcosa non ha funzionato. Riprova.';
}

export async function attempt(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (e) {
    notify(describeError(e), 'error');
    return false;
  }
}

export const session = signal<Session | null>(null);
export const connection = signal<ConnectionState>('idle');
export const contacts = signal<Contact[]>([]);
export const groups = signal<Group[]>([]);
export const incoming = signal<IncomingRequest[]>([]);
export const outgoing = signal<OutgoingRequest[]>([]);
export const blockedIds = signal<string[]>([]);
export const ownProfile = signal<OwnProfile | null>(null);
export const ownSettings = signal<Settings | null>(null);
export const messagesChanged = signal<{ contactId: string; n: number }>({ contactId: '', n: 0 });
export const groupMessagesChanged = signal<{ groupId: string; n: number }>({ groupId: '', n: 0 });
export const transferTick = signal(0);
export const callInfo = signal<CallInfo | null>(null);

export const pluginList = signal<PluginInfo[]>([]);
export const pluginRevision = signal(0);
export const pluginsAvailable = signal(false);

let pluginHost: PluginHost | null = null;

function startPlugins(s: Session): void {
  pluginHost?.dispose();
  const factory = browserWorkerFactory();
  const host = new PluginHost({
    store: s.pluginStore(),
    createRunner: () => (factory ? new WorkerRunner(factory) : null),
    onChange: () => {
      if (pluginHost !== host) return;
      batch(() => {
        pluginList.value = host.list();
        pluginRevision.value = host.revision;
      });
    },
    onTrouble: (info, reason) =>
      notify(
        info.blocksSending
          ? `Il plugin «${info.name}» non funziona (${reason.replace(/[.\s]+$/, '')}): finché non lo ripari o lo spegni dalle Impostazioni, i messaggi che scrivi non vengono inviati.`
          : `Il plugin «${info.name}» è stato sospeso per i messaggi in entrata perché ${reason}. Puoi riprovarlo dalle Impostazioni.`,
        'warn',
        12000,
      ),
  });
  pluginHost = host;
  batch(() => {
    pluginsAvailable.value = host.available;
    pluginList.value = [];
    pluginRevision.value = 0;
  });
  void host.init().catch(() => notify('Non riesco a leggere i plugin salvati.', 'warn'));
}

function stopPlugins(): void {
  pluginHost?.dispose();
  pluginHost = null;
  batch(() => {
    pluginsAvailable.value = false;
    pluginList.value = [];
    pluginRevision.value = 0;
  });
}

export function plugins(): PluginHost {
  if (!pluginHost) throw new UserError('Sessione non attiva.');
  return pluginHost;
}

export async function filterOutgoing(text: string): Promise<string> {
  return pluginHost ? pluginHost.outgoing(text) : text;
}

export async function filterIncoming(text: string): Promise<string> {
  return pluginHost ? pluginHost.incoming(text) : text;
}

export function incomingFilterCount(): number {
  void pluginRevision.value;
  return pluginHost?.activeCount('incoming') ?? 0;
}

let service: AccountService | null = null;
let serviceUrl = '';

function accountService(): AccountService {
  if (!service || serviceUrl !== serverUrl.value) {
    service = new AccountService({
      serverUrl: serverUrl.value,
      autoStart: false,
      ...(BrowserRtc.supported() ? { messenger: { rtc: new BrowserRtc() } } : {}),
    });
    serviceUrl = serverUrl.value;
  }
  return service;
}

let unsubscribe: (() => void) | null = null;
let pending: { contacts: boolean; groups: boolean; requests: boolean; profile: boolean } = {
  contacts: false,
  groups: false,
  requests: false,
  profile: false,
};
let flushScheduled = false;
let eventCounter = 0;

function flush(): void {
  flushScheduled = false;
  const s = session.value;
  if (!s) return;
  const p = pending;
  pending = { contacts: false, groups: false, requests: false, profile: false };
  const m = s.messenger;
  batch(() => {
    if (p.contacts) contacts.value = m.listContacts();
    if (p.groups) groups.value = m.listGroups();
    if (p.requests) {
      incoming.value = m.listIncoming();
      outgoing.value = m.listOutgoing();
      blockedIds.value = m.listBlocked();
    }
    if (p.profile) {
      ownProfile.value = m.getProfile();
      ownSettings.value = m.getSettings();
    }
  });
}

function schedule(kind: 'contacts' | 'groups' | 'requests' | 'profile'): void {
  pending[kind] = true;
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(flush);
  }
}

function onEvent(e: MessengerEvent): void {
  switch (e.type) {
    case 'status':
      connection.value = e.state;
      break;
    case 'contacts':
      schedule('contacts');
      break;
    case 'groups':
      schedule('groups');
      break;
    case 'requests':
      schedule('requests');
      break;
    case 'profile':
      schedule('profile');
      break;
    case 'messages':
      messagesChanged.value = { contactId: e.contactId, n: ++eventCounter };
      break;
    case 'group-messages':
      groupMessagesChanged.value = { groupId: e.groupId, n: ++eventCounter };
      break;
    case 'transfer':
      transferTick.value++;
      break;
    case 'call':
      callInfo.value = session.value?.messenger.callInfo() ?? null;
      break;
    case 'notice':
      notify(e.text, e.level === 'warn' ? 'warn' : 'info', 9000);
      break;
  }
}

async function attach(s: Session): Promise<void> {
  const m = s.messenger;
  unsubscribe?.();
  unsubscribe = m.subscribe(onEvent);
  batch(() => {
    session.value = s;
    connection.value = m.status;
    contacts.value = m.listContacts();
    groups.value = m.listGroups();
    incoming.value = m.listIncoming();
    outgoing.value = m.listOutgoing();
    blockedIds.value = m.listBlocked();
    ownProfile.value = m.getProfile();
    ownSettings.value = m.getSettings();
    callInfo.value = m.callInfo();
  });
  m.start();
  startPlugins(s);
  if (!s.isGuest && s.username && s.store) {
    try {
      await startPrimaryService(s, s.username, s.userId);
    } catch {
      notify('Non riesco ad attivare il controllo dei dispositivi su questo browser.', 'warn');
    }
  }
  const invite = route.value.name === 'add' ? route.value.id : undefined;
  navigate(invite ? { name: 'add', id: invite } : { name: 'chats' }, true);
  becomeTabLeader();
}

export async function signInStandard(
  username: string,
  password: string,
  onProgress?: (f: number) => void,
  options: { rememberDevice?: boolean } = {},
): Promise<void> {
  let s: Session;
  try {
    s = await accountService().login({ username, password }, onProgress);
  } catch (e) {
    if (e instanceof VaultBusyError) {
      rememberUsername(username.trim());
      tabBusy.value = { username: username.trim(), mode: 'busy' };
    }
    throw e;
  }
  await applyRememberPreference(username, password, options.rememberDevice === true);
  await attach(s);
}

export async function createStandard(
  input: { username: string; password: string; displayName: string },
  onProgress?: (f: number) => void,
  options: { rememberDevice?: boolean } = {},
): Promise<void> {
  const s = await accountService().createStandard(input, onProgress);
  await applyRememberPreference(input.username, input.password, options.rememberDevice === true);
  await attach(s);
}

export const guestTokenNotice = signal<string | null>(null);

export async function signInGuest(token?: string): Promise<void> {
  const s = await accountService().enterGuest(token);
  await attach(s);
  if (token === undefined) guestTokenNotice.value = s.guestToken;
}

export async function purgeExpiredAccounts(): Promise<number> {
  return accountService().purgeExpired();
}

export async function signOut(options: { keepRemembered?: boolean } = {}): Promise<void> {
  const s = session.value;
  if (!options.keepRemembered) {
    await forgetRememberedCredentials().catch(() => undefined);
    deviceRemembered.value = false;
    clearRememberLock();
  }
  tabChannel()?.asLeader(null);
  stopDeviceService();
  unsubscribe?.();
  unsubscribe = null;
  stopPlugins();
  batch(() => {
    pairRequests.value = [];
    pairingOffer.value = null;
    deviceOp.value = null;
    tabBusy.value = null;
    waitingDevice.value = null;
    guestTokenNotice.value = null;
    session.value = null;
    connection.value = 'idle';
    contacts.value = [];
    groups.value = [];
    incoming.value = [];
    outgoing.value = [];
    blockedIds.value = [];
    ownProfile.value = null;
    ownSettings.value = null;
    callInfo.value = null;
  });
  navigate({ name: 'chats' }, true);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  await s?.close();
}

export async function lockForInactivity(): Promise<void> {
  if (!session.value) return;
  if (deviceRemembered.value) store.set(REMEMBER_LOCK_KEY, '1');
  await signOut({ keepRemembered: true });
}

export function engine(): Messenger {
  const s = session.value;
  if (!s) throw new UserError('Sessione non attiva.');
  return s.messenger;
}

export function contactName(c: Pick<Contact, 'alias' | 'name'>): string {
  return c.alias || c.name;
}

export const pendingRequestCount = (): number => incoming.value.length;
export const totalUnread = (): number =>
  contacts.value.reduce((n, c) => n + c.unread, 0) + groups.value.reduce((n, g) => n + (g.muted ? 0 : g.unread), 0);

const REG_TABLE = 'devices';

const deviceStore = safeKeyValueStore({
  getItem: (key) => store.get(key),
  setItem: (key, value) => store.set(key, value),
  removeItem: (key) => store.remove(key),
});

function sameUser(a: string, b: string): boolean {
  return a.normalize('NFKC').trim().toLowerCase() === b.normalize('NFKC').trim().toLowerCase();
}

export const devicesList = signal<DeviceRecord[]>([]);
export const devicesOnline = signal<string[]>([]);
export const devicesSelfId = signal('');
export const devicesLinkState = signal<ConnectionState>('idle');
export const pairingOffer = signal<PairingInfo | null>(null);
export const pairCompleted = signal(0);
export const pairRequests = signal<PairRequest[]>([]);
export type DeviceOp = 'pair-send' | 'promote' | null;
export const deviceOp = signal<DeviceOp>(null);
export type WaitingStatus = 'connecting' | 'waiting' | 'replaced' | 'opening' | 'error';
export const waitingDevice = signal<{ username: string; status: WaitingStatus; error?: string } | null>(null);
export const tabBusy = signal<{ username: string; mode: 'busy' | 'yielded' } | null>(null);
export interface LinkAttempt {
  status: 'requesting' | 'receiving' | 'error';
  error?: string;
}
export const linkAttempt = signal<LinkAttempt | null>(null);
export const tabTakeBusy = signal(false);

let deviceSvc: DeviceService | null = null;
let tabChan: TabChannel | null = null;
let pendingLinkLocal: LocalDevice | null = null;
let pendingLinkText: string | null = null;

function tabChannel(): TabChannel {
  if (!tabChan) tabChan = new TabChannel();
  return tabChan;
}

function lastLinkedLocal(): LocalDevice | null {
  const last = loadLastDeviceUsername(deviceStore);
  if (!last) return null;
  const rec = loadLocalDevice(deviceStore, last);
  return rec && rec.role === 'linked' && rec.primary ? rec : null;
}

function syncDevices(svc: DeviceService | null): void {
  if (!svc || svc !== deviceSvc) {
    batch(() => {
      devicesSelfId.value = '';
      devicesList.value = [];
      devicesOnline.value = [];
      devicesLinkState.value = 'idle';
    });
    return;
  }
  batch(() => {
    devicesSelfId.value = svc.selfId;
    devicesList.value = svc.list();
    devicesOnline.value = svc.onlineIds();
    devicesLinkState.value = svc.state;
    pairRequests.value = svc.pendingRequests();
  });
}

function stopDeviceService(): void {
  const svc = deviceSvc;
  deviceSvc = null;
  if (svc) svc.stop();
  syncDevices(null);
  batch(() => {
    pairRequests.value = [];
    pairingOffer.value = null;
    deviceOp.value = null;
  });
}

function transferError(code?: string): string {
  switch (code) {
    case 'offline':
      return 'Il dispositivo non è raggiungibile: controlla che sia online e riprova.';
    case 'timeout':
      return 'Il dispositivo non ha risposto in tempo. Controlla che sia online e riprova.';
    case 'locked':
      return 'Sul dispositivo di destinazione l’accesso non è sbloccato: aprilo lì e riprova.';
    case 'unavailable':
      return 'Quel dispositivo non può diventare principale.';
    case 'busy':
      return 'C’è già un’operazione in corso: attendi che finisca e riprova.';
    default:
      return 'Non riesco a completare il trasferimento. Riprova.';
  }
}

async function startPrimaryService(s: Session, username: string, userId: string): Promise<void> {
  const vault = s.store;
  if (!vault) return;
  stopDeviceService();
  const stored = loadLocalDevice(deviceStore, username);
  let local: LocalDevice;
  if (stored) {
    local = stored;
  } else {
    const taken = (await vault.list<unknown>(REG_TABLE)).filter(deviceRecordValid).map((r) => r.name);
    local = newLocalDevice(username, 'primary', { platform: platformOf(), taken });
  }
  const rec = await ensurePrimaryRecord(vault, local, Date.now());
  const next: LocalDevice = { ...local, username, role: 'primary', name: rec.name };
  delete next.primary;
  saveLocalDevice(deviceStore, next);
  setLastDeviceUsername(deviceStore, username);
  let svc: DeviceService | null = null;
  const hooks: DeviceHooks = {
    onChange: () => {
      if (svc && deviceSvc === svc) syncDevices(svc);
    },
    onPairRequest: (requests) => {
      if (svc && deviceSvc === svc) pairRequests.value = requests;
    },
    pauseAccount: async () => {
      const cur = session.value;
      if (cur && cur.store === vault) await cur.messenger.pause();
    },
    resumeAccount: async () => {
      const cur = session.value;
      if (cur && cur.store === vault) await cur.messenger.resume();
    },
    onYielded: (user) => {
      if (svc && deviceSvc === svc) void handleYielded(user);
    },
  };
  svc = new DeviceService({
    url: serverUrl.value,
    local: next,
    username,
    userId,
    record: rec,
    vault,
    keyStore: deviceStore,
    baseUrl: `${window.location.origin}${window.location.pathname}`,
    hooks,
  });
  deviceSvc = svc;
  syncDevices(svc);
  await svc.start();
  if (deviceSvc === svc) syncDevices(svc);
  else svc.stop();
}

async function resolveLinkedPass(local: LocalDevice): Promise<string | null> {
  if (local.localPass) return local.localPass;
  const creds = await loadRememberedCredentials().catch(() => null);
  if (creds && sameUser(creds.username, local.username)) return creds.password;
  return null;
}

async function startLinkedService(local: LocalDevice): Promise<void> {
  stopDeviceService();
  const username = local.username;
  let svc: DeviceService | null = null;
  svc = new DeviceService({
    url: serverUrl.value,
    local,
    username,
    userId: '',
    record: linkedRecordOf(local),
    keyStore: deviceStore,
    resolveUnlockPass: async () => {
      const cur = svc ? svc.currentLocal : local;
      return resolveLinkedPass(cur);
    },
    hooks: {
      onChange: () => {
        if (svc && deviceSvc === svc) syncDevices(svc);
      },
      onLinked: (ev) => {
        if (svc && deviceSvc === svc) handleLinkedEvent(svc, ev);
      },
    },
  });
  deviceSvc = svc;
  waitingDevice.value = { username, status: 'connecting' };
  syncDevices(svc);
  await svc.start();
  if (deviceSvc === svc) syncDevices(svc);
  else svc.stop();
}

function handleLinkedEvent(svc: DeviceService, ev: LinkedEvent): void {
  const username = svc.currentLocal.username;
  switch (ev.type) {
    case 'state': {
      if (ev.state === 'online') waitingDevice.value = { username, status: 'waiting' };
      else if (ev.state === 'replaced') waitingDevice.value = { username, status: 'replaced' };
      else if (ev.state === 'rejected') waitingDevice.value = { username, status: 'error', error: 'Il server ha rifiutato la connessione di questo dispositivo.' };
      else if (waitingDevice.value?.status !== 'opening') waitingDevice.value = { username, status: 'connecting' };
      break;
    }
    case 'pair-sent':
      linkAttempt.value = { status: 'requesting' };
      break;
    case 'pair-receiving':
      linkAttempt.value = { status: 'receiving' };
      break;
    case 'pair-rejected': {
      const error =
        ev.reason === 'rejected'
          ? 'Il dispositivo principale ha rifiutato il collegamento.'
          : ev.reason === 'busy'
            ? 'Il dispositivo principale ha già troppe richieste in attesa. Riprova tra poco.'
            : 'Codice non più valido: generane uno nuovo sul dispositivo principale.';
      linkAttempt.value = { status: 'error', error };
      break;
    }
    case 'pair-timeout':
      linkAttempt.value = { status: 'error', error: 'Il dispositivo principale non ha risposto. Controlla che sia online e che il codice non sia scaduto.' };
      break;
    case 'paired':
      pendingLinkLocal = null;
      pendingLinkText = null;
      linkAttempt.value = null;
      waitingDevice.value = { username: ev.username, status: 'waiting' };
      clearRememberLock();
      notify('Dispositivo collegato. I dati sono stati copiati qui: resta in attesa di diventare il principale.', 'ok', 7000);
      break;
    case 'promote-importing':
      waitingDevice.value = { username, status: 'opening' };
      break;
    case 'promote-failed':
      waitingDevice.value = { username, status: 'error', error: 'Non riesco a trasferire i dati su questo dispositivo. Riprova dal dispositivo principale.' };
      break;
    case 'promoted':
      waitingDevice.value = { username, status: 'opening' };
      void finishPromoted(ev.username, ev.password);
      break;
    case 'revoked':
      void finishRevoked(username);
      break;
  }
}

async function finishPromoted(username: string, password: string): Promise<void> {
  stopDeviceService();
  waitingDevice.value = { username, status: 'opening' };
  try {
    const s = await accountService().login({ username, password });
    await saveRememberedCredentials(username, password).catch(() => undefined);
    deviceRemembered.value = true;
    clearRememberLock();
    rememberUsername(username);
    waitingDevice.value = null;
    await attach(s);
    notify('Questo dispositivo è ora il principale.', 'ok');
  } catch (e) {
    waitingDevice.value = { username, status: 'error', error: describeError(e) };
  }
}

async function finishRevoked(username: string): Promise<void> {
  pendingLinkLocal = null;
  pendingLinkText = null;
  stopDeviceService();
  const creds = await loadRememberedCredentials().catch(() => null);
  if (creds && sameUser(creds.username, username)) {
    await forgetRememberedCredentials().catch(() => undefined);
    deviceRemembered.value = false;
  }
  await Vault.destroy(username).catch(() => undefined);
  const last = loadLastDeviceUsername(deviceStore);
  if (last && sameUser(last, username)) setLastDeviceUsername(deviceStore, null);
  if (waitingDevice.value && sameUser(waitingDevice.value.username, username)) waitingDevice.value = null;
  linkAttempt.value = null;
  notify('Questo dispositivo è stato rimosso dal dispositivo principale: i dati locali sono stati cancellati.', 'warn', 8000);
}

async function handleYielded(username: string): Promise<void> {
  const local = deviceSvc?.currentLocal ?? null;
  await signOut({ keepRemembered: true });
  if (local && local.role === 'linked' && local.primary) {
    await startLinkedService(local).catch(() => undefined);
    return;
  }
  tabBusy.value = { username, mode: 'yielded' };
}

function becomeTabLeader(): void {
  const ch = tabChannel();
  if (!ch) return;
  ch.asLeader(async (username) => {
    const s = session.value;
    if (!s || s.isGuest || !s.username || !sameUser(s.username, username)) return false;
    await signOut({ keepRemembered: true });
    tabBusy.value = { username: s.username, mode: 'yielded' };
    return true;
  });
}

export function startPairingOffer(): void {
  const svc = deviceSvc;
  if (!svc) return;
  const info = svc.beginPairing();
  if (info) pairingOffer.value = info;
}

export function cancelPairingOffer(): void {
  pairingOffer.value = null;
  deviceSvc?.cancelPairing();
}

export async function acceptPairRequest(reqId: string): Promise<void> {
  const svc = deviceSvc;
  if (!svc || deviceOp.value) return;
  deviceOp.value = 'pair-send';
  try {
    const res = await svc.acceptPairing(reqId);
    if (res.ok) {
      pairingOffer.value = null;
      pairCompleted.value++;
      notify('Dispositivo collegato e dati copiati.', 'ok');
    } else {
      notify(transferError(res.error), 'error');
    }
  } catch {
    notify('Non riesco a collegare il dispositivo. Riprova.', 'error');
  } finally {
    deviceOp.value = null;
    if (deviceSvc === svc) syncDevices(svc);
  }
}

export async function rejectPairRequest(reqId: string): Promise<void> {
  const svc = deviceSvc;
  if (!svc) return;
  try {
    await svc.rejectPairing(reqId);
  } catch {
    return;
  }
  pairingOffer.value = null;
  if (deviceSvc === svc) syncDevices(svc);
}

export async function renameDevice(id: string, name: string): Promise<boolean> {
  const svc = deviceSvc;
  if (!svc) return false;
  try {
    return await svc.renameDevice(id, name);
  } catch {
    return false;
  }
}

export async function revokeDevice(id: string): Promise<boolean> {
  const svc = deviceSvc;
  if (!svc) return false;
  try {
    return await svc.revokeDevice(id);
  } catch {
    return false;
  }
}

export async function promoteToPrimary(id: string): Promise<void> {
  const svc = deviceSvc;
  if (!svc || deviceOp.value) return;
  deviceOp.value = 'promote';
  try {
    const res = await svc.promoteDevice(id);
    if (!res.ok && deviceSvc === svc) notify(transferError(res.error), 'error');
  } catch {
    if (deviceSvc === svc) notify(transferError(), 'error');
  } finally {
    if (deviceOp.value === 'promote') deviceOp.value = null;
    if (deviceSvc === svc) syncDevices(svc);
  }
}

export async function linkThisDevice(text: string): Promise<boolean> {
  if (linkAttempt.value && linkAttempt.value.status !== 'error') return false;
  const offer = decodePairOffer(text);
  if (!offer) {
    linkAttempt.value = { status: 'error', error: 'Codice di collegamento non valido: copialo per intero dal dispositivo principale.' };
    return false;
  }
  if (Date.now() >= offer.e) {
    linkAttempt.value = { status: 'error', error: 'Codice scaduto: generane uno nuovo sul dispositivo principale.' };
    return false;
  }
  if (session.value) await signOut({ keepRemembered: false });
  const local = linkedLocalDevice(offer, { platform: platformOf(), localPass: b64u(randomBytes(24)) });
  saveLocalDevice(deviceStore, local);
  setLastDeviceUsername(deviceStore, local.username);
  pendingLinkLocal = local;
  pendingLinkText = text;
  rememberUsername(offer.n);
  linkAttempt.value = { status: 'requesting' };
  try {
    await startLinkedService(local);
  } catch {
    removeLocalDevice(deviceStore, local.username);
    pendingLinkLocal = null;
    linkAttempt.value = { status: 'error', error: 'Non riesco ad avviare il collegamento. Riprova.' };
    return false;
  }
  const res = await deviceSvc?.pair(text);
  if (res !== 'sent' && res !== 'busy') {
    stopDeviceService();
    removeLocalDevice(deviceStore, local.username);
    pendingLinkLocal = null;
    linkAttempt.value = { status: 'error', error: 'Codice di collegamento non valido: copialo per intero dal dispositivo principale.' };
    return false;
  }
  return true;
}

export function cancelLinkAttempt(): void {
  const pending = pendingLinkLocal;
  pendingLinkLocal = null;
  pendingLinkText = null;
  if (pending) removeLocalDevice(deviceStore, pending.username);
  stopDeviceService();
  linkAttempt.value = null;
  if (pending) waitingDevice.value = null;
}

export function retryLinkAttempt(): void {
  const text = pendingLinkText;
  if (!text) return;
  if (linkAttempt.value && linkAttempt.value.status !== 'error') return;
  pendingLinkLocal = null;
  void linkThisDevice(text);
}

export function retryWaitingLink(): void {
  const local = lastLinkedLocal();
  if (local) void startLinkedService(local);
}

export async function unlinkThisDevice(): Promise<void> {
  const pending = pendingLinkLocal;
  pendingLinkLocal = null;
  pendingLinkText = null;
  const username = waitingDevice.value?.username ?? pending?.username ?? lastLinkedLocal()?.username ?? '';
  stopDeviceService();
  if (username) {
    await Vault.destroy(username).catch(() => undefined);
    removeLocalDevice(deviceStore, username);
    const creds = await loadRememberedCredentials().catch(() => null);
    if (creds && sameUser(creds.username, username)) {
      await forgetRememberedCredentials().catch(() => undefined);
      deviceRemembered.value = false;
    }
  }
  linkAttempt.value = null;
  waitingDevice.value = null;
}

export async function retryTabBusy(): Promise<void> {
  const b = tabBusy.value;
  if (!b || b.mode !== 'busy') return;
  const creds = await loadRememberedCredentials().catch(() => null);
  if (!creds || !sameUser(creds.username, b.username)) {
    tabBusy.value = null;
    rememberUsername(b.username);
    return;
  }
  try {
    const s = await accountService().login({ username: creds.username, password: creds.password });
    clearRememberLock();
    tabBusy.value = null;
    await attach(s);
  } catch (e) {
    if (!(e instanceof VaultBusyError)) {
      tabBusy.value = null;
      notify("Non riesco a riprendere l'accesso automatico: accedi di nuovo.", 'warn');
    }
  }
}

export function cancelTabBusy(): void {
  const b = tabBusy.value;
  tabBusy.value = null;
  if (b) rememberUsername(b.username);
}

async function openInThisTab(username: string, tries: number): Promise<boolean> {
  const creds = await loadRememberedCredentials().catch(() => null);
  if (!creds || !sameUser(creds.username, username)) {
    tabBusy.value = null;
    rememberUsername(username);
    notify('Inserisci la password per continuare in questa scheda.', 'info');
    return true;
  }
  for (let i = 0; i < tries; i++) {
    try {
      const s = await accountService().login({ username: creds.username, password: creds.password });
      clearRememberLock();
      tabBusy.value = null;
      await attach(s);
      return true;
    } catch (e) {
      if (!(e instanceof VaultBusyError)) {
        tabBusy.value = null;
        notify("Non riesco a riprendere l'accesso automatico: accedi di nuovo.", 'warn');
        return true;
      }
      await new Promise<void>((r) => setTimeout(r, 300));
    }
  }
  return false;
}

export async function takeAccountHere(): Promise<void> {
  const b = tabBusy.value;
  if (!b || tabTakeBusy.value) return;
  tabTakeBusy.value = true;
  try {
    const outcome = await tabChannel().requestTake(b.username);
    if (outcome !== 'yielded') {
      notify("L'altra scheda non ha risposto. Chiudila oppure riprova.", 'warn');
      return;
    }
    if (!(await openInThisTab(b.username, 4))) notify("L'altra scheda non ha ancora rilasciato l'account. Riprova tra un attimo.", 'warn');
  } finally {
    tabTakeBusy.value = false;
  }
}

export async function retakeAccount(): Promise<void> {
  const b = tabBusy.value;
  if (!b || tabTakeBusy.value) return;
  tabTakeBusy.value = true;
  try {
    if (!(await openInThisTab(b.username, 5))) notify("L'account è ancora aperto in un'altra scheda.", 'warn');
  } finally {
    tabTakeBusy.value = false;
  }
}
