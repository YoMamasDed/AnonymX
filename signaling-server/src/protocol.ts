export const PROTOCOL_VERSION = 2;

export type AccountKind = 'standard' | 'guest';

export interface HelloFrame {
  t: 'HELLO';
  ver: number;
  challenge: string;
  serverTime: number;
  minVer: number;
}

export interface TurnCredentials {
  uris: readonly string[];
  username: string;
  credential: string;
  ttl: number;
}

export interface AuthOkFrame {
  t: 'AUTH_OK';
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
  cid?: string;
}

export interface PongFrame {
  t: 'PONG';
}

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

export interface AuthFrame {
  t: 'AUTH';
  fp: string;
  pub: string;
  sig: string;
  kind: AccountKind;
  acceptsGuests: boolean;
  aud: string;
}

export interface RelayFrame {
  t: 'RELAY';
  to: string;
  payload: string;
  cid?: string;
}

export interface PingFrame {
  t: 'PING';
}

export interface TurnRequestFrame {
  t: 'TURN';
}

export type ClientFrame = AuthFrame | RelayFrame | PingFrame | TurnRequestFrame;

export type AuthErrorCode =
  | 'BAD_FRAME'
  | 'BAD_SIGNATURE'
  | 'BAD_FINGERPRINT'
  | 'BAD_AUDIENCE'
  | 'UNSUPPORTED_VERSION'
  | 'RATE_LIMITED'
  | 'ALREADY_AUTHENTICATED';

export type RelayErrorCode = 'UNREACHABLE' | 'TOO_LARGE' | 'RATE_LIMITED' | 'NOT_AUTHENTICATED';

export type ByeReason = 'IDLE_TIMEOUT' | 'PROTOCOL_ERROR' | 'SERVER_SHUTDOWN' | 'REPLACED';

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

export interface ParseOk {
  ok: true;
  frame: ClientFrame;
}
export interface ParseErr {
  ok: false;
  reason: string;
}
export type ParseResult = ParseOk | ParseErr;

const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;
const B64URL_64 = /^[A-Za-z0-9_-]{86}$/;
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
