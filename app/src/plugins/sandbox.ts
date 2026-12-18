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

export function compilePlugin(bytes: Uint8Array): CompiledPlugin {
  inspectWasm(bytes);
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
  const { inCap, outCap } = readLayout(new WebAssembly.Instance(module, {}));
  return { module, inputCap: inCap, outputCap: outCap };
}

export function runPlugin(plugin: CompiledPlugin, hook: PluginHook, text: string): string | null {
  const input = encoder.encode(text);
  const { ex, inPtr, inCap, outPtr, outCap } = readLayout(new WebAssembly.Instance(plugin.module, {}));
  if (input.length > inCap) {
    throw new PluginError('too-long', 'Il testo è più lungo di quanto il plugin sappia gestire.');
  }
  new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);
  let n: number;
  try {
    n = ex.handle(HOOK_CODE[hook], input.length);
  } catch {
    throw new PluginError('trap', 'Il plugin ha dato errore.');
  }
  if (n === -1) return null;
  if (!isCount(n) || n > outCap) throw new PluginError('bad-output', 'Il plugin ha restituito un risultato non valido.');
  try {
    return decoder.decode(new Uint8Array(ex.memory.buffer, outPtr, n));
  } catch {
    throw new PluginError('bad-output', 'Il plugin ha restituito un testo non valido.');
  }
}
