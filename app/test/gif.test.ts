import { describe, expect, it } from 'vitest';

import { encodeGif, lzwEncode, quantizeFrames } from '../src/core/gif';

function lzwDecode(minCodeSize: number, data: Uint8Array, expected: number): number[] {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const fresh = (): Array<number[] | undefined> => {
    const d: Array<number[] | undefined> = [];
    for (let i = 0; i < clear; i++) d[i] = [i];
    return d;
  };
  let dict = fresh();
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let bit = 0;
  const out: number[] = [];
  const read = (): number => {
    let v = 0;
    for (let i = 0; i < codeSize; i++) {
      const byte = data[bit >> 3] ?? 0;
      v |= ((byte >> (bit & 7)) & 1) << i;
      bit++;
    }
    return v;
  };
  let prev: number[] | null = null;
  for (let guard = 0; guard < expected * 4 + 64; guard++) {
    const code = read();
    if (code === clear) {
      dict = fresh();
      codeSize = minCodeSize + 1;
      next = eoi + 1;
      prev = null;
      continue;
    }
    if (code === eoi) break;
    let entry: number[] | undefined;
    if (code < next && dict[code]) entry = dict[code];
    else if (code === next && prev) entry = [...prev, prev[0]!];
    if (!entry) throw new Error(`codice LZW non valido: ${code}`);
    for (const v of entry) out.push(v);
    if (prev && next < 4096) {
      dict[next] = [...prev, entry[0]!];
      next++;
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prev = entry;
  }
  return out;
}

interface ParsedGif {
  version: string;
  width: number;
  height: number;
  gctColors: number;
  loop: number | null;
  frames: Array<{ delay: number; disposal: number; pixels: number[]; left: number; top: number; w: number; h: number }>;
}

function parseGif(bytes: Uint8Array): ParsedGif {
  const u16 = (o: number) => bytes[o]! | (bytes[o + 1]! << 8);
  const version = String.fromCharCode(...bytes.subarray(0, 6));
  const width = u16(6);
  const height = u16(8);
  const packed = bytes[10]!;
  const gctColors = packed & 0x80 ? 1 << ((packed & 7) + 1) : 0;
  let p = 13 + gctColors * 3;
  const out: ParsedGif = { version, width, height, gctColors, loop: null, frames: [] };
  let delay = 0;
  let disposal = 0;
  const readSub = (): Uint8Array => {
    const parts: Uint8Array[] = [];
    for (;;) {
      const n = bytes[p++]!;
      if (n === 0) break;
      parts.push(bytes.subarray(p, p + n));
      p += n;
    }
    const total = parts.reduce((s, x) => s + x.length, 0);
    const all = new Uint8Array(total);
    let o = 0;
    for (const x of parts) {
      all.set(x, o);
      o += x.length;
    }
    return all;
  };
  while (p < bytes.length) {
    const intro = bytes[p++]!;
    if (intro === 0x3b) break;
    if (intro === 0x21) {
      const label = bytes[p++]!;
      if (label === 0xf9) {
        const n = bytes[p++]!;
        const flags = bytes[p]!;
        disposal = (flags >> 2) & 7;
        delay = u16(p + 1);
        p += n;
        p++;
      } else {
        const sub = readSub();
        if (label === 0xff) {
          const name = String.fromCharCode(...sub.subarray(0, 11));
          if (name === 'NETSCAPE2.0') out.loop = sub[12]! | (sub[13]! << 8);
        }
      }
      continue;
    }
    if (intro === 0x2c) {
      const left = u16(p);
      const top = u16(p + 2);
      const w = u16(p + 4);
      const h = u16(p + 6);
      const flags = bytes[p + 8]!;
      p += 9;
      if (flags & 0x80) p += (1 << ((flags & 7) + 1)) * 3;
      const minCodeSize = bytes[p++]!;
      const data = readSub();
      out.frames.push({ delay, disposal, left, top, w, h, pixels: lzwDecode(minCodeSize, data, w * h) });
      continue;
    }
    throw new Error(`blocco GIF sconosciuto ${intro} a ${p - 1}`);
  }
  return out;
}

function solid(width: number, height: number, r: number, g: number, b: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    d[i * 4] = r;
    d[i * 4 + 1] = g;
    d[i * 4 + 2] = b;
    d[i * 4 + 3] = 255;
  }
  return d;
}

