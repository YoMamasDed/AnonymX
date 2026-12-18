/**
 * Stato condiviso dell'interfaccia: sessione, istantanee del motore, route,
 * preferenze del dispositivo e avvisi.
 *
 * Le preferenze (tema, server, tenda di privacy) stanno in localStorage: sono
 * impostazioni del dispositivo, non segreti. Tutto ciò che riguarda persone e
 * conversazioni sta SOLO nell'archivio cifrato dell'account.
 */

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
import { VaultCorruptError } from '../core/vault';
import { setFormatLocale } from './format';
import { applyDocumentLanguage, translate, type I18nKey } from './i18n';
import { parseHash, toHash, type Route } from './route';
import { applyTheme, loadTheme, saveTheme, type Theme } from './theme';

// ───────────────────────────── Preferenze del dispositivo ─────────────────────────────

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
      // niente: la preferenza vale per questa sessione
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      // niente
    }
  },
};

/**
 * Server di segnalazione predefinito.
 *
 *  - Se in fase di build è stata impostata `VITE_ANONYMX_SERVER` (es. la pagina
 *    pubblicata su GitHub Pages, dove il server di segnalazione vive su
 *    Cloudflare e non sulla stessa origine), vale quella.
 *  - Altrimenti si usa la stessa origine della pagina: `wss://<host>/ws`
 *    (oppure `ws://` in sviluppo locale).
 *
 * L'utente può comunque cambiarlo dal riquadro «Server di segnalazione» nella
 * schermata di accesso: la scelta finisce in localStorage (`ax.server`).
 */
