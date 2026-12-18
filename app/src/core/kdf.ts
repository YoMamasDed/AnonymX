import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf as nobleHkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { bs, type Bytes } from './bytes.js';

export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Bytes {
  return bs(nobleHkdf(sha256, ikm, salt, info, length));
}

export interface Argon2Params {
  m: number;
  t: number;
  p: number;
}

export const ARGON2_DEFAULT: Argon2Params = { m: 64 * 1024, t: 3, p: 1 };

export const ARGON2_LIMITS = { mMin: 8, mMax: 256 * 1024, tMin: 1, tMax: 10, pMin: 1, pMax: 8 } as const;

export function validateArgon2Params(p: Argon2Params): void {
  const L = ARGON2_LIMITS;
  const ok =
    Number.isInteger(p.m) && p.m >= L.mMin && p.m <= L.mMax &&
    Number.isInteger(p.t) && p.t >= L.tMin && p.t <= L.tMax &&
    Number.isInteger(p.p) && p.p >= L.pMin && p.p <= L.pMax;
  if (!ok) throw new Error('parametri Argon2 fuori dai limiti accettati');
}

export async function deriveKek(
  password: string,
  salt: Uint8Array,
  params: Argon2Params,
  onProgress?: (fraction: number) => void,
): Promise<Bytes> {
  validateArgon2Params(params);
  const pw = new TextEncoder().encode(password.normalize('NFKC'));
  try {
    const out = await argon2idAsync(pw, salt, {
      m: params.m,
      t: params.t,
      p: params.p,
      dkLen: 32,
      asyncTick: 16,
      onProgress,
    });
    return bs(out);
  } finally {
    pw.fill(0);
  }
}
