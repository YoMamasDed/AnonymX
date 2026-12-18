/** Assembla WebAssembly testuale (WAT) nei test, e costruisce moduli-plugin di prova. */

import { createRequire } from 'node:module';

interface WabtModule {
  validate(): void;
  toBinary(options: { log: boolean; write_debug_names: boolean }): { buffer: Uint8Array };
}
interface Wabt {
  parseWat(name: string, text: string, features?: Record<string, boolean>): WabtModule;
}

let wabt: Promise<Wabt> | null = null;

export async function wat(text: string, features: Record<string, boolean> = {}): Promise<Uint8Array> {
  wabt ??= (async () => {
    const require = createRequire(import.meta.url);
    const factory = require('wabt') as () => Promise<Wabt>;
    return factory();
  })();
  const module = (await wabt).parseWat('test.wat', text, features);
  module.validate();
  return new Uint8Array(module.toBinary({ log: false, write_debug_names: false }).buffer);
}

export interface PluginWatOptions {
  inputCap?: number;
  outputCap?: number;
  memory?: string;
  extra?: string;
}

/** Un modulo con l'interfaccia dei plugin e un `handle` a scelta. */
export function pluginWat(body: string, o: PluginWatOptions = {}): string {
  return `(module
    ${o.memory ?? '(memory (export "memory") 1 1)'}
    (func (export "input_ptr") (result i32) (i32.const 1024))
    (func (export "input_cap") (result i32) (i32.const ${o.inputCap ?? 8192}))
    (func (export "output_ptr") (result i32) (i32.const 16384))
    (func (export "output_cap") (result i32) (i32.const ${o.outputCap ?? 32768}))
    ${o.extra ?? ''}
    (func (export "handle") (param $hook i32) (param $len i32) (result i32) ${body}))`;
}

export const pluginWasm = (body: string, o: PluginWatOptions = {}): Promise<Uint8Array> => wat(pluginWat(body, o));

/** Corpi di `handle` ricorrenti. */
export const BODY = {
  /** Ciclo infinito: solo fermare il Worker lo interrompe. */
  forever: '(loop $l (br $l)) (i32.const 0)',
  trap: 'unreachable',
  /** Lascia il testo com'è. */
  unchanged: '(i32.const -1)',
  /** Restituisce il testo in ingresso identico (copia byte per byte). */
  echo: `(local $i i32)
    (block $d (loop $c
      (br_if $d (i32.ge_u (local.get $i) (local.get $len)))
      (i32.store8 (i32.add (i32.const 16384) (local.get $i)) (i32.load8_u (i32.add (i32.const 1024) (local.get $i))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $c)))
    (local.get $len)`,
  empty: '(i32.const 0)',
  tooMany: '(i32.const 40000)',
  negative: '(i32.const -2)',
};

/** Piccoli moduli da dati scritti in memoria all'indirizzo di uscita. */
export function writesBytes(escaped: string, length: number): { body: string; extra: string } {
  return { body: `(i32.const ${length})`, extra: `(data (i32.const 16384) "${escaped}")` };
}

// ───────────── ritocchi binari per casi che il WAT non esprime ─────────────

export function leb128(n: number): number[] {
  const out: number[] = [];
  do {
    let byte = n & 0x7f;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return out;
}

/** Aggiunge in coda una sezione custom di `size` byte di contenuto. */
export function withCustomSection(module: Uint8Array, size: number): Uint8Array {
  const name = [0x01, 0x78]; // nome "x"
  const payload = [...name, ...new Array<number>(Math.max(0, size - name.length)).fill(0)];
  return Uint8Array.from([...module, 0x00, ...leb128(payload.length), ...payload]);
}

/** Cambia il byte dei flag della memoria (sezione 5) di un modulo. */
export function patchMemoryFlags(module: Uint8Array, flags: number): Uint8Array {
  const copy = new Uint8Array(module);
  let pos = 8;
  while (pos < copy.length) {
    const id = copy[pos]!;
    let size = 0;
    let shift = 0;
    let p = pos + 1;
    for (;;) {
      const b = copy[p++]!;
      size += (b & 0x7f) * 2 ** shift;
      shift += 7;
      if ((b & 0x80) === 0) break;
    }
    if (id === 5) {
      // contenuto: [conteggio][flags]...
      copy[p + 1] = flags;
      return copy;
    }
    pos = p + size;
  }
  throw new Error('sezione memoria non trovata');
}
