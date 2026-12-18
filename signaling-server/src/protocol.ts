/**
 * Protocollo di signaling AnonymX, versione 2.
 *
 * Differenze rispetto alla v1: l'autenticazione non è più legata al certificato
 * TLS (un browser non lo espone) ma all'AUDIENCE, cioè all'URL del server a cui
 * il client crede di parlare. Vedi ARCHITETTURA.md §3.4.
 *
 * Regole di design:
 *  - Ogni frame in ingresso è ostile finché non è validato.
 *  - Nessuna allocazione dimensionata su un valore dichiarato dal client.
 *  - Il campo `payload` di RELAY è OPACO: il server non lo interpreta mai,
 *    lo tratta come stringa base64 con un tetto rigido di lunghezza.
 *  - I codici di errore verso il client sono deliberatamente poveri: non
 *    devono permettere di dedurre lo stato interno del server.
 */

export const PROTOCOL_VERSION = 2;

export type AccountKind = 'standard' | 'guest';

// ─────────────────────────── Frame: server → client ───────────────────────────

export interface HelloFrame {
  t: 'HELLO';
  ver: number;
  /** 32 byte casuali, base64url. Da firmare per autenticarsi. */
  challenge: string;
  /** Millisecondi epoch. Il client lo usa solo per rilevare un drift grossolano. */
  serverTime: number;
  /** Il client deve rifiutarsi di proseguire sotto questa versione. */
  minVer: number;
}

export interface TurnCredentials {
  uris: readonly string[];
  username: string;
  credential: string;
  /** Secondi residui di validità. */
  ttl: number;
}

export interface AuthOkFrame {
  t: 'AUTH_OK';
  /** Identificativo effimero, valido solo per questa connessione. */
  sessionId: string;
  turn: TurnCredentials | null;
}

export interface AuthErrFrame {
  t: 'AUTH_ERR';
  code: AuthErrorCode;
}

export interface DeliverFrame {
  t: 'DELIVER';
  payload: string;
}

export interface RelayErrFrame {
  t: 'RELAY_ERR';
  code: RelayErrorCode;
  /** Eco del `cid` del RELAY a cui si riferisce l'errore, se il client ne aveva indicato uno. */
  cid?: string;
}

export interface PongFrame {
  t: 'PONG';
}

/** Risposta a `TURN`: credenziali fresche (o `null` se il server non ne emette). */
export interface TurnOkFrame {
  t: 'TURN_OK';
  turn: TurnCredentials | null;
}

export interface ByeFrame {
  t: 'BYE';
  reason: ByeReason;
}

export type ServerFrame =
  | HelloFrame
  | AuthOkFrame
  | AuthErrFrame
  | DeliverFrame
  | RelayErrFrame
  | PongFrame
  | TurnOkFrame
  | ByeFrame;

// ─────────────────────────── Frame: client → server ───────────────────────────

export interface AuthFrame {
  t: 'AUTH';
  /** base64url dell'hash SHA-256 della chiave pubblica. */
  fp: string;
  /** base64url della chiave pubblica Ed25519 grezza (32 byte). */
  pub: string;
  /** base64url della firma Ed25519 sul blob di autenticazione. */
  sig: string;
  kind: AccountKind;
  /**
   * Policy di instradamento dichiarata dal client per questa sessione.
   * Tenuta solo in RAM, cade con la connessione. È il "Filtro Anti-Guest".
   */
  acceptsGuests: boolean;
  /**
   * Audience: l'origine (schema+host+porta) del server a cui il client crede
   * di essere connesso, normalizzata con `normalizeAudience`. È dentro la firma,
   * quindi una firma prodotta per un server non vale su un altro.
   */
  aud: string;
}

export interface RelayFrame {
  t: 'RELAY';
  /** Fingerprint del destinatario. */
  to: string;
  /** Busta opaca, base64. Il mittente è dentro, cifrato. */
  payload: string;
  /**
   * Identificativo di correlazione scelto dal client (opzionale, max 24 caratteri
   * base64url). Il server lo restituisce identico in un eventuale `RELAY_ERR`, così
   * il client sa QUALE invio è fallito. Il server non lo interpreta né lo conserva.
   */
  cid?: string;
}

export interface PingFrame {
  t: 'PING';
}

/**
 * Richiesta di credenziali TURN nuove. Le credenziali dell'AUTH_OK durano `ttl` secondi: un
 * client che resta connesso più a lungo le chiede qui, senza ricollegarsi. Solo da autenticati.
 */
export interface TurnRequestFrame {
  t: 'TURN';
}

export type ClientFrame = AuthFrame | RelayFrame | PingFrame | TurnRequestFrame;

// ─────────────────────────────── Codici di errore ──────────────────────────────

export type AuthErrorCode =
  | 'BAD_FRAME'
  | 'BAD_SIGNATURE'
  | 'BAD_FINGERPRINT'
  | 'BAD_AUDIENCE'
  | 'UNSUPPORTED_VERSION'
  | 'RATE_LIMITED'
  | 'ALREADY_AUTHENTICATED';

/**
 * Il server attuale non emette `UNREACHABLE`: una busta non consegnabile
 * (destinatario offline, guest rifiutato, fingerprint mai esistito) viene
 * scartata in silenzio, così il relay non può essere usato come oracolo di
 * presenza. Il codice resta nel protocollo per compatibilità con client e
 * server di versioni precedenti; gli altri errori dipendono solo dal mittente.
 */
