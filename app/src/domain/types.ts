/** Tipi condivisi del dominio. Nessuna logica qui. */

export type Kind = 'standard' | 'guest';

/**
 * Livelli di relazione, assegnati da CHI RICEVE a chi invia.
 *  - unknown ("Sconosciuto"): solo testo.
 *  - friend  ("Amico"): + media compressi, note vocali, chiamate vocali P2P, foto profilo.
 *  - trusted ("Amico Fidato"): + file e documenti non compressi.
 * Gli ospiti non superano mai il testo, qualunque livello gli si assegni.
 */
export type Level = 'unknown' | 'friend' | 'trusted';
export const LEVELS: readonly Level[] = ['unknown', 'friend', 'trusted'];
export const LEVEL_LABEL: Record<Level, string> = {
  unknown: 'Sconosciuto',
  friend: 'Amico',
  trusted: 'Amico Fidato',
};

export function isLevel(v: unknown): v is Level {
  return v === 'unknown' || v === 'friend' || v === 'trusted';
}

export function isKind(v: unknown): v is Kind {
  return v === 'standard' || v === 'guest';
}

export type ContactState = 'active' | 'blocked';

export interface PendingWipe {
  wid: string;
  /** Chi ha chiesto la cancellazione. */
  initiator: 'me' | 'them';
  at: number;
}

export interface Contact {
  /** Fingerprint di rete (SHA-256 della chiave Ed25519, base64url). */
  id: string;
  /** Chiave pubblica Ed25519 (base64url). */
  ed: string;
  /** Chiave d'identità Signal (base64, 33 byte). */
  signalIk: string;
  kind: Kind;
  /** Nome dichiarato dall'altra parte, ripulito. Non verificato. */
  name: string;
  /** Soprannome locale, scelto da me. */
  alias: string;
  state: ContactState;
  /** Cosa permetto a LUI di inviarmi. Applicato in ricezione. */
  levelIGive: Level;
  /** Cosa LUI mi permette di inviargli (comunicato da lui). Usato per abilitare la UI. */
  levelTheyGive: Level;
  /** Ho confrontato il numero di sicurezza di persona o a voce. */
  verified: boolean;
  bio: string;
  hasPfp: boolean;
  hasBanner: boolean;
  /** Revisione dell'ultimo profilo accettato (evita regressioni da messaggi vecchi). */
  profRev: number;
  createdAt: number;
  lastActivityAt: number;
  unread: number;
  /** Prossimo numero d'ordine dei messaggi della chat. */
  nextSeq: number;
  lastPreview: string;
  /** Timestamp dell'ultima richiesta di ri-sincronizzazione accettata (anti-replay). */
  lastResyncTs: number;
  pendingWipe: PendingWipe | null;
}

export type MessageStatus = 'queued' | 'sent' | 'delivered' | 'failed';

export interface StoredMessage {
  seq: number;
  mid: string;
  dir: 'in' | 'out' | 'sys';
  /** Istante locale (invio o ricezione). Non ci si fida dell'orologio dell'altro. */
  ts: number;
  kind: 'text' | 'system' | 'media';
  text: string;
  status?: MessageStatus;
  media?: MediaRef;
}

export type MediaType = 'image' | 'voice' | 'video' | 'file';

export interface MediaRef {
  /** Identificativo LOCALE del contenuto (casuale). Per i messaggi in uscita coincide con `tid`. */
  blobId: string;
  /** Identificativo con cui il mittente annuncia il contenuto: serve a richiederlo. Solo in ingresso. */
  tid?: string;
  mime: string;
  size: number;
  /** Nome ripulito; per le note vocali e le foto è generico. */
  name: string;
  type: MediaType;
  /** SHA-256 del contenuto (base64url), annunciato dal mittente e verificato a trasferimento finito. */
  sha: string;
  /**
   * offered: annunciato, non ancora scaricato · ready: sul disco · failed: scaricamento fallito.
   * I trasferimenti in corso vivono solo in memoria (se l'app si chiude tornano "offered").
   */
  state: 'offered' | 'ready' | 'failed';
  /** Foto «a visualizzazione singola»: si apre una volta sola e poi il contenuto viene cancellato. */
  once?: boolean;
  /** Per le foto `once`: già aperta (contenuto eliminato). */
  viewed?: boolean;
  w?: number;
  h?: number;
  durationMs?: number;
}

export interface IncomingRequest {
  /** Fingerprint del mittente. */
  id: string;
  ed: string;
  reqId: string;
  kind: Kind;
  name: string;
  text: string;
  /** Orologio del mittente: serve solo per ordinare e scadere. */
  ts: number;
  receivedAt: number;
  /** Bundle Signal serializzato in JSON-safe (base64). */
  bundle: WireBundleJson;
}

export interface OutgoingRequest {
  reqId: string;
  /** Fingerprint del destinatario. */
  to: string;
  toEd: string;
  text: string;
  ts: number;
  spkId: number;
  pkId: number;
  createdAt: number;
  /** Richiesta di ri-sincronizzazione verso un contatto già esistente. */
  resync: boolean;
}

export interface WireBundleJson {
  r: number;
  ik: string;
  spk: { i: number; p: string; s: string };
  pk: { i: number; p: string };
}

export interface OutboxItem {
  mid: string;
  /** Destinatario (fingerprint). */
  to: string;
  /** Busta già sigillata, base64. È SEMPRE la stessa: i reinvii non consumano chiavi. */
  payload: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  nextAt: number;
  /** Ultimo invio effettivo sulla rete (evita ripetizioni ravvicinate). */
  lastSentAt?: number;
  /** 'msg' attende ack; 'ctrl' (ack, livelli…) si invia una volta e basta; 'req' attende l'accettazione. */
  type: 'msg' | 'ctrl' | 'req';
  /** Per 'req': id della richiesta. Per 'msg': numero d'ordine nella chat. */
  ref?: string | number;
}

export interface Profile {
  name: string;
  bio: string;
  rev: number;
}

export interface OwnImages {
  pfp: Uint8Array | null;
  pfpMime: string;
  banner: Uint8Array | null;
  bannerMime: string;
}

/** Limiti degli allegati. Applicati in ricezione quanto in invio. */
export const MEDIA_LIMITS = {
  imageBytes: 8 * 1024 * 1024,
  voiceBytes: 4 * 1024 * 1024,
  /** Durata massima di una nota vocale (con un po' di tolleranza sul valore dichiarato). */
  voiceMs: 125_000,
  videoBytes: 32 * 1024 * 1024,
  fileBytes: 64 * 1024 * 1024,
  /** Foto e note vocali fino a questa dimensione si scaricano da sole (se l'utente non l'ha disattivato). */
  autoBytes: 4 * 1024 * 1024,
  nameChars: 100,
  maxDimension: 20_000,
  /** Quanti scaricamenti automatici in coda per contatto, al massimo. */
  autoQueue: 20,
} as const;

export const LIMITS = {
  nameChars: 40,
  bioChars: 280,
  requestTextChars: 200,
  messageChars: 2000,
  imageBytes: 30 * 1024,
  maxPendingIn: 100,
  maxPendingOut: 20,
  requestMaxAgeMs: 30 * 86_400_000,
  resyncMaxSkewMs: 10 * 60_000,
  futureSkewMs: 5 * 60_000,
  outboxTtlMs: 7 * 86_400_000,
  seenMids: 400,
  seenReqIds: 500,
  /** Buste in arrivo in attesa di essere elaborate: oltre, le nuove si scartano (chi scrive le rimanda, perché senza conferma). */
  maxDeliverBacklog: 256,
} as const;
