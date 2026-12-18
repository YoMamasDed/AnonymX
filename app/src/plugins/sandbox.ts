/**
 * Il "recinto" di un plugin di testo: compila un modulo WebAssembly e lo esegue come una funzione
 * pura da testo a testo. Gira nel Worker (vedi worker/worker.ts) ma non dipende da esso, così si
 * prova identico in Node.
 *
 * Perché è sicuro:
 *  - il modulo non ha importazioni (verificato due volte: `inspectWasm` e `Module.imports`) e si
 *    istanzia con un oggetto di importazione VUOTO: dentro non esiste nessuna funzione di rete,
 *    DOM o storage da chiamare, nemmeno per errore;
 *  - ogni esecuzione usa un'istanza NUOVA: niente stato tra un messaggio e l'altro, quindi un
 *    plugin non può accumulare ciò che vede per riversarlo altrove più tardi;
 *  - memoria con massimo dichiarato e verificato; tempo limitato da chi lo esegue (il Worker si ferma);
 *  - l'uscita è solo testo UTF-8 rigoroso, di lunghezza limitata; chi la riceve la ripulisce ancora.
 *
 * Interfaccia (ABI v1) che il modulo deve esportare:
 *   memory                       la memoria del modulo
 *   input_ptr()  -> i32          dove scrivere il testo in ingresso
 *   input_cap()  -> i32          quanti byte può ricevere (≤ 8192)
 *   output_ptr() -> i32          dove leggere il testo in uscita
 *   output_cap() -> i32          quanti byte può produrre (≤ 32768)
 *   handle(hook, len) -> i32     hook: 0 = in uscita, 1 = in entrata; len = byte in ingresso.
 *                                Ritorna i byte scritti in uscita, oppure -1 = «lascia il testo com'è».
 */

import { PLUGIN_LIMITS, PluginError, type PluginHook } from './types';
import { inspectWasm } from './wasm-check';

export const HOOK_CODE: Record<PluginHook, number> = { outgoing: 0, incoming: 1 };

interface PluginExports {
  memory: WebAssembly.Memory;
  input_ptr(): number;
  input_cap(): number;
  output_ptr(): number;
  output_cap(): number;
  handle(hook: number, len: number): number;
}

export interface CompiledPlugin {
  module: WebAssembly.Module;
  /** Byte che il plugin dichiara di poter ricevere / produrre. */
  inputCap: number;
  outputCap: number;
}

const REQUIRED: ReadonlyArray<readonly [string, string]> = [
  ['memory', 'memory'],
  ['input_ptr', 'function'],
  ['input_cap', 'function'],
  ['output_ptr', 'function'],
  ['output_cap', 'function'],
  ['handle', 'function'],
];

const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0x7fffffff;

/** Estrae e controlla le funzioni esportate da un'istanza (puntatori e capacità dentro i limiti). */
function readLayout(instance: WebAssembly.Instance): {
  ex: PluginExports;
  inPtr: number;
  inCap: number;
  outPtr: number;
  outCap: number;
} {
  const ex = instance.exports as unknown as PluginExports;
  let inPtr: number;
  let inCap: number;
  let outPtr: number;
  let outCap: number;
  try {
    inPtr = ex.input_ptr();
    inCap = ex.input_cap();
    outPtr = ex.output_ptr();
    outCap = ex.output_cap();
  } catch {
    throw new PluginError('trap', 'Il plugin ha dato errore durante l\'avvio.');
  }
  const size = ex.memory.buffer.byteLength;
  const ok =
    [inPtr, inCap, outPtr, outCap].every(isCount) &&
    inCap > 0 &&
    inCap <= PLUGIN_LIMITS.inputBytes &&
    outCap > 0 &&
    outCap <= PLUGIN_LIMITS.outputBytes &&
    inPtr + inCap <= size &&
    outPtr + outCap <= size;
  if (!ok) throw new PluginError('invalid', 'Il plugin dichiara aree di memoria non valide.');
  return { ex, inPtr, inCap, outPtr, outCap };
}

/** Verifica e compila un modulo. Lancia `PluginError('invalid')` con una frase chiara se non va bene. */
export function compilePlugin(bytes: Uint8Array): CompiledPlugin {
  inspectWasm(bytes);
  // WebAssembly.validate/Module vogliono un buffer proprio: una copia evita viste su memoria altrui.
  const copy = new Uint8Array(bytes);
  if (!WebAssembly.validate(copy)) throw new PluginError('invalid', 'Il modulo WebAssembly non è valido.');
  let module: WebAssembly.Module;
  try {
    module = new WebAssembly.Module(copy);
  } catch {
    throw new PluginError('invalid', 'Il modulo WebAssembly non si riesce a caricare.');
  }
  if (WebAssembly.Module.imports(module).length > 0) {
    throw new PluginError('invalid', 'Il modulo chiede funzioni al browser: non è ammesso.');
  }
  const exported = new Map(WebAssembly.Module.exports(module).map((e) => [e.name, e.kind as string]));
  for (const [name, kind] of REQUIRED) {
    if (exported.get(name) !== kind) {
      throw new PluginError('invalid', `Al modulo manca «${name}» (${kind === 'memory' ? 'la memoria' : 'una funzione'} richiesta dall'interfaccia dei plugin).`);
    }
  }
  // Prova di istanziazione: qui si scoprono memorie sbagliate, puntatori fuori misura, errori all'avvio.
  const { inCap, outCap } = readLayout(new WebAssembly.Instance(module, {}));
  return { module, inputCap: inCap, outputCap: outCap };
}

/**
 * Esegue il plugin su un testo con un'istanza nuova. Ritorna il testo trasformato oppure `null`
 * se il plugin ha scelto di lasciarlo com'è.
 */
export function runPlugin(plugin: CompiledPlugin, hook: PluginHook, text: string): string | null {
  const input = encoder.encode(text);
  // Istanza nuova a ogni chiamata, con importazioni VUOTE.
  const { ex, inPtr, inCap, outPtr, outCap } = readLayout(new WebAssembly.Instance(plugin.module, {}));
  if (input.length > inCap) {
    throw new PluginError('too-long', 'Il testo è più lungo di quanto il plugin sappia gestire.');
  }
  new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);
  let n: number;
  try {
    n = ex.handle(HOOK_CODE[hook], input.length);
  } catch {
    // Trappola del modulo (divisione per zero, indice fuori misura, stack esaurito…): niente dettagli tecnici.
    throw new PluginError('trap', 'Il plugin ha dato errore.');
  }
  if (n === -1) return null;
  if (!isCount(n) || n > outCap) throw new PluginError('bad-output', 'Il plugin ha restituito un risultato non valido.');
  // `memory.buffer` si rilegge dopo la chiamata: se la memoria è cresciuta il vecchio buffer non vale più.
  try {
    return decoder.decode(new Uint8Array(ex.memory.buffer, outPtr, n));
  } catch {
    throw new PluginError('bad-output', 'Il plugin ha restituito un testo non valido.');
  }
}