export function defaultServerUrl(): string {
  const configured = import.meta.env.VITE_ANONYMX_SERVER;
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim();
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}/ws`;
}

export const language = signal<string | null>(store.get('ax.lang'));
export const languagePickerOpen = signal(false);

applyDocumentLanguage(language.value);
setFormatLocale(language.value);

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

/**
 * Tenda di privacy: copre l'interfaccia quando l'app esce dal primo piano, così
 * l'anteprima nelle app recenti e le catture dello schermo non mostrano le chat.
 *  - 'off': mai;  'hidden': quando la scheda/app va in secondo piano;
 *  - 'blur': anche quando la finestra perde il focus (più severo, utile sul PC).
 */
export type CurtainMode = 'off' | 'hidden' | 'blur';
const storedCurtain = store.get('ax.curtain');
export const curtainMode = signal<CurtainMode>(storedCurtain === 'off' || storedCurtain === 'blur' ? storedCurtain : 'hidden');
export function setCurtainMode(mode: CurtainMode): void {
  curtainMode.value = mode;
  store.set('ax.curtain', mode);
  if (mode === 'off') curtainVisible.value = false;
}
/** La tenda nera sopra l'interfaccia. */
export const curtainVisible = signal(false);

const storedLock = Number(store.get('ax.autolock') ?? '5');
export const autoLockMinutes = signal(Number.isFinite(storedLock) && storedLock >= 0 && storedLock <= 240 ? storedLock : 5);
export function setAutoLockMinutes(minutes: number): void {
  autoLockMinutes.value = minutes;
  store.set('ax.autolock', String(minutes));
}

export const serverUrl = signal(store.get('ax.server') ?? defaultServerUrl());
export function setServerUrl(url: string): void {
  serverUrl.value = url;
  if (url === defaultServerUrl()) store.remove('ax.server');
  else store.set('ax.server', url);
}

/** Ricordare il nome utente è una scelta esplicita: rivela a chi ha il dispositivo che l'account esiste. */
export const rememberedUsername = signal(store.get('ax.user') ?? '');
export function rememberUsername(name: string | null): void {
  rememberedUsername.value = name ?? '';
  if (name) store.set('ax.user', name);
  else store.remove('ax.user');
}

// ───────────────────────────── Route ─────────────────────────────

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

// ───────────────────────────── Avvisi ─────────────────────────────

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

/** Messaggio da mostrare per un errore, senza dettagli tecnici né dati sensibili. */
export function describeError(e: unknown): string {
  if (e instanceof UserError) return e.message;
  if (e instanceof VaultAuthError) return 'Nome utente o password non validi.';
  if (e instanceof VaultBusyError) return 'Questo account è già aperto in un’altra scheda o finestra di AnonymX. Chiudila e riprova.';
  if (e instanceof VaultCorruptError) return 'I dati salvati su questo dispositivo risultano danneggiati.';
  if (e instanceof Error && e.name === 'QuotaExceededError') return 'Spazio sul dispositivo esaurito.';
  return 'Qualcosa non ha funzionato. Riprova.';
}

/** Esegue un'azione dell'utente e mostra l'errore, se c'è. Ritorna true se è andata a buon fine. */
export async function attempt(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (e) {
    notify(describeError(e), 'error');
    return false;
  }
}

// ───────────────────────────── Sessione e istantanee ─────────────────────────────

export const session = signal<Session | null>(null);
export const connection = signal<ConnectionState>('idle');
export const contacts = signal<Contact[]>([]);
export const groups = signal<Group[]>([]);
export const incoming = signal<IncomingRequest[]>([]);
export const outgoing = signal<OutgoingRequest[]>([]);
export const blockedIds = signal<string[]>([]);
export const ownProfile = signal<OwnProfile | null>(null);
export const ownSettings = signal<Settings | null>(null);
/** Ultimo evento "messaggi cambiati": la vista chat si ricarica se riguarda lei. */
export const messagesChanged = signal<{ contactId: string; n: number }>({ contactId: '', n: 0 });
/** Ultimo evento "messaggi gruppo cambiati": la vista gruppo si ricarica se riguarda lei. */
export const groupMessagesChanged = signal<{ groupId: string; n: number }>({ groupId: '', n: 0 });
/** Cambia a ogni avanzamento di un trasferimento: le bolle degli allegati si ridisegnano leggendo `mediaTransfer`. */
export const transferTick = signal(0);
/** La chiamata vocale in corso (o in arrivo), se c'è. */
export const callInfo = signal<CallInfo | null>(null);

// ───────────────────────────── Plugin ─────────────────────────────

/** I plugin installati (vuoto per gli ospiti e prima dell'ingresso). */
export const pluginList = signal<PluginInfo[]>([]);
/** Cambia quando cambia l'insieme dei filtri attivi: le bolle già disegnate si ricalcolano. */
export const pluginRevision = signal(0);
/** Vero se l'account può usare i plugin (standard, non ospite). */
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

/** Il gestore dei plugin della sessione aperta. */
export function plugins(): PluginHost {
  if (!pluginHost) throw new UserError('Sessione non attiva.');
  return pluginHost;
}

/** Testo da inviare dopo i filtri in uscita (invariato se non ce ne sono). Lancia se un filtro fallisce. */
export async function filterOutgoing(text: string): Promise<string> {
  return pluginHost ? pluginHost.outgoing(text) : text;
}

/** Testo da mostrare dopo i filtri in entrata (mai lancia). */
export async function filterIncoming(text: string): Promise<string> {
  return pluginHost ? pluginHost.incoming(text) : text;
}

/** Quanti filtri in entrata sono attivi (legge `pluginRevision`, così chi lo usa si aggiorna). */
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
      // Senza WebRTC (browser molto vecchi) restano testo e immagini di profilo: il motore lo sa e lo dice.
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
  navigate({ name: 'chats' }, true);
}

export async function signInStandard(username: string, password: string, onProgress?: (f: number) => void): Promise<void> {
  const s = await accountService().login({ username, password }, onProgress);
  await attach(s);
}

export async function createStandard(
  input: { username: string; password: string; displayName: string },
  onProgress?: (f: number) => void,
): Promise<void> {
  const s = await accountService().createStandard(input, onProgress);
  await attach(s);
}

/** Token ospite appena generato: va mostrato all'utente una volta sola, subito dopo l'ingresso. */
export const guestTokenNotice = signal<string | null>(null);

/** Entra come ospite. Con un token lo riusa; senza ne genera uno nuovo e lo propone da salvare. */
export async function signInGuest(token?: string): Promise<void> {
  const s = await accountService().enterGuest(token);
  await attach(s);
  if (token === undefined) guestTokenNotice.value = s.guestToken;
}

/** Cancella gli account locali scaduti (da chiamare all'avvio). */
export async function purgeExpiredAccounts(): Promise<number> {
  return accountService().purgeExpired();
}

export async function signOut(): Promise<void> {
  const s = session.value;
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

/** Il motore della sessione aperta. Le schermate "interne" esistono solo con una sessione. */
export function engine(): Messenger {
  const s = session.value;
  if (!s) throw new UserError('Sessione non attiva.');
  return s.messenger;
}

// Utili alle viste.
export function contactName(c: Pick<Contact, 'alias' | 'name'>): string {
  return c.alias || c.name;
}

export const pendingRequestCount = (): number => incoming.value.length;
export const totalUnread = (): number =>
  contacts.value.reduce((n, c) => n + c.unread, 0) + groups.value.reduce((n, g) => n + (g.muted ? 0 : g.unread), 0);
