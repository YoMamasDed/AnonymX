/**
 * Il motore dell'app: contatti, richieste "cieche", messaggi con conferma di
 * consegna, livelli di relazione, cancellazione reciproca delle chat.
 *
 * Tutto lo stato sta in un `Storage` (Vault cifrato per gli account standard,
 * memoria per gli ospiti). Il motore non conosce l'interfaccia: espone metodi e
 * un flusso di eventi.
 *
 * REGOLE CHE QUI CONTANO
 *  1. Le operazioni che modificano lo stato girano una alla volta (`ops`): niente
 *     aggiornamenti persi tra un gestore di messaggi e un'azione dell'utente.
 *  2. Ogni cifratura/decifratura Signal avviene in una transazione che conferma
 *     INSIEME lo stato del ratchet e le scritture dell'app. Le cache in memoria
 *     si aggiornano solo a conferma avvenuta.
 *  3. Il livello di relazione si applica in RICEZIONE: ciò che non è permesso
 *     viene scartato dal destinatario, qualunque cosa faccia il mittente.
 *  4. Nulla di ciò che arriva dalla rete è fidato: ogni campo è validato, ogni
 *     testo ripulito, ogni errore è silenzioso verso il mittente.
 */

import { b64, b64u, fromB64, fromB64u, type Bytes } from '../core/bytes.js';
import { isGuestNameFor } from '../core/guest.js';
import { decodeUserId, encodeUserId, fingerprintOf, safetyNumber, type Identity } from '../core/identity.js';
import { Mutex } from '../core/mutex.js';
import { open as openEnvelope, seal } from '../core/sealed.js';
import { SignalCore, type SignalTx } from '../core/signal.js';
import type { Storage, VaultOp } from '../core/storage.js';
import { SignalingClient, type ConnectionState, type SignalingOptions } from '../net/signaling.js';
import { BlobReader, deleteBlob, metaTable, purgeContactBlobs, purgeIncomplete, storeBlob } from './blobs.js';
import { CallService, type CallInfo } from './call-service.js';
import { UserError } from './errors.js';
import {
  GroupService,
  type CreateChannelInput,
  type CreateGroupInput,
  type CreatePollInput,
} from './group-service.js';
import type { Group, GroupChannel, GroupChannelKind, GroupMessage, GroupRole } from './groups.js';
import { MediaService, type TransferInfo } from './media-service.js';
import { acceptedMime, capabilityOf, checkOffer, cleanFileName, contentMatches, limitFor, mediaLabel } from './media.js';
import { allowed, canSetLevel, iceTransportPolicy } from './permissions.js';
import type { IceConfig, RtcFactory } from './rtc.js';
import type { RtcHost } from './rtc-host.js';
import { cleanName, cleanText, shortId } from './sanitize.js';
import { msgTable, pad10 } from './tables.js';
import {
  LIMITS,
  MEDIA_LIMITS,
  type Contact,
  type IncomingRequest,
  type Kind,
  type Level,
  type MediaRef,
  type MediaType,
  type MessageStatus,
  type OutboxItem,
  type OutgoingRequest,
  type StoredMessage,
} from './types.js';
import {
  InnerType,
  buildAcceptBody,
  buildRequestBody,
  bundleFromJson,
  bundleToJson,
  decodeInner,
  decodeSigBody,
  encodeAppMessage,
  encodeInner,
  encodeSigBody,
  newId16,
  parseAcceptBody,
  parseAppMessage,
  parseRequestBody,
  type AppMessage,
  type ImageSlot,
  type Inner,
  type MediaOffer,
  type RequestFields,
  type RtcMessage,
} from './wire.js';

// ───────────────────────────── Tipi pubblici ─────────────────────────────

export interface Settings {
  /** "Filtro anti-guest": se falso, il server non ci inoltra nulla dagli ospiti. */
  acceptsGuests: boolean;
  /** Se falso, le richieste di contatto da sconosciuti vengono scartate in silenzio. */
  acceptRequests: boolean;
  /** Scarica da sola foto e note vocali piccole degli Amici (altrimenti serve un tocco). */
  autoDownload: boolean;
  /**
   * Di default allegati e chiamate vanno direttamente da dispositivo a dispositivo (`all`, senza TURN).
   * Se acceso, verso chi non è «Amico Fidato» passa dal relay TURN del server per nascondere il tuo IP.
   */
  useTurnRelay: boolean;
}

const DEFAULT_SETTINGS: Settings = { acceptsGuests: true, acceptRequests: true, autoDownload: true, useTurnRelay: false };

export interface OwnProfile {
  name: string;
  bio: string;
  rev: number;
  hasPfp: boolean;
  hasBanner: boolean;
  pfpMime: string;
  bannerMime: string;
}

export type MessengerEvent =
  | { type: 'status'; state: ConnectionState; detail?: string }
  | { type: 'contacts' }
  | { type: 'requests' }
  | { type: 'messages'; contactId: string }
  | { type: 'profile' }
  /** Avanzamento o esito di un trasferimento di allegato (si legge con `mediaTransfer`). */
  | { type: 'transfer'; contactId: string; blobId: string }
  /** Cambio di stato della chiamata (si legge con `callInfo`). */
  | { type: 'call' }
  /** Elenco gruppi o metadati di un gruppo cambiati. */
  | { type: 'groups' }
  /** Messaggi, reazioni o sondaggi di un gruppo cambiati. */
  | { type: 'group-messages'; groupId: string }
  | { type: 'notice'; level: 'info' | 'warn'; text: string };

export { UserError };

export interface MessengerInit {
  storage: Storage;
  identity: Identity;
  kind: Kind;
  /** Nome iniziale (solo alla prima apertura; per gli ospiti è il nome derivato). */
  displayName: string;
  /** Scalare Curve25519 dell'identità Signal (ospiti: derivato dal token). */
  signalPrivateKey?: Uint8Array;
  serverUrl: string;
  now?: () => number;
  WebSocketImpl?: typeof WebSocket;
  signaling?: Partial<SignalingOptions>;
  /** Cadenza del controllo della coda di invio. */
  tickMs?: number;
  /** Finestra in cui si raggruppano gli ack. */
  ackDelayMs?: number;
  /** WebRTC (RTCPeerConnection in produzione, una versione finta nei test). Senza, niente allegati né chiamate. */
  rtc?: RtcFactory;
  /** Quanto squilla una chiamata prima di scadere, e quanto si aspetta il collegamento audio. */
  callRingMs?: number;
  callConnectMs?: number;
}

/** Un allegato da inviare. `blob` è il contenuto già pronto (le foto vanno ricompresse PRIMA, vedi ui/image.ts). */
export interface MediaInput {
  type: MediaType;
  blob: Blob;
  mime: string;
  /** Nome del file: conta solo per `file`; foto e note vocali partono sempre con un nome generico. */
  name?: string;
  w?: number;
  h?: number;
  durationMs?: number;
  /** Solo per le foto: si apre una volta sola e poi il contenuto sparisce da entrambi i dispositivi. */
  once?: boolean;
}

type Effects = {
  ops: VaultOp[];
  after: Array<() => void>;
  events: MessengerEvent[];
  /**
   * Vero: il mid va confermato al mittente (e ri-confermato se arriva di nuovo).
   * Falso: messaggio di sola conferma, registrato "in silenzio" (un duplicato
   * viene scartato senza altre risposte).
   */
  ack: boolean;
};

/** Stato delle richieste di svuotamento della coda, raggruppate in un solo passaggio. */
interface FlushRequest {
  queued: boolean;
  all: boolean;
  only: Set<string>;
}

function preview(m: { kind: string; text: string; media?: MediaRef }): string {
  if (m.kind === 'media' && m.media) return mediaLabel(m.media.type, m.media.name);
  return [...m.text.replace(/\s+/g, ' ')].slice(0, 60).join('');
}

function sniffImage(b: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}

const newFlushRequest = (): FlushRequest => ({ queued: false, all: false, only: new Set() });

/** Un invio già partito da meno di questo tempo non viene ripetuto da un "svuota ora". */
const RESEND_GUARD_MS = 3000;
/** Quanti invii al massimo per passaggio (il server accetta raffiche da 40). */
const FLUSH_BATCH = 25;
const PRUNE_EVERY_MS = 60 * 60_000;

// ───────────────────────────── Motore ─────────────────────────────

export class Messenger {
  readonly identity: Identity;
  readonly kind: Kind;

  private readonly storage: Storage;
  private readonly signal: SignalCore;
  private readonly ops = new Mutex();
  private client: SignalingClient | null = null;
  private readonly now: () => number;
  private readonly listeners = new Set<(e: MessengerEvent) => void>();

  private readonly contacts = new Map<string, Contact>();
  private readonly incoming = new Map<string, IncomingRequest>();
  private readonly outgoing = new Map<string, OutgoingRequest>();
  private readonly outbox = new Map<string, OutboxItem>();
  private readonly blocked = new Set<string>();
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private profile: OwnProfile;
  private seenReqIds: string[] = [];

  private readonly inflight = new Map<string, string>();
  private tick: ReturnType<typeof setInterval> | null = null;
  private flushReq: FlushRequest = newFlushRequest();
  private lastPrune = 0;
  /** Decifrature fallite consecutive per contatto: solo in memoria (un falso mittente non deve scrivere sul disco). */
  private readonly decryptFailures = new Map<string, number>();
  /** Buste in arrivo accodate in `ops` e non ancora elaborate. */
  private deliverBacklog = 0;
  private inboxFullNotified = false;
  private readonly pendingAcks = new Map<string, Set<string>>();
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly media: MediaService;
  private readonly calls: CallService;
  private readonly groups: GroupService;
  /** Messaggi di segnalazione WebRTC inviati una sola volta: chi vuole sapere se il server non li ha potuti consegnare. */
  private readonly deliveryWatch = new Map<string, { onFailure: (code: string) => void; timer: ReturnType<typeof setTimeout> }>();

  private constructor(private readonly init: MessengerInit) {
    this.identity = init.identity;
    this.kind = init.kind;
    this.storage = init.storage;
    this.signal = new SignalCore(init.storage);
    this.now = init.now ?? (() => Date.now());
    this.profile = {
      name: init.displayName,
      bio: '',
      rev: 1,
      hasPfp: false,
      hasBanner: false,
      pfpMime: '',
      bannerMime: '',
    };
    const host = this.rtcHost();
    this.media = new MediaService({
      ...host,
      storage: init.storage,
      autoDownload: () => this.settings.autoDownload,
      exclusive: (fn) => this.ops.run(fn),
    });
    this.calls = new CallService({
      ...host,
      selfFingerprint: init.identity.fingerprint,
      isOnline: () => this.client?.state === 'online',
      logCall: (contactId, text, options) => this.logSystem(contactId, text, options),
      ...(init.callRingMs !== undefined ? { ringMs: init.callRingMs } : {}),
      ...(init.callConnectMs !== undefined ? { connectMs: init.callConnectMs } : {}),
    });
    this.groups = new GroupService({
      storage: init.storage,
      selfId: init.identity.fingerprint,
      selfKind: init.kind,
      selfName: () => this.profile.name,
      now: this.now,
      getContact: (id) => this.contacts.get(id),
      fanout: async (recipientIds, packet) => {
        for (const cid of recipientIds) {
          if (!this.contacts.has(cid)) continue;
          await this.queueApp(cid, { k: 'grp', g: packet }, { type: 'msg' });
          this.requestFlush(true, cid);
        }
      },
      onGroupsChanged: () => this.emit({ type: 'groups' }),
      onMessagesChanged: (groupId) => this.emit({ type: 'group-messages', groupId }),
      onNotice: (level, text) => this.emit({ type: 'notice', level, text }),
    });
  }

