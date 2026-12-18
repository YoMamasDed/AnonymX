/**
 * Primitive crittografiche del signaling server su Cloudflare Workers.
 *
 * Sono le stesse del server Node (../signaling-server/src/crypto.ts), riscritte
 * con la Web Crypto API disponibile nel runtime dei Worker: niente `node:crypto`,
 * niente Buffer. Ambito invariato: il server verifica solo la prova di possesso
 * della chiave Ed25519 (sfida firmata) e produce credenziali TURN a tempo.
 */

import type { AccountKind } from '../../signaling-server/src/protocol.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Dominio di separazione. Impedisce che una firma valida qui lo sia altrove. */
const AUTH_DOMAIN = encoder.encode('ANONYMX-AUTH-v2');

const KIND_BYTE: Record<AccountKind, number> = { standard: 0x01, guest: 0x02 };

export function utf8(s: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(s) as Uint8Array<ArrayBuffer>;
}

export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodifica base64url tollerante (accetta anche base64 standard con + e /). Ritorna null se non valido. */
export function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (s.length === 0) return new Uint8Array(0);
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return null;
  const unpadded = s.replace(/=+$/, '');
  const rem = unpadded.length % 4;
  if (rem === 1) return null;
  const b64 = unpadded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - rem) % 4);
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    return null;
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

/** Challenge da 32 byte. Consumato una sola volta, mai riutilizzato. */
export function generateChallenge(): Uint8Array<ArrayBuffer> {
  return randomBytes(32);
}

export function generateSessionId(): string {
  return toBase64Url(randomBytes(16));
}

/** Fingerprint = SHA-256 della chiave pubblica grezza, base64url senza padding. */
export async function fingerprintOf(publicKeyRaw: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', publicKeyRaw);
  return toBase64Url(new Uint8Array(digest));
}

/** HMAC-SHA256 in base64url: usato solo per pseudonimizzare l'origine di rete (sale casuale per esecuzione). */
export async function hmacSha256B64url(key: Uint8Array<ArrayBuffer>, message: Uint8Array<ArrayBuffer>): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', k, message)));
}

/**
 * Blob che il client deve firmare.
 *
 * Layout: dominio ‖ 0x00 ‖ kind ‖ acceptsGuests ‖ pub(32) ‖ challenge(32)
 *         ‖ u16be(len(aud)) ‖ aud
 *
 * DEVE restare identico a `buildAuthBlob` del server Node e del client: se le
 * implementazioni divergono, l'autenticazione fallisce in modo evidente.
 */
export function buildAuthBlob(params: {
  publicKeyRaw: Uint8Array;
  challenge: Uint8Array;
  kind: AccountKind;
  acceptsGuests: boolean;
  audience: string;
}): Uint8Array<ArrayBuffer> {
  const { publicKeyRaw, challenge, kind, acceptsGuests, audience } = params;
  const aud = encoder.encode(audience);
  const out = new Uint8Array(AUTH_DOMAIN.length + 1 + 1 + 1 + publicKeyRaw.length + challenge.length + 2 + aud.length);
  let o = 0;
  out.set(AUTH_DOMAIN, o);
  o += AUTH_DOMAIN.length;
  out[o++] = 0x00;
  out[o++] = KIND_BYTE[kind];
  out[o++] = acceptsGuests ? 0x01 : 0x00;
  out.set(publicKeyRaw, o);
  o += publicKeyRaw.length;
  out.set(challenge, o);
  o += challenge.length;
  out[o++] = (aud.length >>> 8) & 0xff;
  out[o++] = aud.length & 0xff;
  out.set(aud, o);
  return out;
}

/**
 * Verifica una firma Ed25519 su una chiave pubblica grezza (32 byte).
 * Ritorna false su qualunque anomalia, senza mai sollevare eccezioni: un input
 * malformato non deve poter distinguere il proprio errore da una firma sbagliata.
 */
export async function verifyEd25519(
  publicKeyRaw: Uint8Array<ArrayBuffer>,
  message: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (publicKeyRaw.length !== 32 || signature.length !== 64) return false;
  try {
    // I tipi di @cloudflare/workers-types non nominano AlgorithmIdentifier: si ricava dai metodi di SubtleCrypto.
    const algorithm = { name: 'Ed25519' } as unknown as Parameters<SubtleCrypto['importKey']>[2];
    const key = await crypto.subtle.importKey('raw', publicKeyRaw, algorithm, false, ['verify']);
    return await crypto.subtle.verify(
      algorithm as unknown as Parameters<SubtleCrypto['verify']>[0],
      key,
      signature,
      message,
    );
  } catch {
    return false;
  }
}

/**
 * Credenziali TURN a tempo, schema "TURN REST API" (draft-uberti-behave-turn-rest).
 *
 * username   = <unix-expiry>:<opaque>
 * credential = base64(HMAC-SHA1(username, sharedSecret))
 *
 * L'HMAC-SHA1 non è una scelta nostra: coturn implementa lo schema con SHA-1 e
 * non c'è alternativa interoperabile. L'`opaque` è casuale per sessione, mai il
 * fingerprint dell'utente.
 */
export async function makeTurnCredentials(params: {
  sharedSecret: string;
  ttlSec: number;
  nowMs?: number;
}): Promise<{ username: string; credential: string; ttl: number }> {
  const now = params.nowMs ?? Date.now();
  const expiry = Math.floor(now / 1000) + params.ttlSec;
  const opaque = toBase64Url(randomBytes(9));
  const username = `${expiry}:${opaque}`;
  const k = await crypto.subtle.importKey(
    'raw',
    utf8(params.sharedSecret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(username)));
  let bin = '';
  for (const b of mac) bin += String.fromCharCode(b);
  return { username, credential: btoa(bin), ttl: params.ttlSec };
}

/** Decodifica un frame WebSocket testuale in stringa (i byte arrivano già come stringa dal runtime). */
export function byteLength(s: string): number {
  return encoder.encode(s).length;
}

export function decodeUtf8(bytes: ArrayBuffer): string {
  return decoder.decode(bytes);
}
