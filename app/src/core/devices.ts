import { b64u, bs, concat, fromB64u, randomBytes, utf8, type Bytes } from './bytes.js';
import { decodeUserId, fingerprintOf, generateIdentity, identityFromSeed, signMessage, verifySignature, type Identity } from './identity.js';

export type DeviceRole = 'primary' | 'linked';

export interface DeviceRecord {
  id: string;
  pub: Bytes;
  name: string;
  platform: string;
  role: DeviceRole;
  addedAt: number;
  lastSeenAt: number;
}

export interface LocalDevice {
  v: 1;
  username: string;
  id: string;
  pub: Bytes;
  seed: Bytes;
  name: string;
  platform: string;
  role: DeviceRole;
  addedAt: number;
  localPass?: string;
  primary?: { id: string; pub: Bytes };
  paired?: boolean;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function memoryKeyValueStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

export function safeKeyValueStore(raw: Pick<KeyValueStore, 'getItem' | 'setItem' | 'removeItem'>): KeyValueStore {
  return {
    getItem(key) {
      try {
        return raw.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        raw.setItem(key, value);
      } catch {
      }
    },
    removeItem(key) {
      try {
        raw.removeItem(key);
      } catch {
      }
    },
  };
}

const LAST_KEY = 'ax.device.last';
const OFFER_VERSION = 1;
export const OFFER_TTL_MS = 10 * 60_000;
export const DEVICE_NAME_MAX = 40;
const LOCKED = new TextDecoder('utf-8', { fatal: true });

export interface PairOffer {
  v: 1;
  u: string;
  n: string;
  p: string;
  k: string;
  s: string;
  e: number;
}

function normUser(username: string): string {
  return username.normalize('NFKC').trim().toLowerCase();
}

function deviceKey(username: string): string {
  return `ax.device.${normUser(username)}`;
}

function toB64uField(value: unknown, bytes: number): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    return fromB64u(value).length === bytes ? value : null;
  } catch {
    return null;
  }
}

export function cleanDeviceText(value: unknown, max = DEVICE_NAME_MAX): string {
  if (typeof value !== 'string') return '';
  const cleaned = [...value]
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 32 && code !== 127 ? ch : ' ';
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return [...cleaned].slice(0, max).join('');
}

export function encodePairOffer(offer: PairOffer): string {
  return b64u(utf8(JSON.stringify(offer)));
}

export function decodePairOffer(text: string): PairOffer | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const link = /#\/link\/([A-Za-z0-9_-]+)\/?$/.exec(trimmed);
  const code = link ? link[1]! : trimmed;
  if (!/^[A-Za-z0-9_-]{16,4000}$/.test(code)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(LOCKED.decode(fromB64u(code)));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== OFFER_VERSION) return null;
  if (typeof o.n !== 'string' || o.n.length < 1 || o.n.length > 64) return null;
  const p = toB64uField(o.p, 32);
  const k = toB64uField(o.k, 32);
  const s = toB64uField(o.s, 24);
  if (!p || !k || !s) return null;
  if (fingerprintOf(fromB64u(k)) !== p) return null;
  if (typeof o.u !== 'string' || !decodeUserId(o.u)) return null;
  if (typeof o.e !== 'number' || !Number.isFinite(o.e)) return null;
  return { v: 1, u: o.u, n: o.n, p, k, s, e: o.e };
}

export function pairLink(baseUrl: string, code: string): string {
  return `${baseUrl.replace(/[?#].*$/, '')}#/link/${code}`;
}

export function platformOf(ua?: string): string {
  const s = (ua ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
  if (/ipad/.test(s)) return 'iPad';
  if (/iphone|ipod/.test(s)) return 'iPhone';
  if (/android/.test(s)) return 'Android';
  if (/windows/.test(s)) return 'Windows';
  if (/mac os|macintosh/.test(s)) return 'macOS';
  if (/linux/.test(s)) return 'Linux';
  return 'Browser';
}

export function deviceBaseName(platform: string): string {
  switch (platform) {
    case 'Android':
      return 'Telefono Android';
    case 'iPhone':
      return 'iPhone';
    case 'iPad':
      return 'iPad';
    case 'Windows':
      return 'PC Windows';
    case 'macOS':
      return 'Mac';
    case 'Linux':
      return 'PC Linux';
    default:
      return 'Browser';
  }
}

export function defaultDeviceName(platform: string, taken: readonly string[] = []): string {
  const base = deviceBaseName(platform);
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i++) {
    const next = `${base} ${i}`;
    if (!used.has(next.toLowerCase())) return next;
  }
  return `${base} ${Math.floor(Math.random() * 900 + 100)}`;
}

function serializeLocal(rec: LocalDevice): string {
  return JSON.stringify({
    v: 1,
    username: rec.username,
    id: rec.id,
    pub: b64u(rec.pub),
    seed: b64u(rec.seed),
    name: rec.name,
    platform: rec.platform,
    role: rec.role,
    addedAt: rec.addedAt,
    ...(rec.localPass ? { localPass: rec.localPass } : {}),
    ...(rec.primary ? { primary: { id: rec.primary.id, pub: b64u(rec.primary.pub) } } : {}),
    ...(rec.paired ? { paired: true } : {}),
  });
}

