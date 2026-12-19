const BINS = 32768;
const MASK = 0x1f;

export interface GifFrame {
  data: Uint8Array | Uint8ClampedArray;
  delayCs: number;
}

interface Histogram {
  count: Uint32Array;
  r: Float64Array;
  g: Float64Array;
  b: Float64Array;
}

interface Box {
  bins: number[];
  count: number;
  range: number;
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
}

export interface Quantized {
  palette: number[];
  indices: Uint8Array[];
}

function histogram(frames: readonly { data: Uint8Array | Uint8ClampedArray }[], width: number, height: number): Histogram {
  const count = new Uint32Array(BINS);
  const r = new Float64Array(BINS);
  const g = new Float64Array(BINS);
  const b = new Float64Array(BINS);
  const pixels = width * height;
  for (const frame of frames) {
    const d = frame.data;
    for (let i = 0, p = 0; i < pixels; i++, p += 4) {
      const cr = d[p]!;
      const cg = d[p + 1]!;
      const cb = d[p + 2]!;
      const bin = ((cr >> 3) << 10) | ((cg >> 3) << 5) | (cb >> 3);
      count[bin] = count[bin]! + 1;
      r[bin] = r[bin]! + cr;
      g[bin] = g[bin]! + cg;
      b[bin] = b[bin]! + cb;
    }
  }
  return { count, r, g, b };
}

function makeBox(bins: number[], h: Histogram): Box {
  let count = 0;
  let rMin = MASK;
  let rMax = 0;
  let gMin = MASK;
  let gMax = 0;
  let bMin = MASK;
  let bMax = 0;
  for (const bin of bins) {
    count += h.count[bin]!;
    const r = bin >> 10;
    const g = (bin >> 5) & MASK;
    const b = bin & MASK;
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
  }
  return { bins, count, range: Math.max(rMax - rMin, gMax - gMin, bMax - bMin), rMin, rMax, gMin, gMax, bMin, bMax };
}

function splitBox(box: Box, h: Histogram): [Box, Box] | null {
  if (box.bins.length < 2 || box.range === 0) return null;
  const dr = box.rMax - box.rMin;
  const dg = box.gMax - box.gMin;
  const db = box.bMax - box.bMin;
  const shift = dr >= dg && dr >= db ? 10 : dg >= db ? 5 : 0;
  const sorted = [...box.bins].sort((a, b) => ((a >> shift) & MASK) - ((b >> shift) & MASK));
  const half = box.count / 2;
  let acc = 0;
  let cut = 1;
  for (let i = 0; i < sorted.length - 1; i++) {
    acc += h.count[sorted[i]!]!;
    cut = i + 1;
    if (acc >= half) break;
  }
  return [makeBox(sorted.slice(0, cut), h), makeBox(sorted.slice(cut), h)];
}

function paletteOf(boxes: Box[], h: Histogram): number[] {
  const out: number[] = [];
  for (const box of boxes) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (const bin of box.bins) {
      r += h.r[bin]!;
      g += h.g[bin]!;
      b += h.b[bin]!;
    }
    const n = Math.max(1, box.count);
    out.push(Math.min(255, Math.max(0, Math.round(r / n))), Math.min(255, Math.max(0, Math.round(g / n))), Math.min(255, Math.max(0, Math.round(b / n))));
  }
  return out;
}

