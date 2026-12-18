/**
 * Il cuore del Worker dei plugin, senza dipendere dall'ambiente: riceve messaggi, usa il recinto
 * (sandbox.ts) e risponde. `worker/worker.ts` lo collega al browser; i test lo collegano a Node.
 *
 * Questo file NON deve mai nominare rete, DOM o storage: c'è un test che lo verifica sul sorgente.
 */

import { compilePlugin, runPlugin, type CompiledPlugin } from './sandbox';
import { PLUGIN_HOOKS, PluginError, type PluginErrorCode, type PluginHook } from './types';

export type ToWorker =
  | { t: 'load'; rid: number; id: string; wasm: ArrayBuffer }
  | { t: 'run'; rid: number; id: string; hook: PluginHook; text: string }
  | { t: 'unload'; id: string };

export type FromWorker =
  | { t: 'loaded'; rid: number; inputCap: number; outputCap: number }
  | { t: 'result'; rid: number; text: string | null }
  | { t: 'error'; rid: number; code: PluginErrorCode; message: string };

/** Quanti moduli può tenere compilati (l'app ne ammette al massimo 8). */
const MAX_LOADED = 16;

const isRid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 64;

export interface WorkerCore {
  handle(data: unknown): void;
}

export function createWorkerCore(post: (message: FromWorker) => void): WorkerCore {
  const plugins = new Map<string, CompiledPlugin>();

  const fail = (rid: number, e: unknown): void => {
    const known = e instanceof PluginError;
    post({
      t: 'error',
      rid,
      code: known ? e.code : 'crashed',
      // Mai dettagli interni di un errore imprevisto: potrebbero contenere pezzi del testo.
      message: known ? e.message : 'Errore interno del plugin.',
    });
  };

  return {
    handle(data: unknown): void {
      if (typeof data !== 'object' || data === null) return;
      const m = data as Record<string, unknown>;
      if (m.t === 'unload') {
        if (isId(m.id)) plugins.delete(m.id);
        return;
      }
      if (!isRid(m.rid)) return;
      const rid = m.rid;
      try {
        if (m.t === 'load') {
          if (!isId(m.id) || !(m.wasm instanceof ArrayBuffer)) throw new PluginError('invalid', 'Richiesta non valida.');
          if (!plugins.has(m.id) && plugins.size >= MAX_LOADED) throw new PluginError('invalid', 'Troppi plugin caricati.');
          const compiled = compilePlugin(new Uint8Array(m.wasm));
          plugins.set(m.id, compiled);
          post({ t: 'loaded', rid, inputCap: compiled.inputCap, outputCap: compiled.outputCap });
        } else if (m.t === 'run') {
          if (!isId(m.id) || typeof m.text !== 'string' || !PLUGIN_HOOKS.includes(m.hook as PluginHook)) {
            throw new PluginError('invalid', 'Richiesta non valida.');
          }
          const plugin = plugins.get(m.id);
          if (!plugin) throw new PluginError('unavailable', 'Il plugin non è caricato.');
          post({ t: 'result', rid, text: runPlugin(plugin, m.hook as PluginHook, m.text) });
        }
      } catch (e) {
        fail(rid, e);
      }
    },
  };
}
