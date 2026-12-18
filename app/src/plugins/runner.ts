/**
 * Chi parla con il Worker dei plugin dal lato dell'app.
 *
 * Compiti: spedire i moduli e le richieste, FERMARE il Worker se un plugin supera il tempo concesso
 * (un modulo in un ciclo infinito non si può interrompere dall'interno), e ricrearlo al bisogno
 * ricaricando i moduli. Le richieste vanno una alla volta: un solo Worker, una sola esecuzione.
 */

import type { Bytes } from '../core/bytes';
import type { FromWorker } from './worker-core';
import { PLUGIN_LIMITS, PluginError, type PluginHook } from './types';

/** Ciò che serve di un Worker: lo stesso in un browser e (nei test) in Node. */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}
export type WorkerFactory = () => WorkerLike;

export interface PluginRunner {
  /** Verifica e carica un modulo (lo compila nel Worker). Rifiuta con `PluginError` se non va bene. */
  load(id: string, wasm: Uint8Array): Promise<{ inputCap: number; outputCap: number }>;
  /** Esegue un plugin già caricato. `null` = il plugin lascia il testo com'è. */
  run(id: string, hook: PluginHook, text: string): Promise<string | null>;
  unload(id: string): void;
  dispose(): void;
}

export interface RunnerBudgets {
  runMs: number;
  loadMs: number;
}

interface Pending {
  resolve: (message: FromWorker) => void;
  reject: (error: PluginError) => void;
  timer: ReturnType<typeof setTimeout>;
}

const UNAVAILABLE = 'I plugin non sono disponibili qui: il browser o il server non permettono di eseguirli.';

export class WorkerRunner implements PluginRunner {
  private worker: WorkerLike | null = null;
  private rid = 0;
  private readonly pending = new Map<number, Pending>();
  /** Copia dei moduli, per ricaricarli quando il Worker viene ricreato. */
  private readonly known = new Map<string, Bytes>();
  private readonly loadedInWorker = new Set<string>();
  private chain: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly factory: WorkerFactory,
    private readonly budgets: RunnerBudgets = { runMs: PLUGIN_LIMITS.runBudgetMs, loadMs: PLUGIN_LIMITS.loadBudgetMs },
  ) {}

  load(id: string, wasm: Uint8Array): Promise<{ inputCap: number; outputCap: number }> {
    const copy = new Uint8Array(wasm);
    return this.enqueue(async () => {
      this.known.set(id, copy);
      this.loadedInWorker.delete(id);
      try {
        return await this.sendLoad(id);
      } catch (e) {
        this.known.delete(id);
        throw e;
      }
    });
  }

  run(id: string, hook: PluginHook, text: string): Promise<string | null> {
    return this.enqueue(async () => {
      if (!this.loadedInWorker.has(id) || !this.worker) await this.sendLoad(id);
      const reply = await this.call({ t: 'run', id, hook, text }, this.budgets.runMs);
      if (reply.t === 'result') return reply.text;
      throw fromReply(reply);
    });
  }

  unload(id: string): void {
    this.known.delete(id);
    this.loadedInWorker.delete(id);
    this.worker?.postMessage({ t: 'unload', id });
  }

  dispose(): void {
    this.disposed = true;
    this.known.clear();
    this.kill(new PluginError('unavailable', UNAVAILABLE));
  }

  // ───────────── interno ─────────────

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new PluginError('unavailable', UNAVAILABLE));
    const result = this.chain.then(job);
    this.chain = result.catch(() => undefined);
    return result;
  }

  private async sendLoad(id: string): Promise<{ inputCap: number; outputCap: number }> {
    const bytes = this.known.get(id);
    if (!bytes) throw new PluginError('unavailable', 'Il plugin non è installato.');
    // Una copia da trasferire: l'originale resta qui per un eventuale riavvio del Worker.
    const transfer = new Uint8Array(bytes).buffer;
    const reply = await this.call({ t: 'load', id, wasm: transfer }, this.budgets.loadMs, [transfer]);
    if (reply.t === 'loaded') {
      this.loadedInWorker.add(id);
      return { inputCap: reply.inputCap, outputCap: reply.outputCap };
    }
    throw fromReply(reply);
  }

  private spawn(): WorkerLike {
    if (this.worker) return this.worker;
    let worker: WorkerLike;
    try {
      worker = this.factory();
    } catch {
      throw new PluginError('unavailable', UNAVAILABLE);
    }
    worker.onmessage = (event) => this.onMessage(event.data);
    worker.onerror = () => this.kill(new PluginError('crashed', 'Il Worker dei plugin si è interrotto.'));
    this.worker = worker;
    this.loadedInWorker.clear();
    return worker;
  }

  /** Ferma il Worker e fa fallire tutto ciò che era in corso. */
  private kill(reason: PluginError): void {
    const worker = this.worker;
    this.worker = null;
    this.loadedInWorker.clear();
    try {
      worker?.terminate();
    } catch {
      // già fermo
    }
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) {
      clearTimeout(p.timer);
      p.reject(reason);
    }
  }

  private call(message: Record<string, unknown>, budgetMs: number, transfer?: Transferable[]): Promise<FromWorker> {
    const worker = this.spawn();
    const rid = ++this.rid;
    return new Promise<FromWorker>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.kill(new PluginError('timeout', 'Il plugin non ha risposto in tempo ed è stato fermato.'));
      }, budgetMs);
      this.pending.set(rid, { resolve, reject, timer });
      try {
        worker.postMessage({ ...message, rid }, transfer);
      } catch {
        this.pending.delete(rid);
        clearTimeout(timer);
        reject(new PluginError('crashed', 'Il Worker dei plugin non risponde.'));
      }
    });
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'object' || data === null) return;
    const m = data as FromWorker;
    if (typeof m.rid !== 'number') return;
    const p = this.pending.get(m.rid);
    if (!p) return;
    this.pending.delete(m.rid);
    clearTimeout(p.timer);
    p.resolve(m);
  }
}

function fromReply(reply: FromWorker): PluginError {
  if (reply.t === 'error') return new PluginError(reply.code, reply.message);
  return new PluginError('crashed', 'Risposta inattesa dal Worker dei plugin.');
}

/** La fabbrica del Worker vero. `null` se il browser non ha Worker o WebAssembly. */
export function browserWorkerFactory(): WorkerFactory | null {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return null;
  return () => new Worker(new URL('plugin-worker.js', document.baseURI), { name: 'anonymx-plugins' }) as unknown as WorkerLike;
}
