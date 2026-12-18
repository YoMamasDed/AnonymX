/**
 * Identità di rete (Ed25519), ID utente condivisibile e numero di sicurezza.
 *
 * L'identità di rete è ciò che il server vede (tramite il fingerprint) e ciò che
 * firma richieste e autenticazione. È distinta dalla chiave d'identità del
 * protocollo Signal (Curve25519): le due sono legate da una firma scambiata
 * nelle richieste di contatto (vedi domain/requests.ts).
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

import { b64u, bs, concat, ctEqual, randomBytes, utf8, type Bytes } from './bytes.js';

export interface Identity {
  /** Seme Ed25519 (32 byte). Segreto. */
  readonly seed: Bytes;
  readonly publicKey: Bytes;
  /** base64url(SHA-256(publicKey)), 43 caratteri. */
  readonly fingerprint: string;
}

export function fingerprintBytes(publicKey: Uint8Array): Bytes {
  return bs(sha256(publicKey));
}

export function fingerprintOf(publicKey: Uint8Array): string {
  return b64u(fingerprintBytes(publicKey));
}

export function identityFromSeed(seed: Uint8Array): Identity {
  if (seed.length !== 32) throw new Error('il seme Ed25519 deve essere di 32 byte');
  const copy = bs(Uint8Array.from(seed));
  const publicKey = bs(ed25519.getPublicKey(copy));
  return { seed: copy, publicKey, fingerprint: fingerprintOf(publicKey) };
}

export function generateIdentity(): Identity {
  return identityFromSeed(randomBytes(32));
}

export function signMessage(identity: Identity, message: Uint8Array): Bytes {
  return bs(ed25519.sign(message, identity.seed));
}

/** Non lancia mai: una firma illeggibile è semplicemente una firma sbagliata. */
export function verifySignature(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    return ed25519.verify(signature, message, publicKey, { zip215: false });
  } catch {
    return false;
  }
}

// ───────────────────────────────── ID utente ─────────────────────────────────

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ID_DOMAIN = utf8('ANONYMX-ID-v1\0');

function base32Encode(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text: string): Bytes | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  // I bit residui devono essere zero: una codifica canonica ha una sola forma.
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null;
  return Uint8Array.from(out) as Bytes;
}

function idChecksum(publicKey: Uint8Array): Bytes {
  return bs(sha256(concat(ID_DOMAIN, publicKey))).slice(0, 4);
}

/**
 * ID utente: base32(chiave pubblica ‖ checksum a 4 byte), a gruppi di 5.
 * Contiene l'INTERA chiave pubblica (serve a cifrare verso il destinatario
 * prima di aver mai parlato con lui), quindi è lungo: 58 caratteri.
 */
export function encodeUserId(publicKey: Uint8Array): string {
  if (publicKey.length !== 32) throw new Error('chiave pubblica non valida');
  const raw = base32Encode(concat(publicKey, idChecksum(publicKey)));
  return raw.match(/.{1,5}/g)!.join('-');
}

export interface DecodedUserId {
  publicKey: Bytes;
  fingerprint: string;
}

/** Tollera maiuscole/minuscole, spazi e trattini. Rifiuta checksum errati e chiavi non valide. */
export function decodeUserId(text: string): DecodedUserId | null {
  const cleaned = text.toUpperCase().replace(/[\s-]/g, '');
  if (cleaned.length !== 58) return null;
  const raw = base32Decode(cleaned);
  if (raw === null || raw.length !== 36) return null;
  const publicKey = raw.slice(0, 32);
  const checksum = raw.slice(32);
  if (!ctEqual(checksum, idChecksum(publicKey))) return null;
  try {
    // Deve essere un punto valido della curva: serve alla conversione in X25519.
    ed25519.utils.toMontgomery(publicKey);
  } catch {
    return null;
  }
  return { publicKey, fingerprint: fingerprintOf(publicKey) };
}

// ───────────────────────────────── Numero di sicurezza ─────────────────────────────────

const SAFETY_DOMAIN = utf8('ANONYMX-SAFETY-v1\0');

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * 60 cifre (12 gruppi da 5) identiche sui due dispositivi se, e solo se, le due
 * parti hanno la stessa coppia di chiavi di rete. Simmetrico: l'ordine non conta.
 * Confrontarlo a voce o di persona esclude un intermediario sulla richiesta iniziale.
 */
export function safetyNumber(publicKeyA: Uint8Array, publicKeyB: Uint8Array): string {
  const [lo, hi] = compareBytes(publicKeyA, publicKeyB) <= 0 ? [publicKeyA, publicKeyB] : [publicKeyB, publicKeyA];
  const digest = sha512(concat(SAFETY_DOMAIN, lo, hi));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = n * 256 + digest[i * 5 + j]!;
    groups.push(String(n % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}
