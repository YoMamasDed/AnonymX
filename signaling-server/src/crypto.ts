import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  verify as cryptoVerify,
} from 'node:crypto';
import type { AccountKind } from './protocol.js';

const AUTH_DOMAIN = Buffer.from('ANONYMX-AUTH-v2', 'utf8');

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const KIND_BYTE: Record<AccountKind, number> = { standard: 0x01, guest: 0x02 };

export function b64url(buf: Buffer): string {
  return buf.toString('base64url');
}

export function fromB64url(s: string): Buffer {
  return Buffer.from(s, 'base64url');
}

export function generateChallenge(): Buffer {
  return randomBytes(32);
}

export function generateSessionId(): string {
  return b64url(randomBytes(16));
}

export function fingerprintOf(publicKeyRaw: Buffer): string {
  return b64url(createHash('sha256').update(publicKeyRaw).digest());
}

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
