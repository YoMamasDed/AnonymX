/**
 * Derivazione di chiavi.
 *
 *  - `hkdf`: HKDF-SHA256 (RFC 5869) per ricavare sotto-chiavi da segreti già forti.
 *  - `deriveKek`: Argon2id per trasformare una password in una chiave. È l'unico
 *    punto in cui una password a bassa entropia entra nel sistema.
 */

import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf as nobleHkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { bs, type Bytes } from './bytes.js';

export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Bytes {
  return bs(nobleHkdf(sha256, ikm, salt, info, length));
}

export interface Argon2Params {
  /** Memoria in KiB. */
  m: number;
  /** Iterazioni. */
  t: number;
  /** Parallelismo (in JS è solo un parametro del tag: l'esecuzione è sequenziale). */
  p: number;
}

/**
 * Parametri di produzione: 64 MiB, 3 passate. È la seconda raccomandazione di
 * RFC 9106 con p=1, perché in JS un parallelismo maggiore non accelera il
 * difensore ma lascia comunque al GPU dell'attaccante lo stesso costo.
 */
export const ARGON2_DEFAULT: Argon2Params = { m: 64 * 1024, t: 3, p: 1 };

/** Limiti accettati quando si legge un header dal disco: evita che un header manomesso mandi in OOM. */
export const ARGON2_LIMITS = { mMin: 8, mMax: 256 * 1024, tMin: 1, tMax: 10, pMin: 1, pMax: 8 } as const;

export function validateArgon2Params(p: Argon2Params): void {
  const L = ARGON2_LIMITS;
  const ok =
    Number.isInteger(p.m) && p.m >= L.mMin && p.m <= L.mMax &&
    Number.isInteger(p.t) && p.t >= L.tMin && p.t <= L.tMax &&
    Number.isInteger(p.p) && p.p >= L.pMin && p.p <= L.pMax;
  if (!ok) throw new Error('parametri Argon2 fuori dai limiti accettati');
}

/**
 * Password → chiave di 32 byte.
 *
 * La password è normalizzata NFKC: la stessa parola digitata su tastiere o
 * sistemi diversi (composta/decomposta) deve produrre la stessa chiave.
 * `asyncTick` cede il controllo al ciclo degli eventi, così l'interfaccia non si blocca.
 */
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
