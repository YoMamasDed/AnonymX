import { batch, signal } from '@preact/signals';

import { AccountService, Session, VaultAuthError, VaultBusyError } from '../app/session';
import type { CallInfo } from '../domain/call-service';
import { UserError, type Messenger, type MessengerEvent, type OwnProfile, type Settings } from '../domain/engine';
import type { Group } from '../domain/groups';
import type { Contact, IncomingRequest, OutgoingRequest } from '../domain/types';
import { BrowserRtc } from '../net/rtc';
import type { ConnectionState } from '../net/signaling';
import { PluginHost, type PluginInfo } from '../plugins/host';
import { WorkerRunner, browserWorkerFactory } from '../plugins/runner';
import { forgetRememberedCredentials, loadRememberedCredentials, saveRememberedCredentials } from '../core/remember';
import { VaultCorruptError } from '../core/vault';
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
  try {
    const locked = store.get(REMEMBER_LOCK_KEY) === '1';
    const creds = await loadRememberedCredentials();
    if (!creds) {
      deviceRemembered.value = false;
      return;
    }
    deviceRemembered.value = true;
    rememberUsername(creds.username);
    if (locked) return;
    const s = await accountService().login({ username: creds.username, password: creds.password });
    clearRememberLock();
    await attach(s);
  } catch (e) {
    if (e instanceof VaultAuthError) {
      await forgetRememberedCredentials().catch(() => undefined);
      deviceRemembered.value = false;
    } else if (e instanceof VaultBusyError) {
      notify("Questo account è già aperto in un'altra scheda o finestra.", 'warn');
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
  const invite = route.value.name === 'add' ? route.value.id : undefined;
  navigate(invite ? { name: 'add', id: invite } : { name: 'chats' }, true);
}

export async function signInStandard(
  username: string,
  password: string,
  onProgress?: (f: number) => void,
  options: { rememberDevice?: boolean } = {},
): Promise<void> {
  const s = await accountService().login({ username, password }, onProgress);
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
  unsubscribe?.();
  unsubscribe = null;
  stopPlugins();
  batch(() => {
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