  private rtcHost(): RtcHost {
    return {
      selfKind: this.init.kind,
      now: this.now,
      rtc: this.init.rtc ?? null,
      contact: (id) => this.contacts.get(id),
      iceConfig: (level) => this.iceConfig(level),
      sendRtc: (contactId, msg, ttlMs, onFailure) => this.sendRtc(contactId, msg, ttlMs, onFailure),
      emit: (e) => this.emit(e),
    };
  }

  static async open(init: MessengerInit): Promise<Messenger> {
    const m = new Messenger(init);
    await m.load();
    return m;
  }

  // ───────────── caricamento ─────────────

  private async load(): Promise<void> {
    await this.signal.init(this.init.signalPrivateKey ? { identityPrivateKey: this.init.signalPrivateKey } : {});
    const s = this.storage;
    const [contacts, incoming, outgoing, outbox, blocked, settings, profile, seen] = await Promise.all([
      s.list<Contact>('contacts'),
      s.list<IncomingRequest>('req-in'),
      s.list<OutgoingRequest>('req-out'),
      s.list<OutboxItem>('outbox'),
      s.list<{ id: string }>('blocked'),
      s.get<Settings>('kv', 'settings'),
      s.get<OwnProfile>('kv', 'profile'),
      s.get<{ ids: string[] }>('kv', 'seen-req'),
    ]);
    for (const c of contacts) this.contacts.set(c.id, c);
    for (const r of incoming) this.incoming.set(r.id, r);
    for (const r of outgoing) this.outgoing.set(r.reqId, r);
    for (const i of outbox) this.outbox.set(i.mid, i);
    for (const b of blocked) this.blocked.add(b.id);
    if (settings) this.settings = { ...DEFAULT_SETTINGS, ...settings };
    if (profile) this.profile = profile;
    else await s.put('kv', 'profile', this.profile);
    this.seenReqIds = seen?.ids ?? [];
    await this.pruneExpiredRequests();
    await this.groups.load();
    // Allegati rimasti a metà perché l'app si è chiusa durante un trasferimento.
    await purgeIncomplete(this.storage, this.contacts.keys());
  }

  // ───────────── ciclo di vita ─────────────

  start(): void {
    if (this.client || this.stopped) return;
    const client = new SignalingClient({
      url: this.init.serverUrl,
      identity: this.identity,
      kind: this.kind,
      acceptsGuests: () => this.settings.acceptsGuests,
      ...(this.init.WebSocketImpl ? { WebSocketImpl: this.init.WebSocketImpl } : {}),
      ...this.init.signaling,
    });
    this.client = client;
    client.on('state', (state, detail) => {
      this.emit({ type: 'status', state, ...(detail ? { detail } : {}) });
      if (state === 'online') this.requestFlush(true);
    });
    client.on('deliver', (payload) => {
      // La busta sigillata non è autenticata: chiunque conosca una chiave pubblica può mandarne a volontà. Senza un tetto
      // la coda di elaborazione crescerebbe senza limite. Una busta vera scartata qui non viene confermata, quindi chi
      // l'ha scritta la rimanda: perdere tempo non è mai perdere un messaggio.
      if (this.deliverBacklog >= LIMITS.maxDeliverBacklog) return;
      this.deliverBacklog++;
      void this.ops
        .run(() => this.handleDeliver(payload))
        .catch(() => undefined)
        .finally(() => {
          this.deliverBacklog--;
        });
    });
    client.on('relayError', (code, cid) => this.onRelayError(code, cid));
    client.start();
    this.tick = setInterval(() => this.requestFlush(false), this.init.tickMs ?? 1000);
  }

  stop(): void {
    this.stopped = true;
    this.calls.shutdown();
    this.media.shutdown();
    for (const w of this.deliveryWatch.values()) clearTimeout(w.timer);
    this.deliveryWatch.clear();
    if (this.tick) clearInterval(this.tick);
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.tick = this.ackTimer = null;
    this.client?.stop();
    this.client = null;
    this.listeners.clear();
  }

  /** Dal browser: la rete è tornata o la scheda è tornata in primo piano. */
  nudge(): void {
    this.client?.reconnectNow();
    this.requestFlush(true);
  }

  get status(): ConnectionState {
    return this.client?.state ?? 'idle';
  }

  get turn() {
    return this.client?.turn ?? null;
  }