export function loadLocalDevice(local: KeyValueStore, username: string): LocalDevice | null {
  const raw = local.getItem(deviceKey(username));
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const o = parsed as Record<string, unknown>;
  if (o.v !== 1 || typeof o.username !== 'string' || typeof o.id !== 'string' || typeof o.name !== 'string') return null;
  if (o.role !== 'primary' && o.role !== 'linked') return null;
  const pub = toB64uField(o.pub, 32);
  const seed = toB64uField(o.seed, 32);
  if (!pub || !seed || typeof o.addedAt !== 'number') return null;
  let primary: LocalDevice['primary'];
  if (typeof o.primary === 'object' && o.primary !== null) {
    const p = o.primary as Record<string, unknown>;
    const pk = toB64uField(p.pub, 32);
    if (typeof p.id === 'string' && pk) primary = { id: p.id, pub: fromB64u(pk) };
  }
  return {
    v: 1,
    username: o.username,
    id: o.id,
    pub: fromB64u(pub),
    seed: fromB64u(seed),
    name: cleanDeviceText(o.name) || 'Dispositivo',
    platform: cleanDeviceText(o.platform, 24) || 'Browser',
    role: o.role,
    addedAt: o.addedAt,
    ...(typeof o.localPass === 'string' && o.localPass.length > 0 ? { localPass: o.localPass } : {}),
    ...(primary ? { primary } : {}),
    ...(o.paired === true ? { paired: true } : {}),
  };
}

export function saveLocalDevice(local: KeyValueStore, rec: LocalDevice): void {
  local.setItem(deviceKey(rec.username), serializeLocal(rec));
}

export function removeLocalDevice(local: KeyValueStore, username: string): void {
  local.removeItem(deviceKey(username));
  const last = loadLastDeviceUsername(local);
  if (last !== null && normUser(last) === normUser(username)) local.removeItem(LAST_KEY);
}

export function loadLastDeviceUsername(local: KeyValueStore): string | null {
  const last = local.getItem(LAST_KEY);
  return last && last.trim() !== '' ? last : null;
}

export function setLastDeviceUsername(local: KeyValueStore, username: string | null): void {
  if (username) local.setItem(LAST_KEY, username);
  else local.removeItem(LAST_KEY);
}

export function localDeviceIdentity(rec: LocalDevice): Identity {
  return identityFromSeed(rec.seed);
}

export function newLocalDevice(
  username: string,
  role: DeviceRole,
  options: { platform?: string; taken?: readonly string[]; name?: string; now?: number } = {},
): LocalDevice {
  const identity = generateIdentity();
  const platform = options.platform ?? platformOf();
  return {
    v: 1,
    username,
    id: identity.fingerprint,
    pub: identity.publicKey,
    seed: identity.seed,
    name: cleanDeviceText(options.name ?? '', DEVICE_NAME_MAX) || defaultDeviceName(platform, options.taken ?? []),
    platform,
    role,
    addedAt: options.now ?? Date.now(),
  };
}

export function deviceRecordValid(value: unknown): value is DeviceRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    r.pub instanceof Uint8Array &&
    r.pub.length === 32 &&
    fingerprintOf(r.pub) === r.id &&
    typeof r.name === 'string' &&
    typeof r.platform === 'string' &&
    (r.role === 'primary' || r.role === 'linked') &&
    typeof r.addedAt === 'number' &&
    typeof r.lastSeenAt === 'number'
  );
}

const INNER_DOMAIN = utf8('ANONYMX-DEVICE-v1\0');

export interface VerifiedInner {
  t: string;
  from: string;
  pub: Bytes;
  inner: Record<string, unknown>;
}

export function signInner(
  identity: Identity,
  payload: { t: string } & Record<string, unknown>,
  nonce: Uint8Array = randomBytes(16),
): Record<string, unknown> {
  const base: Record<string, unknown> = { ...payload, from: identity.fingerprint, pub: b64u(identity.publicKey), n: b64u(bs(nonce)) };
  const sig = signMessage(identity, concat(INNER_DOMAIN, utf8(JSON.stringify(base))));
  return { ...base, sig: b64u(sig) };
}

export function verifyInner(raw: unknown): VerifiedInner | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.t !== 'string' || typeof obj.from !== 'string' || typeof obj.pub !== 'string' || typeof obj.sig !== 'string') return null;
  const pub = toB64uField(obj.pub, 32);
  const sig = toB64uField(obj.sig, 64);
  if (!pub || !sig) return null;
  const publicKey = fromB64u(pub);
  if (fingerprintOf(publicKey) !== obj.from) return null;
  const { sig: _sig, ...base } = obj;
  if (!verifySignature(publicKey, concat(INNER_DOMAIN, utf8(JSON.stringify(base))), fromB64u(sig))) return null;
  return { t: obj.t, from: obj.from, pub: publicKey, inner: base };
}
