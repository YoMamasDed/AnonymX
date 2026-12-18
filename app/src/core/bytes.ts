/**
 * Utilità sui byte: codifiche, concatenazione, confronto a tempo costante.
 *
 * `Bytes` è `Uint8Array<ArrayBuffer>`: TypeScript ≥ 5.7 distingue i buffer
 * "normali" da quelli condivisi, e WebCrypto accetta solo i primi. Tutto ciò
 * che questo codice crea ha un ArrayBuffer proprio, quindi il cast è sicuro.
 */

export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Forza il tipo `Bytes` su un array che sappiamo avere un ArrayBuffer proprio. */
export function bs(a: Uint8Array): Bytes {
  return a as Bytes;
}

export function utf8(s: string): Bytes {
  return bs(encoder.encode(s));
}

/** Lancia se i byte non sono UTF-8 valido (fatal: true). */
export function fromUtf8(b: Uint8Array): string {
  return decoder.decode(b);
}

export function concat(...parts: Uint8Array[]): Bytes {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function u8(n: number): Bytes {
  return Uint8Array.of(n & 0xff);
}

export function u16be(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError(`u16 fuori intervallo: ${n}`);
  return Uint8Array.of((n >>> 8) & 0xff, n & 0xff);
}

export function u32be(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(`u32 fuori intervallo: ${n}`);
  return Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}

/** Interi fino a 2^53-1 (timestamp in millisecondi, contatori). */
export function u64be(n: number): Bytes {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`u64 fuori intervallo: ${n}`);
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n));
  return out;
}

export function readU16(b: Uint8Array, offset = 0): number {
  if (offset + 2 > b.length) throw new RangeError('lettura u16 oltre la fine');
  return (b[offset]! << 8) | b[offset + 1]!;
}

export function readU32(b: Uint8Array, offset = 0): number {
  if (offset + 4 > b.length) throw new RangeError('lettura u32 oltre la fine');
  return ((b[offset]! << 24) | (b[offset + 1]! << 16) | (b[offset + 2]! << 8) | b[offset + 3]!) >>> 0;
}

/** Prefisso di lunghezza u16 + dati: serializzazione non ambigua dei campi variabili. */
export function lp(data: Uint8Array): Bytes {
  return concat(u16be(data.length), data);
}

// ───────────────────────────────── base64 / hex ─────────────────────────────────

const CHUNK = 0x8000;

export function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

export function fromB64(text: string): Bytes {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64u(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const B64U_RE = /^[A-Za-z0-9_-]*$/;

export function fromB64u(text: string): Bytes {
  if (!B64U_RE.test(text)) throw new Error('base64url non valido');
  let s = text.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4 !== 0) s += '=';
  return fromB64(s);
}

export function hex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

export function fromHex(text: string): Bytes {
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) throw new Error('hex non valido');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// ───────────────────────────────── confronti / memoria ─────────────────────────────────

/** Confronto a tempo costante rispetto al contenuto (la lunghezza non è segreta). */
export function ctEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function randomBytes(n: number): Bytes {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** Azzera i buffer. In JS è un best-effort (il GC può aver già copiato), ma non costa nulla. */
export function wipe(...arrays: Array<Uint8Array | undefined>): void {
  for (const a of arrays) a?.fill(0);
}

/** Copia esatta in un ArrayBuffer (la libreria Signal vuole ArrayBuffer, non viste). */
export function toArrayBuffer(a: Uint8Array): ArrayBuffer {
  return a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength) as ArrayBuffer;
}

export function fromArrayBuffer(a: ArrayBuffer): Bytes {
  return new Uint8Array(a);
}

/** Intero casuale uniforme in [0, max) senza bias (campionamento per rifiuto). */
export function randomInt(max: number): number {
  if (!Number.isInteger(max) || max <= 0 || max > 0x1_0000_0000) throw new RangeError('max non valido');
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0]! < limit) return buf[0]! % max;
  }
}