export type RelayErrorCode = 'UNREACHABLE' | 'TOO_LARGE' | 'RATE_LIMITED' | 'NOT_AUTHENTICATED';

export type ByeReason = 'IDLE_TIMEOUT' | 'PROTOCOL_ERROR' | 'SERVER_SHUTDOWN' | 'REPLACED';

// ────────────────────────────────── Audience ───────────────────────────────────

/**
 * Normalizza un URL di server in un'audience: `schema://host[:porta]`, minuscolo,
 * senza percorso, senza porta di default. Ritorna null se l'URL non è valido.
 *
 * La STESSA funzione, con gli stessi vettori di test, esiste nel client: se le
 * due implementazioni divergono, l'autenticazione fallisce in modo evidente.
 */
export function normalizeAudience(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.hostname === '') return null;
  const port = url.port === '' ? '' : `:${url.port}`;
  return `${url.protocol}//${url.hostname.toLowerCase()}${port}`;
}

// ────────────────────────────────── Validazione ────────────────────────────────

export interface ParseOk {
  ok: true;
  frame: ClientFrame;
}
export interface ParseErr {
  ok: false;
  /** Motivo interno, per il log. Non viene mai inviato al client così com'è. */
  reason: string;
}
export type ParseResult = ParseOk | ParseErr;

const B64URL_32 = /^[A-Za-z0-9_-]{43}$/; // 32 byte in base64url senza padding
const B64URL_64 = /^[A-Za-z0-9_-]{86}$/; // 64 byte in base64url senza padding
const B64_ANY = /^[A-Za-z0-9+/]+={0,2}$/;
const CID_RE = /^[A-Za-z0-9_-]{1,24}$/;
const AUDIENCE_MAX = 200;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return false;
  if (Object.prototype.hasOwnProperty.call(v, '__proto__') || Object.prototype.hasOwnProperty.call(v, 'constructor') || Object.prototype.hasOwnProperty.call(v, 'prototype')) {
    return false;
  }
  return true;
}

/**
 * Analizza un frame in arrivo.
 *
 * `raw` deve essere già stato controllato per dimensione dal chiamante: qui
 * non facciamo assunzioni ma non possiamo nemmeno evitare il costo del parse.
 */
export function parseClientFrame(raw: string, maxPayloadBytes: number): ParseResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'json non valido' };
  }

  if (!isPlainObject(value)) return { ok: false, reason: 'frame non è un oggetto' };

  const t = value.t;
  if (typeof t !== 'string') return { ok: false, reason: 'campo t mancante' };

  switch (t) {
    case 'AUTH': {
      const { fp, pub, sig, kind, acceptsGuests, aud } = value;
      if (typeof fp !== 'string' || !B64URL_32.test(fp)) {
        return { ok: false, reason: 'fp malformato' };
      }
      if (typeof pub !== 'string' || !B64URL_32.test(pub)) {
        return { ok: false, reason: 'pub malformata' };
      }
      if (typeof sig !== 'string' || !B64URL_64.test(sig)) {
        return { ok: false, reason: 'sig malformata' };
      }
      if (kind !== 'standard' && kind !== 'guest') {
        return { ok: false, reason: 'kind sconosciuto' };
      }
      if (typeof acceptsGuests !== 'boolean') {
        return { ok: false, reason: 'acceptsGuests non booleano' };
      }
      if (typeof aud !== 'string' || aud.length === 0 || aud.length > AUDIENCE_MAX) {
        return { ok: false, reason: 'aud malformata' };
      }
      return { ok: true, frame: { t: 'AUTH', fp, pub, sig, kind, acceptsGuests, aud } };
    }

    case 'RELAY': {
      const { to, payload, cid } = value;
      if (typeof to !== 'string' || !B64URL_32.test(to)) {
        return { ok: false, reason: 'to malformato' };
      }
      if (cid !== undefined && (typeof cid !== 'string' || !CID_RE.test(cid))) {
        return { ok: false, reason: 'cid malformato' };
      }
      if (typeof payload !== 'string' || payload.length === 0) {
        return { ok: false, reason: 'payload assente' };
      }
      if (!B64_ANY.test(payload)) {
        return { ok: false, reason: 'payload non base64' };
      }
      // Lunghezza stimata SENZA decodificare: 4 caratteri base64 = 3 byte.
      // Evita di allocare un Buffer da un valore controllato dall'attaccante.
      const approxBytes = Math.floor((payload.length * 3) / 4);
      if (approxBytes > maxPayloadBytes) {
        return { ok: false, reason: 'payload oltre il limite' };
      }
      return {
        ok: true,
        frame: cid === undefined ? { t: 'RELAY', to, payload } : { t: 'RELAY', to, payload, cid },
      };
    }

    case 'PING':
      return { ok: true, frame: { t: 'PING' } };

    case 'TURN':
      return { ok: true, frame: { t: 'TURN' } };

    default:
      return { ok: false, reason: `tipo sconosciuto: ${t.slice(0, 16)}` };
  }
}

export function encodeFrame(frame: ServerFrame): string {
  return JSON.stringify(frame);
}