export function quantizeFrames(
  frames: readonly { data: Uint8Array | Uint8ClampedArray }[],
  width: number,
  height: number,
  maxColors = 256,
): Quantized {
  const colors = Math.max(2, Math.min(256, Math.floor(maxColors)));
  const h = histogram(frames, width, height);
  const bins: number[] = [];
  for (let i = 0; i < BINS; i++) if (h.count[i]! > 0) bins.push(i);
  if (bins.length === 0) {
    return { palette: [0, 0, 0, 255, 255, 255], indices: frames.map(() => new Uint8Array(width * height)) };
  }
  const boxes: Box[] = [makeBox(bins, h)];
  while (boxes.length < colors) {
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]!;
      if (box.bins.length < 2 || box.range === 0) continue;
      const score = box.range * Math.sqrt(box.count);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) break;
    const parts = splitBox(boxes[best]!, h);
    if (!parts) break;
    boxes.splice(best, 1, parts[0], parts[1]);
  }
  const palette = paletteOf(boxes, h);
  const n = palette.length / 3;
  const pal = Uint8Array.from(palette);
  const cache = new Int16Array(BINS).fill(-1);
  const lookup = (bin: number): number => {
    const hit = cache[bin]!;
    if (hit >= 0) return hit;
    const cr = ((bin >> 10) & MASK) * 8 + 4;
    const cg = ((bin >> 5) & MASK) * 8 + 4;
    const cb = (bin & MASK) * 8 + 4;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const dr = cr - pal[i * 3]!;
      const dg = cg - pal[i * 3 + 1]!;
      const db = cb - pal[i * 3 + 2]!;
      const d = dr * dr * 2 + dg * dg * 4 + db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
        if (d === 0) break;
      }
    }
    cache[bin] = best;
    return best;
  };
  const indices = frames.map((frame) => {
    const out = new Uint8Array(width * height);
    const d = frame.data;
    for (let i = 0, p = 0; i < out.length; i++, p += 4) {
      out[i] = lookup(((d[p]! >> 3) << 10) | ((d[p + 1]! >> 3) << 5) | (d[p + 2]! >> 3));
    }
    return out;
  });
  return { palette, indices };
}

export function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const out: number[] = [];
  let acc = 0;
  let shift = 0;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let dict = new Map<number, number>();
  const emit = (code: number): void => {
    acc |= code << shift;
    shift += codeSize;
    while (shift >= 8) {
      out.push(acc & 0xff);
      acc >>= 8;
      shift -= 8;
    }
  };
  const flush = (): void => {
    if (shift > 0) {
      out.push(acc & 0xff);
      acc = 0;
      shift = 0;
    }
  };
  emit(clear);
  if (indices.length === 0) {
    emit(eoi);
    flush();
    return Uint8Array.from(out);
  }
  let prefix = indices[0]!;
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]!;
    const key = (prefix << 8) | k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      dict = new Map();
      next = eoi + 1;
      codeSize = minCodeSize + 1;
    } else {
      if (next >= 1 << codeSize && codeSize < 12) codeSize++;
      dict.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  flush();
  return Uint8Array.from(out);
}

export function encodeGif(width: number, height: number, frames: readonly GifFrame[], options: { colors?: number } = {}): Uint8Array {
  if (frames.length === 0) throw new Error('nessun fotogramma');
  const w = Math.max(1, Math.min(0xffff, Math.round(width)));
  const h = Math.max(1, Math.min(0xffff, Math.round(height)));
  const { palette, indices } = quantizeFrames(frames, w, h, options.colors ?? 256);
  const paletteCount = Math.max(1, Math.floor(palette.length / 3));
  const tableBits = Math.max(1, Math.ceil(Math.log2(paletteCount)));
  const minCodeSize = Math.max(2, tableBits);
  const out: number[] = [];
  const put = (b: number): void => {
    out.push(b & 0xff);
  };
  const put16 = (v: number): void => {
    out.push(v & 0xff, (v >> 8) & 0xff);
  };
  const text = (s: string): void => {
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  };
  text('GIF89a');
  put16(w);
  put16(h);
  put(0x80 | 0x70 | (tableBits - 1));
  put(0);
  put(0);
  const table = new Uint8Array((1 << tableBits) * 3);
  table.set(Uint8Array.from(palette).subarray(0, table.length));
  for (let i = 0; i < table.length; i++) put(table[i]!);
  if (frames.length > 1) {
    put(0x21);
    put(0xff);
    put(0x0b);
    text('NETSCAPE2.0');
    put(0x03);
    put(0x01);
    put16(0);
    put(0);
  }
  for (let f = 0; f < frames.length; f++) {
    const delay = Math.max(1, Math.min(0xffff, Math.round(frames[f]!.delayCs)));
    put(0x21);
    put(0xf9);
    put(0x04);
    put(0x04);
    put16(delay);
    put(0);
    put(0);
    put(0x2c);
    put16(0);
    put16(0);
    put16(w);
    put16(h);
    put(0);
    put(minCodeSize);
    const data = lzwEncode(indices[f]!, minCodeSize);
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      put(n);
      for (let j = 0; j < n; j++) put(data[i + j]!);
    }
    put(0);
  }
  put(0x3b);
  return Uint8Array.from(out);
}
