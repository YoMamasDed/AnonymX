/**
 * Primitive crittografiche del signaling server.
 *
 * Ambito volutamente minimo. Il server NON partecipa alla crittografia end-to-end:
 * verifica soltanto che chi apre una sessione possieda la chiave privata
 * corrispondente al fingerprint che dichiara, e produce credenziali TURN a tempo.
 *
 * Tutto il resto — X3DH, Double Ratchet, gestione delle prekey — vive sui client.
 */

import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  verify as cryptoVerify,
} from 'node:crypto';
import type { AccountKind } from './protocol.js';

/** Dominio di separazione. Impedisce che una firma valida qui lo sia altrove. */
const AUTH_DOMAIN = Buffer.from('ANONYMX-AUTH-v2', 'utf8');

/** Prefisso DER SPKI per una chiave pubblica Ed25519 grezza da 32 byte. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const KIND_BYTE: Record<AccountKind, number> = { standard: 0x01, guest: 0x02 };

export function b64url(buf: Buffer): string {
  return buf.toString('base64url');
}

export function fromB64url(s: string): Buffer {
  return Buffer.from(s, 'base64url');
}

/** Challenge da 32 byte. Consumato una sola volta, mai riutilizzato. */
export function generateChallenge(): Buffer {
  return randomBytes(32);
}

export function generateSessionId(): string {
  return b64url(randomBytes(16));
}

/** Fingerprint = SHA-256 della chiave pubblica grezza. */
export function fingerprintOf(publicKeyRaw: Buffer): string {
  return b64url(createHash('sha256').update(publicKeyRaw).digest());
}

/**
 * Blob che il client deve firmare.
 *
 * Include l'audience: una firma prodotta per un server non è riproducibile su un
 * altro. Senza, un server malevolo potrebbe inoltrare la sfida di un server
 * terzo a un client che si è collegato a lui, farla firmare, e autenticarsi come
 * quel client sul server terzo.
 *
 * Layout: dominio ‖ 0x00 ‖ kind ‖ acceptsGuests ‖ pub(32) ‖ challenge(32)
 *         ‖ u16be(len(aud)) ‖ aud
 */
export function buildAuthBlob(params: {
  publicKeyRaw: Buffer;
  challenge: Buffer;
  kind: AccountKind;
  acceptsGuests: boolean;
  audience: string;
}): Buffer {
  const { publicKeyRaw, challenge, kind, acceptsGuests, audience } = params;
  const aud = Buffer.from(audience, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(aud.length, 0);
  return Buffer.concat([
    AUTH_DOMAIN,
    Buffer.from([0x00]),
    Buffer.from([KIND_BYTE[kind]]),
    Buffer.from([acceptsGuests ? 0x01 : 0x00]),
    publicKeyRaw,
    challenge,
    len,
    aud,
  ]);
}

/**
 * Verifica una firma Ed25519 su una chiave pubblica grezza.
 * Ritorna false su qualunque anomalia, senza mai sollevare eccezioni:
 * un input malformato non deve poter distinguere il proprio errore da
 * una firma semplicemente sbagliata.
 */
export function verifyEd25519(publicKeyRaw: Buffer, message: Buffer, signature: Buffer): boolean {
  if (publicKeyRaw.length !== 32 || signature.length !== 64) return false;
  try {
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, publicKeyRaw]),
      format: 'der',
      type: 'spki',
    });
    return cryptoVerify(null, message, key, signature);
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
 * Nota sull'HMAC-SHA1: non è una scelta nostra. coturn implementa lo schema con
 * SHA-1 e non c'è alternativa interoperabile. In questo uso HMAC-SHA1 resta
 * considerato sicuro (le collisioni su SHA-1 non attaccano HMAC).
 *
 * L'`opaque` NON deve essere il fingerprint dell'utente: il server TURN
 * conserverebbe un identificativo stabile nei propri log. Usiamo un valore
 * casuale per sessione.
 */
export function makeTurnCredentials(params: {
  sharedSecret: string;
  ttlSec: number;
  nowMs?: number;
}): { username: string; credential: string; ttl: number } {
  const now = params.nowMs ?? Date.now();
  const expiry = Math.floor(now / 1000) + params.ttlSec;
  const opaque = b64url(randomBytes(9));
  const username = `${expiry}:${opaque}`;
  const credential = createHmac('sha1', params.sharedSecret).update(username).digest('base64');
  return { username, credential, ttl: params.ttlSec };
}