function pattern(width: number, height: number, seed: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(width * height * 4);
  let s = seed >>> 0;
  for (let i = 0; i < width * height; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    d[i * 4] = s & 0xff;
    d[i * 4 + 1] = (s >>> 8) & 0xff;
    d[i * 4 + 2] = (s >>> 16) & 0xff;
    d[i * 4 + 3] = 255;
  }
  return d;
}

describe('codificatore GIF', () => {
  it('produce un GIF89a valido con dimensioni, palette e trailer', () => {
    const frames = [{ data: solid(8, 6, 255, 102, 0), delayCs: 8 }];
    const gif = encodeGif(8, 6, frames);
    expect(String.fromCharCode(...gif.subarray(0, 6))).toBe('GIF89a');
    const p = parseGif(gif);
    expect(p.width).toBe(8);
    expect(p.height).toBe(6);
    expect(p.gctColors).toBeGreaterThanOrEqual(2);
    expect(p.loop).toBeNull();
    expect(p.frames).toHaveLength(1);
    expect(p.frames[0]!.delay).toBe(8);
    expect(gif[gif.length - 1]).toBe(0x3b);
    expect(p.frames[0]!.pixels).toEqual(new Array(48).fill(p.frames[0]!.pixels[0]));
  });

  it('con più fotogrammi imposta il ciclo infinito e conserva ritardi e indici quantizzati', () => {
    const w = 24;
    const h = 16;
    const frames = [
      { data: pattern(w, h, 1), delayCs: 8 },
      { data: pattern(w, h, 2), delayCs: 10 },
      { data: solid(w, h, 10, 200, 30), delayCs: 6 },
    ];
    const gif = encodeGif(w, h, frames, { colors: 64 });
    const p = parseGif(gif);
    expect(p.loop).toBe(0);
    expect(p.frames).toHaveLength(3);
    expect(p.frames.map((f) => f.delay)).toEqual([8, 10, 6]);
    const q = quantizeFrames(frames, w, h, 64);
    expect(q.palette.length / 3).toBeLessThanOrEqual(64);
    for (let i = 0; i < 3; i++) {
      expect(Array.from(p.frames[i]!.pixels)).toEqual(Array.from(q.indices[i]!));
    }
    expect(p.frames[2]!.pixels.every((v) => v === p.frames[2]!.pixels[0])).toBe(true);
  });

  it('lascia indici nel range della palette e gestisce immagini a un solo colore', () => {
    const q = quantizeFrames([{ data: solid(4, 4, 0, 0, 0) }], 4, 4, 256);
    expect(q.palette.length).toBe(3);
    expect(q.indices[0]!.every((v) => v === 0)).toBe(true);
    expect(new Set(Array.from(q.indices[0]!))).toEqual(new Set([0]));
    const gif = encodeGif(4, 4, [{ data: solid(4, 4, 0, 0, 0), delayCs: 10 }]);
    expect(parseGif(gif).frames[0]!.pixels).toEqual(new Array(16).fill(0));
  });

  it('LZW gestisce sequenze lunghe con crescita del codice e reset del dizionario', () => {
    const n = 9000;
    const idx = new Uint8Array(n);
    let s = 7;
    for (let i = 0; i < n; i++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      idx[i] = (s >>> 20) % 32 + i % 3;
    }
    const enc = lzwEncode(idx, 8);
    const dec = lzwDecode(8, enc, n);
    expect(dec.length).toBe(n);
    expect(dec).toEqual(Array.from(idx));
  });

  it('rifiuta una lista di fotogrammi vuota', () => {
    expect(() => encodeGif(10, 10, [])).toThrow();
  });
});