  subscribe(listener: (e: MessengerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: MessengerEvent): void {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        // Un ascoltatore difettoso non deve rompere il motore.
      }
    }
  }

  // ───────────── lettura ─────────────

  get userId(): string {
    return encodeUserId(this.identity.publicKey);
  }

  get fingerprint(): string {
    return this.identity.fingerprint;
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  getProfile(): OwnProfile {
    return { ...this.profile };
  }

  listContacts(): Contact[] {
    return [...this.contacts.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  getContact(id: string): Contact | undefined {
    return this.contacts.get(id);
  }

  listIncoming(): IncomingRequest[] {
    return [...this.incoming.values()].sort((a, b) => b.receivedAt - a.receivedAt);
  }

  listOutgoing(): OutgoingRequest[] {
    return [...this.outgoing.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  listBlocked(): string[] {
    return [...this.blocked];
  }

  /** Messaggi di una chat, dal più vecchio al più nuovo. `beforeSeq` per paginare all'indietro. */
  async getMessages(contactId: string, options: { beforeSeq?: number; limit?: number } = {}): Promise<StoredMessage[]> {
    const c = this.contacts.get(contactId);
    if (!c) return [];
    const limit = options.limit ?? 50;
    const end = Math.min(options.beforeSeq ?? c.nextSeq, c.nextSeq);
    const out: StoredMessage[] = [];
    // Gli id sono HMAC opachi: si leggono per numero d'ordine, dalla fine verso l'inizio.
    for (let seq = end - 1; seq >= 0 && out.length < limit; seq--) {
      const m = await this.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
      if (m) out.push(m);
      // Il numero d'ordine può avere buchi (messaggi cancellati): non ci si ferma, ma c'è un tetto.
      if (end - seq > limit * 20 + 200) break;
    }
    return out.reverse();
  }

  /**
   * Foto profilo/banner di un contatto: si vedono solo se ci si considera
   * reciprocamente almeno Amici (e nessuno dei due è un ospite).
   */
  async getContactImage(contactId: string, slot: ImageSlot): Promise<{ mime: string; data: Bytes } | undefined> {
    const c = this.contacts.get(contactId);
    if (!c) return undefined;
    if (!allowed('profileImages', c.levelIGive, c.kind, this.kind)) return undefined;
    if (!allowed('profileImages', c.levelTheyGive, c.kind, this.kind)) return undefined;
    const row = await this.storage.get<{ mime: string; data: Bytes }>('img', `${contactId}:${slot}`);
    return row ? { mime: row.mime, data: row.data } : undefined;
  }

  async getOwnImage(slot: ImageSlot): Promise<{ mime: string; data: Bytes } | undefined> {
    const row = await this.storage.get<{ data: Bytes }>('own-img', slot);
    const mime = slot === 'pfp' ? this.profile.pfpMime : this.profile.bannerMime;
    return row && mime ? { mime, data: row.data } : undefined;
  }

  safetyNumberFor(contactId: string): string | null {
    const c = this.contacts.get(contactId);
    return c ? safetyNumber(this.identity.publicKey, fromB64u(c.ed)) : null;
  }

  // ───────────── impostazioni e profilo ─────────────

  async setSettings(patch: Partial<Settings>): Promise<void> {
    return this.ops.run(async () => {
      const next = { ...this.settings, ...patch };
      await this.storage.put('kv', 'settings', next);
      const guestPolicyChanged = next.acceptsGuests !== this.settings.acceptsGuests;
      this.settings = next;
      if (guestPolicyChanged) this.client?.reauthenticate();
      this.emit({ type: 'profile' });
    });
  }

  async setProfile(patch: { name?: string; bio?: string }): Promise<void> {
    if (this.kind === 'guest') return; // nome derivato dalla chiave, nessuna biografia
    return this.ops.run(async () => {
      const next = { ...this.profile };
      if (patch.name !== undefined) next.name = cleanName(patch.name, this.profile.name);
      if (patch.bio !== undefined) next.bio = cleanText(patch.bio, LIMITS.bioChars);
      next.rev = this.profile.rev + 1;
      await this.storage.put('kv', 'profile', next);
      this.profile = next;
      this.emit({ type: 'profile' });
      await this.broadcastProfile();
    });
  }

  async setOwnImage(slot: ImageSlot, data: Uint8Array, mime: string): Promise<void> {
    if (this.kind === 'guest') throw new UserError('Gli ospiti non possono avere foto profilo.');
    const sniffed = sniffImage(data);
    if (!sniffed || sniffed !== mime) throw new UserError("Formato immagine non supportato (usa JPEG, PNG o WebP).");
    if (data.length > LIMITS.imageBytes) throw new UserError(`Immagine troppo grande (massimo ${LIMITS.imageBytes / 1024} KB).`);
    return this.ops.run(async () => {
      const next = {
        ...this.profile,
        rev: this.profile.rev + 1,
        ...(slot === 'pfp' ? { hasPfp: true, pfpMime: mime } : { hasBanner: true, bannerMime: mime }),
      };
      await this.storage.batch([
        { table: 'own-img', id: slot, value: { data: new Uint8Array(data) } },
        { table: 'kv', id: 'profile', value: next },
      ]);
      this.profile = next;
      this.emit({ type: 'profile' });
      await this.broadcastProfile({ image: slot });
    });
  }

  async removeOwnImage(slot: ImageSlot): Promise<void> {
    return this.ops.run(async () => {
      const next = {
        ...this.profile,
        rev: this.profile.rev + 1,
        ...(slot === 'pfp' ? { hasPfp: false, pfpMime: '' } : { hasBanner: false, bannerMime: '' }),
      };
      await this.storage.batch([
        { table: 'own-img', id: slot, delete: true },
        { table: 'kv', id: 'profile', value: next },
      ]);
      this.profile = next;
      this.emit({ type: 'profile' });
      await this.broadcastProfile({ clear: [slot] });
    });
  }

  // ───────────── richieste di contatto ─────────────

  /**
   * Invia una richiesta in "modalità cieca": contiene soltanto nome, un breve
   * testo e il materiale per la sessione cifrata, tutto firmato. Foto profilo e
   * banner NON viaggiano: arrivano (se i livelli lo consentono) solo dopo l'accettazione.
   */
  async requestContact(userIdText: string, text: string, options: { resync?: boolean } = {}): Promise<void> {
    const decoded = decodeUserId(userIdText);
    if (!decoded) throw new UserError('ID utente non valido: controlla di averlo copiato per intero.');
    if (decoded.fingerprint === this.identity.fingerprint) throw new UserError('Questo è il tuo ID.');
    const reqText = cleanText(text.trim(), LIMITS.requestTextChars);

    return this.ops.run(async () => {
      const existing = this.contacts.get(decoded.fingerprint);
      if (existing?.state === 'blocked') throw new UserError('Hai bloccato questo contatto: sbloccalo prima.');
      if (existing && !options.resync) throw new UserError('Questo contatto è già nella tua rubrica.');
      if (this.incoming.has(decoded.fingerprint)) {
        throw new UserError('Questo utente ti ha già inviato una richiesta: la trovi tra quelle ricevute.');
      }
      const wasBlocked = this.blocked.has(decoded.fingerprint);
      for (const o of this.outgoing.values()) {
        if (o.to === decoded.fingerprint) throw new UserError('Hai già inviato una richiesta a questo utente.');
      }
      if (this.outgoing.size >= LIMITS.maxPendingOut) throw new UserError('Troppe richieste in attesa: annullane qualcuna.');

      const now = this.now();
      const reqId = newId16().text;
      const created = await this.signal.transaction(async (tx) => {
        const { bundle, spkId, pkId } = await tx.createBundle();
        const body = buildRequestBody(this.identity, decoded.publicKey, {
          reqId,
          ts: now,
          kind: this.kind,
          name: this.profile.name,
          text: reqText,
          resync: Boolean(options.resync),
          bundle,
        });
        const payload = await seal(decoded.publicKey, encodeInner(InnerType.Request, this.identity.publicKey, body));
        const out: OutgoingRequest = {
          reqId,
          to: decoded.fingerprint,
          toEd: b64u(decoded.publicKey),
          text: reqText,
          ts: now,
          spkId,
          pkId,
          createdAt: now,
          resync: Boolean(options.resync),
        };
        const item: OutboxItem = {
          mid: reqId,
          to: decoded.fingerprint,
          payload: b64(payload),
          createdAt: now,
          expiresAt: now + LIMITS.requestMaxAgeMs,
          attempts: 0,
          nextAt: now,
          type: 'req',
          ref: reqId,
        };
        return {
          result: { out, item },
          ops: [
            { table: 'req-out', id: reqId, value: out },
            { table: 'outbox', id: item.mid, value: item },
            ...(wasBlocked ? [{ table: 'blocked', id: decoded.fingerprint, delete: true } satisfies VaultOp] : []),
          ],
        };
      });
      this.blocked.delete(decoded.fingerprint);
      this.outgoing.set(created.out.reqId, created.out);
      this.outbox.set(created.item.mid, created.item);
      this.emit({ type: 'requests' });
      this.requestFlush(true);
    });
  }

  /** Annulla una richiesta inviata e scarta le chiavi monouso che aveva generato. */
  async cancelRequest(reqId: string): Promise<void> {
    return this.ops.run(async () => {
      const out = this.outgoing.get(reqId);
      if (!out) return;
      await this.signal.transaction(async (tx) => {
        await tx.discardBundle(out.spkId, out.pkId);
        return {
          result: undefined,
          ops: [
            { table: 'req-out', id: reqId, delete: true },
            { table: 'outbox', id: reqId, delete: true },
          ],
        };
      });
      this.outgoing.delete(reqId);
      this.outbox.delete(reqId);
      this.emit({ type: 'requests' });
    });
  }

  /** Accetta una richiesta ricevuta: avvia la sessione cifrata e risponde. */
  async acceptRequest(fingerprint: string): Promise<void> {
    return this.ops.run(async () => {
      const req = this.incoming.get(fingerprint);
      if (!req) throw new UserError('Richiesta non trovata (forse è scaduta).');
      await this.acceptInternal(req, undefined);
      this.requestFlush(true);
    });
  }

  async ignoreRequest(fingerprint: string): Promise<void> {
    return this.ops.run(async () => {
      if (!this.incoming.delete(fingerprint)) return;
      await this.storage.delete('req-in', fingerprint);
      this.inboxFullNotified = false;
      this.emit({ type: 'requests' });
    });
  }

  /** Ignora in un colpo tutte le richieste ricevute (senza bloccare nessuno): per ripulire la casella da un'inondazione. */
  async ignoreAllRequests(): Promise<number> {
    return this.ops.run(async () => {
      const ids = [...this.incoming.keys()];
      if (ids.length === 0) return 0;
      this.incoming.clear();
      await this.storage.batch(ids.map((id): VaultOp => ({ table: 'req-in', id, delete: true })));
      this.inboxFullNotified = false;
      this.emit({ type: 'requests' });
      return ids.length;
    });
  }

  async blockRequest(fingerprint: string): Promise<void> {
    return this.ops.run(async () => {
      this.incoming.delete(fingerprint);
      this.blocked.add(fingerprint);
      await this.storage.batch([
        { table: 'req-in', id: fingerprint, delete: true },
        { table: 'blocked', id: fingerprint, value: { id: fingerprint, at: this.now() } },
      ]);
      this.emit({ type: 'requests' });
    });
  }

  private async pruneExpiredRequests(): Promise<void> {
    const now = this.now();
    for (const [fp, r] of this.incoming) {
      if (now - r.ts > LIMITS.requestMaxAgeMs) {
        this.incoming.delete(fp);
        await this.storage.delete('req-in', fp);
      }
    }
    for (const r of [...this.outgoing.values()]) {
      if (now - r.createdAt > LIMITS.requestMaxAgeMs) {
        this.outgoing.delete(r.reqId);
        this.outbox.delete(r.reqId);
        await this.signal.transaction(async (tx) => {
          await tx.discardBundle(r.spkId, r.pkId);
          return {
            result: undefined,
            ops: [
              { table: 'req-out', id: r.reqId, delete: true },
              { table: 'outbox', id: r.reqId, delete: true },
            ],
          };
        });
      }
    }
  }

  // ───────────── messaggi ─────────────

  async sendText(contactId: string, text: string): Promise<void> {
    const clean = cleanText(text.trim(), LIMITS.messageChars);
    if (clean.length === 0) return;
    return this.ops.run(async () => {
      const c = this.activeContact(contactId);
      const now = this.now();
      await this.queueApp(c.id, { k: 'txt', text: clean, ts: now }, {
        type: 'msg',
        extra: (mid, next) => {
          const { msg, op } = this.append(next, { mid, dir: 'out', ts: now, kind: 'text', text: clean, status: 'queued' });
          return { ops: [op], ref: msg.seq };
        },
      });
      this.emit({ type: 'messages', contactId });
      this.emit({ type: 'contacts' });
      this.requestFlush(true, contactId);
    });
  }

  async markRead(contactId: string): Promise<void> {
    return this.ops.run(async () => {
      const c = this.contacts.get(contactId);
      if (!c || c.unread === 0) return;
      const next = { ...c, unread: 0 };
      await this.storage.put('contacts', c.id, next);
      this.contacts.set(c.id, next);
      this.emit({ type: 'contacts' });
    });
  }

  /** Cancella un messaggio solo da questo dispositivo. Se non era ancora partito, non partirà più. */
  async deleteMessage(contactId: string, seq: number): Promise<void> {
    return this.ops.run(async () => {
      const msg = await this.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
      if (msg?.media) {
        this.media.abortBlob(msg.media.blobId);
        await deleteBlob(this.storage, contactId, msg.media.blobId);
      }
      const ops: VaultOp[] = [{ table: msgTable(contactId), id: pad10(seq), delete: true }];
      const cancelled = [...this.outbox.values()].filter((i) => i.to === contactId && i.type === 'msg' && i.ref === seq);
      for (const item of cancelled) ops.push({ table: 'outbox', id: item.mid, delete: true });
      await this.storage.batch(ops);
      for (const item of cancelled) this.outbox.delete(item.mid);
      this.emit({ type: 'messages', contactId });
    });
  }

  // ───────────── allegati ─────────────

  /**
   * Invia un allegato: lo cifra a blocchi sul disco e ne annuncia l'esistenza nella chat.
   * Il contenuto parte SOLO se e quando il destinatario lo richiede, direttamente da questo dispositivo.
   */
  async sendMedia(contactId: string, input: MediaInput): Promise<void> {
    const c0 = this.activeContact(contactId);
    if (!this.init.rtc) throw new UserError('Questo dispositivo non supporta le connessioni dirette: non può inviare allegati.');
    if (!allowed(capabilityOf(input.type), c0.levelTheyGive, c0.kind, this.kind)) {
      throw new UserError(
        input.type === 'file'
          ? 'Per inviare file serve che questo contatto ti conceda il livello «Amico Fidato».'
          : 'Per inviare foto, video e note vocali serve che questo contatto ti conceda almeno il livello «Amico».',
      );
    }
    const mime = acceptedMime(input.type, input.mime);
    if (mime === null) throw new UserError('Formato non supportato.');
    if (input.once && input.type !== 'image') throw new UserError('La visualizzazione singola vale solo per le foto.');
    const size = input.blob.size;
    if (size < 1) throw new UserError('Il file è vuoto.');
    if (size > limitFor(input.type)) throw new UserError(`File troppo grande (massimo ${Math.round(limitFor(input.type) / (1024 * 1024))} MB per questo tipo).`);
    if (input.type === 'voice' && (input.durationMs ?? 0) > MEDIA_LIMITS.voiceMs) throw new UserError('Nota vocale troppo lunga (massimo 2 minuti).');
    const head = new Uint8Array(await input.blob.slice(0, 32).arrayBuffer());
    if (!contentMatches(input.type, mime, head)) throw new UserError('Il contenuto del file non corrisponde al formato dichiarato.');

    const tid = newId16().text;
    const now = this.now();
    const meta = await storeBlob(this.storage, contactId, { id: tid, type: input.type, now }, input.blob);
    try {
      await this.ops.run(async () => {
        this.activeContact(contactId); // nel frattempo potrebbe essere stato bloccato o cancellato
        const name =
          input.type === 'file' ? cleanFileName(input.name ?? '', 'File') : input.type === 'image' ? 'Foto' : input.type === 'voice' ? 'Nota vocale' : 'Video';
        const dims = input.type === 'image' && input.w && input.h ? { w: Math.round(input.w), h: Math.round(input.h) } : {};
        const ms = (input.type === 'voice' || input.type === 'video') && input.durationMs !== undefined ? { ms: Math.max(0, Math.round(input.durationMs)) } : {};
        const once = input.once === true && input.type === 'image';
        const offer: MediaOffer = { k: 'media', tid, t: input.type, mime, size: meta.size, name, sha: meta.sha, ...dims, ...ms, ...(once ? { once: true } : {}) };
        await this.queueApp(contactId, offer, {
          type: 'msg',
          extra: (mid, next) => {
            const media: MediaRef = {
              blobId: tid,
              mime,
              size: meta.size,
              name,
              type: input.type,
              sha: meta.sha,
              state: 'ready',
              ...dims,
              ...(ms.ms !== undefined ? { durationMs: ms.ms } : {}),
              ...(once ? { once: true } : {}),
            };
            const { msg, op } = this.append(next, { mid, dir: 'out', ts: now, kind: 'media', text: '', status: 'queued', media });
            return { ops: [op, { table: metaTable(contactId), id: tid, value: meta }], ref: msg.seq };
          },
        });
      });
    } catch (e) {
      await deleteBlob(this.storage, contactId, tid).catch(() => undefined);
      throw e;
    }
    this.emit({ type: 'messages', contactId });
    this.emit({ type: 'contacts' });
    this.requestFlush(true, contactId);
  }

  /** Scarica un allegato annunciato (foto, nota vocale, video, file). Lancia UserError con il motivo se non riesce. */
  async fetchMedia(contactId: string, seq: number): Promise<void> {
    return this.media.fetch(contactId, seq);
  }

  /** Interrompe lo scaricamento in corso di un allegato: resta «fallito» e si può riprovare. */
  cancelMedia(blobId: string): void {
    this.media.abortBlob(blobId);
  }

  /** Il contenuto di un allegato già sul disco (nostro o ricevuto e verificato), pronto da mostrare o salvare. */
  async getMediaBlob(contactId: string, seq: number): Promise<{ blob: Blob; media: MediaRef } | undefined> {
    const m = await this.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
    if (!m?.media || m.media.state !== 'ready' || m.media.viewed) return undefined;
    const reader = await BlobReader.open(this.storage, contactId, m.media.blobId);
    if (!reader) return undefined;
    // I file si salvano sempre come dati opachi: il browser non deve mai "aprirli" per conto suo.
    const blob = await reader.toBlob(m.media.type === 'file' ? 'application/octet-stream' : m.media.mime);
    return { blob, media: m.media };
  }

  /**
   * Chiude una foto a visualizzazione singola: ne cancella il contenuto dall'archivio locale e,
   * se era ricevuta, avvisa il mittente perché elimini la sua copia. Un client modificato può
   * comunque salvarla o fotografare lo schermo: è una cortesia, non una protezione DRM.
   */
  async consumeOnceMedia(contactId: string, seq: number): Promise<void> {
    return this.ops.run(async () => {
      const msg = await this.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
      const media = msg?.media;
      if (!msg || !media?.once || media.viewed) return;
      this.media.abortBlob(media.blobId);
      await deleteBlob(this.storage, contactId, media.blobId).catch(() => undefined);
      const next: StoredMessage = { ...msg, media: { ...media, viewed: true } };
      await this.storage.put(msgTable(contactId), pad10(seq), next);
      this.emit({ type: 'messages', contactId });
      if (msg.dir === 'in' && media.tid) {
        // Come un messaggio normale: si ritrasmette finché l'altro non lo conferma, così la
        // ricevuta arriva anche se in quel momento non è online.
        await this.queueApp(contactId, { k: 'viewed', tid: media.tid }, { type: 'msg' });
        this.requestFlush(true, contactId);
      }
    });
  }

  /** Stato di un trasferimento in corso (in ingresso o in uscita), se c'è. */
  mediaTransfer(blobId: string): TransferInfo | undefined {
    return this.media.info(blobId);
  }

  /** Perché è fallito l'ultimo tentativo di scaricare un allegato. */
  mediaError(blobId: string): string | undefined {
    return this.media.lastError(blobId);
  }

  // ───────────── chiamate vocali ─────────────

  startCall(contactId: string): Promise<void> {
    return this.calls.start(contactId);
  }

  acceptCall(): Promise<void> {
    return this.calls.accept();
  }

  declineCall(): void {
    this.calls.decline();
  }

  hangupCall(): void {
    this.calls.hangup();
  }

  setCallMuted(muted: boolean): void {
    this.calls.setMuted(muted);
  }

  callInfo(): CallInfo | null {
    return this.calls.info();
  }

  /** Il flusso audio dell'altro, da collegare a un elemento <audio>. */
  callStream(): MediaStream | null {
    return this.calls.remoteStream();
  }

  // ───────────── Gruppi & Spazi cifrati E2EE ─────────────

  listGroups(): Group[] {
    return this.groups.listGroups();
  }

  getGroup(groupId: string): Group | undefined {
    return this.groups.getGroup(groupId);
  }

  async getGroupMessages(groupId: string, channelId?: string, opts?: { limit?: number }): Promise<GroupMessage[]> {
    return this.groups.getMessages(groupId, channelId, opts);
  }

  async createGroup(input: CreateGroupInput): Promise<Group> {
    return this.ops.run(() => this.groups.createGroup(input));
  }

  async updateGroup(
    groupId: string,
    patch: { name?: string; description?: string; icon?: string; color?: string },
  ): Promise<void> {
    return this.ops.run(() => this.groups.updateGroup(groupId, patch));
  }

  async addGroupMember(groupId: string, contactId: string): Promise<void> {
    return this.ops.run(() => this.groups.addMember(groupId, contactId));
  }

  async removeGroupMember(groupId: string, memberId: string): Promise<void> {
    return this.ops.run(() => this.groups.removeMember(groupId, memberId));
  }

  async setGroupMemberRole(groupId: string, memberId: string, role: GroupRole, customRole?: string): Promise<void> {
    return this.ops.run(() => this.groups.setMemberRole(groupId, memberId, role, customRole));
  }

  async createGroupChannel(groupId: string, input: CreateChannelInput): Promise<GroupChannel> {
    return this.ops.run(() => this.groups.createChannel(groupId, input));
  }

  async updateGroupChannel(
    groupId: string,
    channelId: string,
    patch: { name?: string; topic?: string; kind?: GroupChannelKind; slowmodeSec?: number; ttlSec?: number },
  ): Promise<void> {
    return this.ops.run(() => this.groups.updateChannel(groupId, channelId, patch));
  }

  async deleteGroupChannel(groupId: string, channelId: string): Promise<void> {
    return this.ops.run(() => this.groups.deleteChannel(groupId, channelId));
  }

  async sendGroupMessage(groupId: string, channelId: string, text: string, replyToId?: string): Promise<GroupMessage> {
    return this.ops.run(() => this.groups.sendMessage(groupId, channelId, text, replyToId));
  }

  async sendGroupPoll(groupId: string, channelId: string, input: CreatePollInput): Promise<GroupMessage> {
    return this.ops.run(() => this.groups.sendPoll(groupId, channelId, input));
  }

  async editGroupMessage(groupId: string, channelId: string, msgId: string, text: string): Promise<void> {
    return this.ops.run(() => this.groups.editMessage(groupId, channelId, msgId, text));
  }

  async deleteGroupMessage(groupId: string, channelId: string, msgId: string): Promise<void> {
    return this.ops.run(() => this.groups.deleteMessage(groupId, channelId, msgId));
  }

  async toggleGroupReaction(groupId: string, channelId: string, msgId: string, emoji: string): Promise<void> {
    return this.ops.run(() => this.groups.toggleReaction(groupId, channelId, msgId, emoji));
  }

  async voteGroupPoll(groupId: string, channelId: string, msgId: string, optionIds: string[]): Promise<void> {
    return this.ops.run(() => this.groups.votePoll(groupId, channelId, msgId, optionIds));
  }

  async closeGroupPoll(groupId: string, channelId: string, msgId: string): Promise<void> {
    return this.ops.run(() => this.groups.closePoll(groupId, channelId, msgId));
  }

  async toggleGroupPin(groupId: string, channelId: string, msgId: string): Promise<void> {
    return this.ops.run(() => this.groups.togglePin(groupId, channelId, msgId));
  }

  async markGroupChannelRead(groupId: string, channelId: string): Promise<void> {
    return this.ops.run(() => this.groups.markChannelRead(groupId, channelId));
  }

  async setGroupMuted(groupId: string, muted: boolean): Promise<void> {
    return this.ops.run(() => this.groups.setGroupMuted(groupId, muted));
  }

  async leaveGroup(groupId: string): Promise<void> {
    return this.ops.run(() => this.groups.leaveGroup(groupId));
  }

  // ───────────── WebRTC: segnalazione e configurazione ICE ─────────────

  /**
   * Server ICE per parlare con un contatto a cui concediamo `level`.
   * Di default allegati e chiamate vanno direttamente da dispositivo a dispositivo (`all`, nessun
   * server relay TURN in mezzo). Se l'utente attiva «Nascondi IP con relay» in Impostazioni → Privacy,
   * verso chi non è «Amico Fidato» si passa solo dal TURN (`relay`).
   */
  private async iceConfig(level: Level): Promise<IceConfig> {
    const client = this.client;
    if (!client || client.state !== 'online') throw new UserError('Sei offline: riprova tra poco.');
    if (!this.settings.useTurnRelay) {
      return { policy: 'all', servers: [] };
    }
    const policy = iceTransportPolicy(level);
    let turn = client.turn;
    // Le credenziali durano un'ora: se stanno per scadere se ne chiedono di nuove (senza ricollegarsi).
    if (turn && client.turnExpiresInMs() < 15 * 60_000) turn = (await client.refreshTurn()) ?? turn;
    if (!turn) {
      if (policy === 'relay') {
        throw new UserError(
          "Hai attivato «Nascondi IP con relay», ma questo server non offre un relay TURN. Disattivalo in Impostazioni → Privacy per collegarti direttamente, oppure imposta il contatto come «Amico Fidato».",
        );
      }
      return { policy, servers: [] };
    }
    return { policy, servers: [{ urls: turn.uris, username: turn.username, credential: turn.credential }] };
  }

  /** Cifra e accoda UN messaggio di segnalazione; non viene ritentato e scade presto. */
  private async sendRtc(contactId: string, msg: RtcMessage, ttlMs: number, onFailure?: (code: string) => void): Promise<void> {
    const { mid } = await this.ops.run(async () => {
      const c = this.contacts.get(contactId);
      if (!c || c.state !== 'active') throw new UserError('Contatto non disponibile.');
      return this.queueApp(contactId, msg, { type: 'ctrl', ttlMs });
    });
    if (onFailure) {
      const timer = setTimeout(() => this.deliveryWatch.delete(mid), 20_000);
      this.deliveryWatch.set(mid, { onFailure, timer });
    }
    this.requestFlush(true, contactId);
  }

  /** Aggiunge una riga di sistema alla chat (es. «Chiamata vocale · 1:23»). */
  private async logSystem(contactId: string, text: string, options: { missed?: boolean } = {}): Promise<void> {
    return this.ops.run(async () => {
      const c0 = this.contacts.get(contactId);
      if (!c0) return;
      const next: Contact = { ...c0 };
      const { op } = this.append(next, { mid: newId16().text, dir: 'sys', ts: this.now(), kind: 'system', text });
      if (options.missed) next.unread++;
      await this.storage.batch([op, { table: 'contacts', id: next.id, value: next }]);
      this.contacts.set(next.id, next);
      this.emit({ type: 'messages', contactId });
      this.emit({ type: 'contacts' });
    });
  }

  // ───────────── contatti ─────────────

  async setLevel(contactId: string, level: Level): Promise<void> {
    return this.ops.run(async () => {
      const c = this.activeContact(contactId);
      const check = canSetLevel(level, c.verified, c.kind);
      if (!check.ok) throw new UserError(check.reason ?? 'Livello non consentito.');
      if (c.levelIGive === level) return;
      await this.queueApp(c.id, { k: 'lvl', level }, {
        type: 'msg',
        update: (next) => {
          next.levelIGive = level;
        },
        // Scendendo sotto "Amico" le sue immagini non servono più: via anche dal disco.
        ...(allowed('profileImages', level, c.kind, this.kind)
          ? {}
          : { extra: (_mid: string, next: Contact) => ({ ops: this.dropImages(next) }) }),
      });
      this.emit({ type: 'contacts' });
      // Abbassare il livello ferma subito ciò che non è più permesso (scaricamenti, chiamata in corso).
      if (!allowed('media', level, c.kind, this.kind)) this.media.abortContact(c.id);
      if (!allowed('voiceCall', level, c.kind, this.kind)) this.calls.abortContact(c.id);
      await this.sendProfileImagesIfEligible(contactId);
      this.requestFlush(true, contactId);
    });
  }

  /** Il numero di sicurezza è stato confrontato di persona: sblocca l'Amico Fidato. */
  async setVerified(contactId: string, verified: boolean): Promise<void> {
    return this.ops.run(async () => {
      const c = this.contacts.get(contactId);
      if (!c) return;
      const next: Contact = { ...c, verified };
      // Se si toglie la verifica, il livello "fidato" decade.
      if (!verified && next.levelIGive === 'trusted') next.levelIGive = 'friend';
      await this.storage.put('contacts', c.id, next);
      this.contacts.set(c.id, next);
      this.emit({ type: 'contacts' });
      if (next.levelIGive !== c.levelIGive) await this.queueApp(c.id, { k: 'lvl', level: next.levelIGive }, { type: 'msg' });
    });
  }

  async setAlias(contactId: string, alias: string): Promise<void> {
    return this.ops.run(async () => {
      const c = this.contacts.get(contactId);
      if (!c) return;
      const next = { ...c, alias: cleanName(alias, '') };
      await this.storage.put('contacts', c.id, next);
      this.contacts.set(c.id, next);
      this.emit({ type: 'contacts' });
    });
  }

  async blockContact(contactId: string): Promise<void> {
    return this.ops.run(async () => {
      const c = this.contacts.get(contactId);
      if (!c) return;
      const next: Contact = { ...c, state: 'blocked' };
      this.media.abortContact(c.id);
      this.calls.abortContact(c.id);
      const ops: VaultOp[] = [{ table: 'contacts', id: c.id, value: next }];
      for (const item of [...this.outbox.values()]) {
        if (item.to === c.id) ops.push({ table: 'outbox', id: item.mid, delete: true });
      }
      await this.storage.batch(ops);
      for (const item of [...this.outbox.values()]) if (item.to === c.id) this.outbox.delete(item.mid);
      this.contacts.set(c.id, next);
      this.emit({ type: 'contacts' });
    });
  }

  async unblockContact(contactId: string): Promise<void> {
    return this.ops.run(async () => {
      const c = this.contacts.get(contactId);
      if (!c || c.state !== 'blocked') return;
      const next: Contact = { ...c, state: 'active' };
      await this.storage.put('contacts', c.id, next);
      this.contacts.set(c.id, next);
      this.emit({ type: 'contacts' });
    });
  }

  /** Toglie dal blocco un utente che non era (più) in rubrica. */
  async unblockFingerprint(fingerprint: string): Promise<void> {
    return this.ops.run(async () => {
      if (!this.blocked.delete(fingerprint)) return;
      await this.storage.delete('blocked', fingerprint);
      this.emit({ type: 'requests' });
    });
  }

  /** Rimuove il contatto e TUTTO ciò che lo riguarda: chat, immagini, sessione cifrata. */
  async deleteContact(contactId: string): Promise<void> {
    return this.ops.run(async () => {
      const c = this.contacts.get(contactId);
      if (!c) return;
      this.media.abortContact(c.id);
      this.calls.abortContact(c.id);
      await purgeContactBlobs(this.storage, c.id);
      await this.storage.clearTable(msgTable(c.id));
      await this.storage.batch([
        { table: 'img', id: `${c.id}:pfp`, delete: true },
        { table: 'img', id: `${c.id}:banner`, delete: true },
        { table: 'seen', id: c.id, delete: true },
        ...[...this.outbox.values()].filter((i) => i.to === c.id).map((i): VaultOp => ({ table: 'outbox', id: i.mid, delete: true })),
      ]);
      await this.signal.transaction(async (tx) => {
        await tx.removeSession(c.id);
        return { result: undefined, ops: [{ table: 'contacts', id: c.id, delete: true }] };
      });
      for (const item of [...this.outbox.values()]) if (item.to === c.id) this.outbox.delete(item.mid);
      this.contacts.delete(c.id);
      this.emit({ type: 'contacts' });
      await this.storage.rekey();
    });
  }

  /** Reimposta la sessione cifrata con un contatto esistente (dopo errori di decifratura ripetuti). */
  async resyncContact(contactId: string): Promise<void> {
    const c = this.contacts.get(contactId);
    if (!c) throw new UserError('Contatto non trovato.');
    await this.requestContact(encodeUserId(fromB64u(c.ed)), '', { resync: true });
  }

  // ───────────── cancellazione reciproca della chat ─────────────

  async requestWipe(contactId: string): Promise<void> {
    return this.ops.run(async () => {
      const c = this.activeContact(contactId);
      if (c.pendingWipe?.initiator === 'them') throw new UserError("L'altro utente ha già chiesto di cancellare la chat: confermalo o rifiutalo.");
      // Una richiesta nostra rimasta senza risposta si può ripetere dopo un minuto (l'altro potrebbe averla persa).
      if (c.pendingWipe && this.now() - c.pendingWipe.at < 60_000) throw new UserError('Una richiesta di cancellazione è già in corso.');
      const wid = newId16().text.slice(0, 16);
      await this.queueApp(c.id, { k: 'wipe', op: 'req', wid }, {
        type: 'msg',
        update: (next) => {
          next.pendingWipe = { wid, initiator: 'me', at: this.now() };
        },
      });
      this.emit({ type: 'contacts' });
      this.requestFlush(true, contactId);
    });
  }

  async respondWipe(contactId: string, accept: boolean): Promise<void> {
    return this.ops.run(async () => {
      const c = this.activeContact(contactId);
      const pending = c.pendingWipe;
      if (!pending || pending.initiator !== 'them') throw new UserError('Nessuna richiesta di cancellazione da confermare.');
      if (accept) {
        await this.wipeLocal(c.id, 'Chat cancellata per entrambi.');
        await this.queueApp(c.id, { k: 'wipe', op: 'ack', wid: pending.wid }, { type: 'msg' });
        await this.storage.rekey();
      } else {
        await this.queueApp(c.id, { k: 'wipe', op: 'nack', wid: pending.wid }, {
          type: 'msg',
          update: (next) => {
            next.pendingWipe = null;
          },
        });
      }
      this.emit({ type: 'contacts' });
      this.emit({ type: 'messages', contactId });
      this.requestFlush(true, contactId);
    });
  }

  /** Cancella la chat in locale: messaggi, allegati e messaggi ancora in coda; poi ruota le chiavi. */
  private async wipeLocal(contactId: string, note: string): Promise<void> {
    const c = this.contacts.get(contactId);
    if (!c) return;
    this.media.abortContact(contactId);
    await purgeContactBlobs(this.storage, contactId);
    await this.storage.clearTable(msgTable(contactId));
    const ops: VaultOp[] = [];
    const dropped: string[] = [];
    for (const item of this.outbox.values()) {
      // I messaggi di chat in coda sono contenuto della chat; i messaggi di controllo restano.
      if (item.to === contactId && item.type === 'msg' && typeof item.ref === 'number') {
        ops.push({ table: 'outbox', id: item.mid, delete: true });
        dropped.push(item.mid);
      }
    }
    const next: Contact = { ...c, unread: 0, lastPreview: '', pendingWipe: null };
    const { op } = this.append(next, { mid: newId16().text, dir: 'sys', ts: this.now(), kind: 'system', text: note });
    ops.push(op, { table: 'contacts', id: next.id, value: next });
    await this.storage.batch(ops);
    for (const mid of dropped) this.outbox.delete(mid);
    this.contacts.set(next.id, next);
  }

  // ───────────── profilo verso i contatti ─────────────

  private async broadcastProfile(options: { image?: ImageSlot; clear?: ImageSlot[] } = {}): Promise<void> {
    for (const c of [...this.contacts.values()]) {
      if (c.state !== 'active') continue;
      const prof: AppMessage = {
        k: 'prof',
        name: this.profile.name,
        bio: this.profile.bio,
        rev: this.profile.rev,
        ...(options.clear && options.clear.length > 0 ? { clear: options.clear } : {}),
      };
      try {
        await this.queueApp(c.id, prof, { type: 'msg' });
        if (options.image) await this.sendProfileImagesIfEligible(c.id, options.image);
      } catch {
        // Un contatto con la sessione guasta non deve bloccare gli altri.
      }
    }
    this.requestFlush(true);
  }

  /** Le foto profilo si scambiano solo tra chi si considera reciprocamente almeno Amico. */
  private async sendProfileImagesIfEligible(contactId: string, only?: ImageSlot): Promise<void> {
    const c = this.contacts.get(contactId);
    if (!c || c.state !== 'active') return;
    if (!allowed('profileImages', c.levelIGive, c.kind, this.kind)) return;
    if (!allowed('profileImages', c.levelTheyGive, c.kind, this.kind)) return;
    for (const slot of ['pfp', 'banner'] as const) {
      if (only && slot !== only) continue;
      const has = slot === 'pfp' ? this.profile.hasPfp : this.profile.hasBanner;
      if (!has) continue;
      const row = await this.storage.get<{ data: Bytes }>('own-img', slot);
      const mime = slot === 'pfp' ? this.profile.pfpMime : this.profile.bannerMime;
      if (!row || !mime) continue;
      await this.queueApp(c.id, { k: 'img', slot, mime, data: b64(row.data), rev: this.profile.rev }, { type: 'msg' });
    }
  }

  // ───────────── composizione e coda di invio ─────────────

  /** Toglie le immagini salvate di un contatto e azzera gli indicatori sul clone `c`. */
  private dropImages(c: Contact): VaultOp[] {
    c.hasPfp = false;
    c.hasBanner = false;
    return [
      { table: 'img', id: `${c.id}:pfp`, delete: true },
      { table: 'img', id: `${c.id}:banner`, delete: true },
    ];
  }

  private activeContact(id: string): Contact {
    const c = this.contacts.get(id);
    if (!c) throw new UserError('Contatto non trovato.');
    if (c.state === 'blocked') throw new UserError('Contatto bloccato.');
    return c;
  }

  private append(c: Contact, m: Omit<StoredMessage, 'seq'>): { msg: StoredMessage; op: VaultOp } {
    const msg: StoredMessage = { ...m, seq: c.nextSeq };
    c.nextSeq++;
    c.lastActivityAt = msg.ts;
    c.lastPreview = preview(msg);
    if (msg.dir === 'in') c.unread++;
    return { msg, op: { table: msgTable(c.id), id: pad10(msg.seq), value: msg } };
  }

  private async compose(tx: SignalTx, c: Contact, app: AppMessage): Promise<{ mid: string; payload: Bytes }> {
    const ct = await tx.encrypt(c.id, encodeAppMessage(app));
    const mid = newId16();
    const inner = encodeInner(InnerType.Signal, this.identity.publicKey, encodeSigBody(mid.bytes, ct.type, ct.body));
    return { mid: mid.text, payload: await seal(fromB64u(c.ed), inner) };
  }

  /**
   * Cifra un messaggio applicativo, lo mette nella coda di invio e conferma tutto
   * in un'unica transazione. `extra` aggiunge scritture (es. la riga del messaggio)
   * e può riportare `ref`, il numero d'ordine, per collegare l'ack alla riga.
   */
  private async queueApp(
    contactId: string,
    app: AppMessage,
    options: {
      type: 'msg' | 'ctrl';
      /** Dopo quanto un invio che non è ancora partito si butta (default: una settimana). */
      ttlMs?: number;
      update?: (c: Contact) => void;
      extra?: (mid: string, c: Contact) => { ops: VaultOp[]; ref?: number };
    },
  ): Promise<{ mid: string }> {
    const c0 = this.contacts.get(contactId);
    if (!c0) throw new UserError('Contatto non trovato.');
    const next: Contact = structuredClone(c0);
    const now = this.now();
    const { mid, item } = await this.signal.transaction(async (tx) => {
      const composed = await this.compose(tx, next, app);
      options.update?.(next);
      const extra = options.extra?.(composed.mid, next);
      const item: OutboxItem = {
        mid: composed.mid,
        to: next.id,
        payload: b64(composed.payload),
        createdAt: now,
        expiresAt: now + (options.ttlMs ?? LIMITS.outboxTtlMs),
        attempts: 0,
        nextAt: now,
        type: options.type,
        ...(extra?.ref !== undefined ? { ref: extra.ref } : {}),
      };
      return {
        result: { mid: composed.mid, item },
        ops: [{ table: 'outbox', id: item.mid, value: item }, ...(extra?.ops ?? []), { table: 'contacts', id: next.id, value: next }],
      };
    });
    this.outbox.set(item.mid, item);
    this.contacts.set(next.id, next);
    return { mid };
  }

  /**
   * Chiede uno svuotamento della coda di invio. `force` ignora le attese di
   * ritrasmissione (per tutti i contatti, o solo per `only`); senza `force` si
   * inviano soltanto i messaggi la cui attesa è scaduta. Più richieste vicine
   * si fondono in un solo passaggio.
   */
  private requestFlush(force: boolean, only?: string): void {
    if (this.stopped) return;
    if (!this.client || this.client.state !== 'online' || this.outbox.size === 0) return;
    const req = this.flushReq;
    if (force) {
      if (only) req.only.add(only);
      else req.all = true;
    }
    if (req.queued) return;
    req.queued = true;
    void this.ops
      .run(async () => {
        const taken = this.flushReq;
        this.flushReq = newFlushRequest();
        await this.flushOutbox(taken);
      })
      .catch(() => {
        this.flushReq.queued = false;
      });
  }

  private ackTimeout(item: OutboxItem): number {
    const n = Math.max(0, item.attempts - 1);
    return item.type === 'req' ? Math.min(60 * 60_000, 5 * 60_000 * 2 ** n) : Math.min(5 * 60_000, 15_000 * 2 ** n);
  }

  private async flushOutbox(req: FlushRequest): Promise<void> {
    const client = this.client;
    if (!client || client.state !== 'online') return;
    const now = this.now();
    if (now - this.lastPrune > PRUNE_EVERY_MS) {
      this.lastPrune = now;
      await this.pruneExpiredRequests();
    }
    if (this.outbox.size === 0) return;

    const due = [...this.outbox.values()]
      .filter((i) => {
        if (i.expiresAt <= now) return true; // da eliminare (sotto)
        if (i.nextAt <= now) return true;
        const forced = req.all || req.only.has(i.to);
        return forced && (i.lastSentAt === undefined || now - i.lastSentAt >= RESEND_GUARD_MS);
      })
      .sort((a, b) => a.createdAt - b.createdAt);
    const ops: VaultOp[] = [];
    const touched = new Set<string>();
    let sent = 0;

    for (const item of due) {
      if (item.expiresAt <= now) {
        if (item.type === 'req') continue; // le richieste scadute le toglie `pruneExpiredRequests`, che libera anche le chiavi
        this.outbox.delete(item.mid);
        ops.push({ table: 'outbox', id: item.mid, delete: true });
        if (typeof item.ref === 'number') await this.setMessageStatus(item.to, item.ref, 'failed', ops);
        touched.add(item.to);
        continue;
      }
      if (sent >= FLUSH_BATCH) break;
      const cid = b64u(globalThis.crypto.getRandomValues(new Uint8Array(6)));
      if (!client.send(item.to, fromB64(item.payload), cid)) break;
      sent++;
      this.inflight.set(cid, item.mid);
      if (this.inflight.size > 2000) this.inflight.delete(this.inflight.keys().next().value as string);

      if (item.type === 'ctrl') {
        this.outbox.delete(item.mid);
        ops.push({ table: 'outbox', id: item.mid, delete: true });
        continue;
      }
      item.attempts++;
      item.lastSentAt = now;
      item.nextAt = now + this.ackTimeout(item);
      ops.push({ table: 'outbox', id: item.mid, value: item });
      if (typeof item.ref === 'number') {
        // Il server non comunica l'esito della consegna (non è un oracolo di presenza):
        // il primo invio risulta «inviato», le ritrasmissioni senza ack tornano «in coda»
        // finché non arriva l'ack cifrato del destinatario.
        await this.setMessageStatus(item.to, item.ref, item.attempts > 1 ? 'queued' : 'sent', ops);
        touched.add(item.to);
      }
    }
    if (ops.length > 0) await this.storage.batch(ops);
    for (const id of touched) this.emit({ type: 'messages', contactId: id });
    // Se è rimasto altro da inviare (tetto per passaggio), si continua al prossimo giro.
  }

  /** Aggiunge a `ops` l'aggiornamento di stato di un messaggio in uscita (solo avanzamenti sensati). */
  private async setMessageStatus(contactId: string, seq: number, status: MessageStatus, ops: VaultOp[]): Promise<void> {
    const m = await this.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
    if (!m || m.dir !== 'out') return;
    if (m.status === status) return;
    if (status === 'sent' && m.status !== 'queued') return;
    if (status === 'queued' && m.status !== 'sent') return;
    if (status === 'failed' && m.status === 'delivered') return;
    ops.push({ table: msgTable(contactId), id: pad10(seq), value: { ...m, status } });
  }

  private onRelayError(code: string, cid: string | undefined): void {
    if (!cid) return;
    const mid = this.inflight.get(cid);
    this.inflight.delete(cid);
    if (!mid) return;
    const watch = this.deliveryWatch.get(mid);
    if (watch) {
      this.deliveryWatch.delete(mid);
      clearTimeout(watch.timer);
      try {
        watch.onFailure(code);
      } catch {
        // chi ascolta non deve far cadere la gestione degli errori
      }
    }
    void this.ops
      .run(async () => {
        const item = this.outbox.get(mid);
        if (!item) return;
        const now = this.now();
        if (code === 'TOO_LARGE') {
          // Non passerà mai: inutile riprovare.
          const ops: VaultOp[] = [{ table: 'outbox', id: mid, delete: true }];
          if (typeof item.ref === 'number') await this.setMessageStatus(item.to, item.ref, 'failed', ops);
          await this.storage.batch(ops);
          this.outbox.delete(mid);
          if (typeof item.ref === 'number') this.emit({ type: 'messages', contactId: item.to });
          return;
        }
        if (code === 'RATE_LIMITED') {
          item.nextAt = now + 2000;
        } else {
          // UNREACHABLE: solo da un server di versione precedente. Quelli attuali non comunicano
          // l'esito della consegna; in quel caso si riprova allo scadere dell'ack (vedi `ackTimeout`).
          const base = 5000 * 2 ** Math.max(0, item.attempts - 1);
          item.nextAt = now + Math.min(item.type === 'req' ? 5 * 60_000 : 60_000, base);
        }
        const ops: VaultOp[] = [{ table: 'outbox', id: mid, value: item }];
        if (typeof item.ref === 'number') {
          await this.setMessageStatus(item.to, item.ref, 'queued', ops);
          this.emit({ type: 'messages', contactId: item.to });
        }
        await this.storage.batch(ops);
      })
      .catch(() => undefined);
  }

  private queueAck(contactId: string, mid: string): void {
    let set = this.pendingAcks.get(contactId);
    if (!set) {
      set = new Set();
      this.pendingAcks.set(contactId, set);
    }
    set.add(mid);
    if (this.ackTimer) return;
    this.ackTimer = setTimeout(() => {
      this.ackTimer = null;
      void this.ops.run(() => this.sendPendingAcks()).catch(() => undefined);
    }, this.init.ackDelayMs ?? 30);
  }

  private async sendPendingAcks(): Promise<void> {
    const batches = [...this.pendingAcks.entries()];
    this.pendingAcks.clear();
    for (const [contactId, set] of batches) {
      const c = this.contacts.get(contactId);
      if (!c || c.state !== 'active') continue;
      const mids = [...set];
      for (let i = 0; i < mids.length; i += 100) {
        try {
          await this.queueApp(contactId, { k: 'ack', mids: mids.slice(i, i + 100) }, { type: 'ctrl' });
        } catch {
          // Sessione assente o corrotta: l'altro lato reinvierà e si riproverà.
        }
      }
    }
    this.requestFlush(true);
  }

  // ───────────── ricezione ─────────────

  private async handleDeliver(payload: Bytes): Promise<void> {
    if (this.stopped) return;
    const plain = await openEnvelope(this.identity.seed, payload);
    if (!plain) return;
    const inner = decodeInner(plain);
    if (!inner) return;
    const senderFp = fingerprintOf(inner.sender);
    if (senderFp === this.identity.fingerprint) return;
    if (this.blocked.has(senderFp)) return;
    if (this.contacts.get(senderFp)?.state === 'blocked') return;

    switch (inner.type) {
      case InnerType.Request:
        await this.handleRequest(inner, senderFp);
        return;
      case InnerType.Accept:
        await this.handleAccept(inner, senderFp);
        return;
      case InnerType.Signal:
        await this.handleSignal(inner, senderFp);
        return;
      default:
        return;
    }
  }

  private rememberReqId(reqId: string): VaultOp {
    this.seenReqIds.push(reqId);
    if (this.seenReqIds.length > LIMITS.seenReqIds) this.seenReqIds.splice(0, this.seenReqIds.length - LIMITS.seenReqIds);
    return { table: 'kv', id: 'seen-req', value: { ids: this.seenReqIds } };
  }

  private async handleRequest(inner: Inner, senderFp: string): Promise<void> {
    const parsed = parseRequestBody(inner.sender, this.identity.publicKey, inner.body);
    if (!parsed.ok) return;
    const f = parsed.value;
    const now = this.now();
    if (f.ts > now + LIMITS.futureSkewMs) return;
    if (this.seenReqIds.includes(f.reqId)) return;

    const existing = this.contacts.get(senderFp);
    if (existing) {
      await this.handleResync(existing, f, inner.sender);
      return;
    }
    if (!this.settings.acceptRequests) return;
    if (now - f.ts > LIMITS.requestMaxAgeMs) return;

    // Un ospite non sceglie il nome: deve essere quello derivato dal suo fingerprint.
    if (f.kind === 'guest') {
      if (!isGuestNameFor(f.name, senderFp)) return;
      if (!this.settings.acceptsGuests) return;
    }
    const name = f.kind === 'guest' ? f.name : cleanName(f.name, `Utente ${shortId(senderFp)}`);
    if (this.incoming.size >= LIMITS.maxPendingIn && !this.incoming.has(senderFp)) {
      // Casella piena: le nuove si scartano. Lo si dice una volta sola, altrimenti chi inonda crea anche rumore.
      if (!this.inboxFullNotified) {
        this.inboxFullNotified = true;
        this.emit({
          type: 'notice',
          level: 'warn',
          text: 'La casella delle richieste di contatto è piena: le nuove vengono scartate. Apri «Richieste» e ignora quelle che non conosci.',
        });
      }
      return;
    }

    const stored: IncomingRequest = {
      id: senderFp,
      ed: b64u(inner.sender),
      reqId: f.reqId,
      kind: f.kind,
      name,
      text: cleanText(f.text, LIMITS.requestTextChars),
      ts: f.ts,
      receivedAt: now,
      bundle: bundleToJson(f.bundle),
    };

    // Richieste incrociate: se ci stavamo scrivendo a vicenda, decide il fingerprint minore
    // (accetta lui), così non nascono due sessioni parallele.
    const mine = [...this.outgoing.values()].find((o) => o.to === senderFp && !o.resync);
    if (mine) {
      if (this.identity.fingerprint < senderFp) {
        await this.storage.batch([this.rememberReqId(f.reqId)]);
        await this.acceptInternal(stored, undefined);
        this.requestFlush(true);
      } else {
        await this.storage.batch([this.rememberReqId(f.reqId)]);
      }
      return;
    }

    const previous = this.incoming.get(senderFp);
    if (previous && previous.ts >= f.ts) return;
    await this.storage.batch([
      { table: 'req-in', id: senderFp, value: stored },
      this.rememberReqId(f.reqId),
    ]);
    this.incoming.set(senderFp, stored);
    this.emit({ type: 'requests' });
  }

  /** Richiesta firmata da un contatto che già conosciamo: ripristino della sessione cifrata. */
  private async handleResync(existing: Contact, f: RequestFields, senderEd: Bytes): Promise<void> {
    // Solo se l'altro lo chiede esplicitamente, o se è un ospite (che per costruzione perde lo stato).
    if (!f.resync && existing.kind !== 'guest') return;
    const now = this.now();
    if (Math.abs(now - f.ts) > LIMITS.resyncMaxSkewMs) return;
    if (f.ts <= existing.lastResyncTs) return;
    // L'identità Signal non può cambiare restando la stessa identità di rete.
    if (b64(f.bundle.ik) !== existing.signalIk) {
      this.emit({ type: 'notice', level: 'warn', text: `${existing.alias || existing.name}: la chiave di sicurezza è cambiata. La richiesta è stata ignorata.` });
      return;
    }
    const req: IncomingRequest = {
      id: existing.id,
      ed: b64u(senderEd),
      reqId: f.reqId,
      kind: existing.kind,
      name: existing.name,
      text: '',
      ts: f.ts,
      receivedAt: now,
      bundle: bundleToJson(f.bundle),
    };
    await this.storage.batch([this.rememberReqId(f.reqId)]);
    await this.acceptInternal(req, existing);
    this.requestFlush(true);
  }

  /** Avvia la sessione con il bundle ricevuto e invia l'accettazione firmata col primo messaggio. */
  private async acceptInternal(req: IncomingRequest, existing: Contact | undefined): Promise<void> {
    const bundle = bundleFromJson(req.bundle);
    if (!bundle) throw new UserError('Richiesta danneggiata.');
    const recipientEd = fromB64u(req.ed);
    const now = this.now();
    const base: Contact =
      existing !== undefined
        ? structuredClone(existing)
        : {
            id: req.id,
            ed: req.ed,
            signalIk: b64(bundle.ik),
            kind: req.kind,
            name: req.name,
            alias: '',
            state: 'active',
            levelIGive: 'unknown',
            levelTheyGive: 'unknown',
            verified: false,
            bio: '',
            hasPfp: false,
            hasBanner: false,
            profRev: 0,
            createdAt: now,
            lastActivityAt: now,
            unread: 0,
            nextSeq: 0,
            lastPreview: '',
            lastResyncTs: 0,
            pendingWipe: null,
          };
    if (existing) {
      base.lastResyncTs = req.ts;
    }

    const result = await this.signal.transaction(async (tx) => {
      await tx.startSession(base.id, bundle);
      const hi: AppMessage = { k: 'hi', name: this.profile.name, kind: this.kind, level: base.levelIGive };
      const ct = await tx.encrypt(base.id, encodeAppMessage(hi));
      const mid = newId16();
      const body = buildAcceptBody({
        sender: this.identity,
        recipientEd,
        reqId: req.reqId,
        signalIdentity: this.signal.identityKey,
        mid: mid.bytes,
        signalType: ct.type,
        ciphertext: ct.body,
      });
      const payload = await seal(recipientEd, encodeInner(InnerType.Accept, this.identity.publicKey, body));
      const item: OutboxItem = {
        mid: mid.text,
        to: base.id,
        payload: b64(payload),
        createdAt: now,
        expiresAt: now + LIMITS.outboxTtlMs,
        attempts: 0,
        nextAt: now,
        type: 'msg',
      };
      const ops: VaultOp[] = [{ table: 'outbox', id: item.mid, value: item }];
      if (!existing) {
        const { op } = this.append(base, {
          mid: newId16().text,
          dir: 'sys',
          ts: now,
          kind: 'system',
          text: req.text ? `Richiesta accettata. Messaggio iniziale: «${req.text}»` : 'Richiesta accettata.',
        });
        ops.push(op);
      }
      ops.push({ table: 'contacts', id: base.id, value: base }, { table: 'req-in', id: req.id, delete: true });
      return { result: item, ops };
    });
    this.outbox.set(result.mid, result);
    this.contacts.set(base.id, base);
    this.incoming.delete(req.id);
    // Se ci stavamo scrivendo a vicenda, la nostra richiesta non serve più.
    for (const out of [...this.outgoing.values()]) {
      if (out.to === base.id && !out.resync) await this.dropOutgoing(out);
    }
    this.emit({ type: 'contacts' });
    this.emit({ type: 'requests' });
    this.emit({ type: 'messages', contactId: base.id });
  }

  private async dropOutgoing(out: OutgoingRequest): Promise<void> {
    await this.signal.transaction(async (tx) => {
      await tx.discardBundle(out.spkId, out.pkId);
      return {
        result: undefined,
        ops: [
          { table: 'req-out', id: out.reqId, delete: true },
          { table: 'outbox', id: out.reqId, delete: true },
        ],
      };
    });
    this.outgoing.delete(out.reqId);
    this.outbox.delete(out.reqId);
  }

  /** Risposta a una nostra richiesta: verifica la firma, registra l'identità Signal, decifra il primo messaggio. */
  private async handleAccept(inner: Inner, senderFp: string): Promise<void> {
    const parsed = parseAcceptBody(inner.sender, this.identity.publicKey, inner.body);
    if (!parsed.ok) return;
    const acc = parsed.value;
    const req = this.outgoing.get(acc.reqId);
    if (!req) {
      // Già elaborata (il nostro ack si è perso e l'altro la rimanda): basta rimandare l'ack.
      if (this.contacts.get(senderFp)?.state === 'active') {
        await this.loadSeen(senderFp);
        if (this.seenKind(senderFp, acc.mid) === 'ack') this.queueAck(senderFp, acc.mid);
      }
      return;
    }
    if (req.to !== senderFp || req.toEd !== b64u(inner.sender)) return; // risponde chi non doveva

    const existing = this.contacts.get(senderFp);
    const now = this.now();
    let next: Contact;
    try {
      next = await this.signal.transaction(async (tx) => {
        await tx.expectIdentity(senderFp, acc.signalIdentity);
        const plain = await tx.decrypt(senderFp, acc.signalType, acc.ciphertext);
        const app = parseAppMessage(plain);
        if (!app || app.k !== 'hi') throw new Error('il primo messaggio non è un saluto');
        await tx.discardBundle(req.spkId, req.pkId);

        const kind = app.kind;
        const name = kind === 'guest' ? undefined : cleanName(app.name, `Utente ${shortId(senderFp)}`);
        if (kind === 'guest' && !isGuestNameFor(app.name, senderFp)) throw new Error('nome da ospite non valido');
        const c: Contact = existing
          ? structuredClone(existing)
          : {
              id: senderFp,
              ed: req.toEd,
              signalIk: b64(acc.signalIdentity),
              kind,
              name: name ?? app.name,
              alias: '',
              state: 'active',
              levelIGive: 'unknown',
              levelTheyGive: app.level,
              verified: false,
              bio: '',
              hasPfp: false,
              hasBanner: false,
              profRev: 0,
              createdAt: now,
              lastActivityAt: now,
              unread: 0,
              nextSeq: 0,
              lastPreview: '',
              lastResyncTs: 0,
                pendingWipe: null,
            };
        if (existing) {
          c.levelTheyGive = app.level;
        }
        const ops: VaultOp[] = [
          { table: 'req-out', id: req.reqId, delete: true },
          { table: 'outbox', id: req.reqId, delete: true },
        ];
        if (!existing) {
          const { op } = this.append(c, {
            mid: newId16().text,
            dir: 'sys',
            ts: now,
            kind: 'system',
            text: 'La tua richiesta è stata accettata.',
          });
          ops.push(op);
        }
        ops.push({ table: 'contacts', id: c.id, value: c }, this.seenMidOp(senderFp, acc.mid));
        if (this.incoming.has(senderFp)) ops.push({ table: 'req-in', id: senderFp, delete: true });
        return { result: c, ops };
      });
    } catch {
      return; // firma valida ma contenuto inutilizzabile: ignorato, la richiesta resta in attesa
    }
    this.contacts.set(senderFp, next);
    this.incoming.delete(senderFp);
    this.outgoing.delete(req.reqId);
    this.outbox.delete(req.reqId);
    this.markSeen(senderFp, acc.mid);
    this.emit({ type: 'contacts' });
    this.emit({ type: 'requests' });
    this.emit({ type: 'messages', contactId: senderFp });

    // Conferma il saluto e comunica il livello che concediamo all'altro.
    this.queueAck(senderFp, acc.mid);
    try {
      await this.queueApp(senderFp, { k: 'lvl', level: next.levelIGive }, { type: 'msg' });
    } catch {
      // verrà riprovato alla prossima occasione
    }
    this.requestFlush(true, senderFp);
  }

  // Registro dei mid già elaborati, per riconoscere i duplicati. Una voce che inizia con "~"
  // è un messaggio di sola conferma: se si ripresenta lo scartiamo senza rispondere.
  private readonly seenCache = new Map<string, string[]>();

  private seenList(contactId: string): string[] {
    return this.seenCache.get(contactId) ?? [];
  }

  private seenKind(contactId: string, mid: string): 'ack' | 'silent' | null {
    const list = this.seenList(contactId);
    if (list.includes(mid)) return 'ack';
    if (list.includes(`~${mid}`)) return 'silent';
    return null;
  }

  private seenMidOp(contactId: string, mid: string, silent = false): VaultOp {
    const list = [...this.seenList(contactId), silent ? `~${mid}` : mid].slice(-LIMITS.seenMids);
    return { table: 'seen', id: contactId, value: { mids: list } };
  }

  private markSeen(contactId: string, mid: string, silent = false): void {
    this.seenCache.set(contactId, [...this.seenList(contactId), silent ? `~${mid}` : mid].slice(-LIMITS.seenMids));
  }

  private async loadSeen(contactId: string): Promise<void> {
    if (this.seenCache.has(contactId)) return;
    const row = await this.storage.get<{ mids: string[] }>('seen', contactId);
    this.seenCache.set(contactId, row?.mids ?? []);
  }

  private async handleSignal(inner: Inner, senderFp: string): Promise<void> {
    const c0 = this.contacts.get(senderFp);
    if (!c0 || c0.state !== 'active') return;
    const sig = decodeSigBody(inner.body);
    if (!sig) return;
    await this.loadSeen(senderFp);
    const seen = this.seenKind(senderFp, sig.mid);
    if (seen) {
      if (seen === 'ack') this.queueAck(senderFp, sig.mid); // l'ack si era perso: lo rimandiamo
      return;
    }

    const next: Contact = structuredClone(c0);
    let effects: Effects;
    try {
      effects = await this.signal.transaction(async (tx) => {
        const plain = await tx.decrypt(senderFp, sig.signalType, sig.ciphertext);
        const app = parseAppMessage(plain);
        // Autentico ma sconosciuto o malformato: consumato e confermato, così l'altro non lo rimanda.
        const fx: Effects = app ? await this.applyApp(next, app, sig.mid) : { ops: [], after: [], events: [], ack: true };
        return {
          result: fx,
          ops: [...fx.ops, this.seenMidOp(senderFp, sig.mid, !fx.ack), { table: 'contacts', id: next.id, value: next }],
        };
      });
    } catch {
      // Non decifrabile o non autentico: nessuna risposta (un oracolo aiuta solo chi attacca).
      // Il mittente di una busta sigillata non è autenticato, quindi un estraneo può provocare
      // questi errori: il conteggio resta in memoria e serve solo a suggerire il ripristino.
      const n = (this.decryptFailures.get(senderFp) ?? 0) + 1;
      this.decryptFailures.set(senderFp, n);
      if (n === 8) {
        this.emit({
          type: 'notice',
          level: 'warn',
          text: `Non riesco a decifrare diversi messaggi di ${c0.alias || c0.name}. Se continua, usa «Reimposta sessione sicura» dai dettagli del contatto.`,
        });
      }
      return;
    }
    this.decryptFailures.delete(senderFp);
    this.contacts.set(next.id, next);
    this.markSeen(senderFp, sig.mid, !effects.ack);
    for (const f of effects.after) f();
    if (effects.ack) this.queueAck(senderFp, sig.mid);
    for (const e of effects.events) this.emit(e);
    this.emit({ type: 'contacts' });
    // Se ci scrive, è online: è il momento giusto per consegnargli ciò che avevamo in coda.
    this.requestFlush(true, senderFp);
  }

  /** Applica un messaggio autentico allo stato (clone `c`). Ritorna scritture ed effetti da eseguire dopo la conferma. */
  private async applyApp(c: Contact, app: AppMessage, mid: string): Promise<Effects> {
    const fx: Effects = { ops: [], after: [], events: [], ack: true };
    const now = this.now();

    switch (app.k) {
      case 'txt': {
        const text = cleanText(app.text, LIMITS.messageChars);
        if (text.trim().length === 0) break;
        const { op } = this.append(c, { mid, dir: 'in', ts: now, kind: 'text', text });
        fx.ops.push(op);
        fx.events.push({ type: 'messages', contactId: c.id });
        break;
      }
      case 'ack': {
        fx.ack = false;
        for (const delivered of app.mids) {
          const item = this.outbox.get(delivered);
          if (!item || item.to !== c.id || item.type === 'req') continue;
          fx.ops.push({ table: 'outbox', id: delivered, delete: true });
          if (typeof item.ref === 'number') await this.setMessageStatus(c.id, item.ref, 'delivered', fx.ops);
          fx.after.push(() => this.outbox.delete(delivered));
        }
        fx.events.push({ type: 'messages', contactId: c.id });
        break;
      }
      case 'lvl': {
        c.levelTheyGive = app.level;
        // Se ci tolgono un permesso, ciò che stavamo facendo con loro si ferma.
        const cid = c.id;
        const peerKind = c.kind;
        fx.after.push(() => {
          if (!allowed('media', app.level, peerKind, this.kind)) this.media.abortContact(cid);
          if (!allowed('voiceCall', app.level, peerKind, this.kind)) this.calls.abortContact(cid);
        });
        // Se ci tolgono la fiducia, le loro immagini escono dal nostro archivio.
        if ((c.hasPfp || c.hasBanner) && !allowed('profileImages', app.level, c.kind, this.kind)) {
          fx.ops.push(...this.dropImages(c));
        }
        fx.after.push(() => void this.ops.run(() => this.sendProfileImagesIfEligible(c.id)).catch(() => undefined));
        break;
      }
      case 'prof': {
        if (app.rev <= c.profRev) break;
        c.profRev = app.rev;
        if (c.kind === 'standard') {
          // Il nome di un ospite è derivato dalla sua chiave: non si cambia, e non ha biografia.
          c.name = cleanName(app.name, c.name);
          c.bio = cleanText(app.bio, LIMITS.bioChars);
        }
        for (const slot of app.clear ?? []) {
          fx.ops.push({ table: 'img', id: `${c.id}:${slot}`, delete: true });
          if (slot === 'pfp') c.hasPfp = false;
          else c.hasBanner = false;
        }
        break;
      }
      case 'img': {
        // Applicazione del livello: se non c'è fiducia reciproca, l'immagine non entra.
        if (!allowed('profileImages', c.levelIGive, c.kind, this.kind)) break;
        if (app.rev < c.profRev) break;
        let data: Bytes;
        try {
          data = fromB64(app.data);
        } catch {
          break;
        }
        if (data.length === 0 || data.length > LIMITS.imageBytes) break;
        const real = sniffImage(data);
        if (!real || real !== app.mime) break;
        // L'immagine entra nello stesso batch del messaggio: o c'è tutto o non c'è niente.
        fx.ops.push({ table: 'img', id: `${c.id}:${app.slot}`, value: { mime: real, data } });
        if (app.slot === 'pfp') c.hasPfp = true;
        else c.hasBanner = true;
        break;
      }
      case 'hi': {
        fx.ack = true; // un saluto fuori posto: consumato, nessun effetto
        break;
      }
      case 'media': {
        // Applicazione del livello: ciò che non è permesso viene scartato (e confermato, per non farlo rinviare).
        if (!allowed(capabilityOf(app.t), c.levelIGive, c.kind, this.kind)) break;
        const check = checkOffer(app);
        if (!check.ok) break;
        const media: MediaRef = {
          blobId: newId16().text,
          tid: app.tid,
          mime: check.mime,
          size: check.size,
          name: check.name,
          type: app.t,
          sha: app.sha,
          state: 'offered',
          ...(check.w !== undefined && check.h !== undefined ? { w: check.w, h: check.h } : {}),
          ...(check.ms !== undefined ? { durationMs: check.ms } : {}),
          ...(check.once ? { once: true } : {}),
        };
        const { msg, op } = this.append(c, { mid, dir: 'in', ts: now, kind: 'media', text: '', media });
        fx.ops.push(op);
        fx.events.push({ type: 'messages', contactId: c.id });
        const cid = c.id;
        // Una foto «una sola volta» non si scarica da sola: parte solo quando l'utente decide di aprirla.
        if (!media.once) fx.after.push(() => this.media.maybeAutoFetch(cid, msg.seq));
        break;
      }
      case 'viewed': {
        // Il destinatario ha aperto la nostra foto «una sola volta»: la copia locale sparisce.
        // In uscita l'id dell'offerta coincide con `blobId`; in ingresso sta in `tid`.
        const recent = await this.getMessages(c.id, { limit: 500 });
        for (const m of recent) {
          if (m.dir !== 'out' || !m.media?.once || m.media.viewed || (m.media.tid ?? m.media.blobId) !== app.tid) continue;
          const blobId = m.media.blobId;
          fx.ops.push({ table: msgTable(c.id), id: pad10(m.seq), value: { ...m, media: { ...m.media, viewed: true } } });
          const cid = c.id;
          fx.after.push(() => {
            this.media.abortBlob(blobId);
            void deleteBlob(this.storage, cid, blobId).catch(() => undefined);
          });
          fx.events.push({ type: 'messages', contactId: c.id });
          break;
        }
        break;
      }
      case 'grp': {
        const cid = c.id;
        const pkt = app.g;
        fx.after.push(() => void this.ops.run(() => this.groups.onPacket(cid, pkt)).catch(() => undefined));
        break;
      }
      case 'rtc': {
        // Segnale effimero: nessuna conferma, nessuna traccia nella chat. I servizi decidono (livello, occupato…).
        fx.ack = false;
        const cid = c.id;
        fx.after.push(() => {
          if (app.p === 'xfer') this.media.onRtc(cid, app);
          else this.calls.onRtc(cid, app);
        });
        break;
      }
      case 'wipe': {
        if (app.op === 'req') {
          if (c.pendingWipe?.initiator === 'me') {
            // Ci siamo chiesti a vicenda: è un consenso reciproco.
            c.pendingWipe = { wid: app.wid, initiator: 'them', at: now };
            fx.after.push(() => void this.ops.run(() => this.respondWipeInternal(c.id)).catch(() => undefined));
          } else {
            c.pendingWipe = { wid: app.wid, initiator: 'them', at: now };
            fx.events.push({ type: 'notice', level: 'info', text: `${c.alias || c.name} chiede di cancellare la chat per entrambi.` });
          }
        } else if (app.op === 'ack') {
          if (c.pendingWipe?.initiator === 'me' && c.pendingWipe.wid === app.wid) {
            fx.after.push(() => void this.ops.run(() => this.finishWipe(c.id)).catch(() => undefined));
          }
        } else if (app.op === 'nack') {
          if (c.pendingWipe?.initiator === 'me' && c.pendingWipe.wid === app.wid) {
            c.pendingWipe = null;
            const { op } = this.append(c, { mid: newId16().text, dir: 'sys', ts: now, kind: 'system', text: 'L\'altro utente ha rifiutato la cancellazione della chat.' });
            fx.ops.push(op);
            fx.events.push({ type: 'messages', contactId: c.id });
          }
        }
        break;
      }
    }
    return fx;
  }

  private async respondWipeInternal(contactId: string): Promise<void> {
    const c = this.contacts.get(contactId);
    if (!c?.pendingWipe || c.pendingWipe.initiator !== 'them') return;
    const wid = c.pendingWipe.wid;
    await this.wipeLocal(contactId, 'Chat cancellata per entrambi.');
    await this.queueApp(contactId, { k: 'wipe', op: 'ack', wid }, { type: 'msg' });
    await this.storage.rekey();
    this.emit({ type: 'messages', contactId });
    this.emit({ type: 'contacts' });
    this.requestFlush(true, contactId);
  }

  private async finishWipe(contactId: string): Promise<void> {
    await this.wipeLocal(contactId, 'Chat cancellata per entrambi.');
    await this.storage.rekey();
    this.emit({ type: 'messages', contactId });
    this.emit({ type: 'contacts' });
  }

  // ───────────── test e diagnostica ─────────────

  /** Solo per i test: quanti messaggi attendono ancora conferma. */
  get pendingOutbox(): number {
    return [...this.outbox.values()].filter((i) => i.type !== 'req').length;
  }

  /** Solo per i test: la busta già sigillata di un invio in coda (per simulare un duplicato dalla rete). */
  peekOutboxPayload(mid: string): Bytes | undefined {
    const item = this.outbox.get(mid);
    return item ? fromB64(item.payload) : undefined;
  }

  get outboxMids(): string[] {
    return [...this.outbox.keys()];
  }
}
