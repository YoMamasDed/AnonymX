import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

import { b64u, bs, concat, ctEqual, randomBytes, utf8, type Bytes } from './bytes.js';

export interface Identity {
  readonly seed: Bytes;
  readonly publicKey: Bytes;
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

export function verifySignature(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    return ed25519.verify(signature, message, publicKey, { zip215: false });
  } catch {
    return false;
  }
}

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
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null;
  return Uint8Array.from(out) as Bytes;
}

function idChecksum(publicKey: Uint8Array): Bytes {
  return bs(sha256(concat(ID_DOMAIN, publicKey))).slice(0, 4);
}

export function encodeUserId(publicKey: Uint8Array): string {
  if (publicKey.length !== 32) throw new Error('chiave pubblica non valida');
  const raw = base32Encode(concat(publicKey, idChecksum(publicKey)));
  return raw.match(/.{1,5}/g)!.join('-');
}

export interface DecodedUserId {
  publicKey: Bytes;
  fingerprint: string;
}

export function decodeUserId(text: string): DecodedUserId | null {
  const cleaned = text.toUpperCase().replace(/[\s-]/g, '');
  if (cleaned.length !== 58) return null;
  const raw = base32Decode(cleaned);
  if (raw === null || raw.length !== 36) return null;
  const publicKey = raw.slice(0, 32);
  const checksum = raw.slice(32);
  if (!ctEqual(checksum, idChecksum(publicKey))) return null;
  try {
    ed25519.utils.toMontgomery(publicKey);
  } catch {
    return null;
  }
  return { publicKey, fingerprint: fingerprintOf(publicKey) };
}

const SAFETY_DOMAIN = utf8('ANONYMX-SAFETY-v1\0');

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
}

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
