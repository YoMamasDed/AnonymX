/** Un Worker dei plugin vero (worker_threads) per i test: serve a provare davvero «fermare un ciclo infinito». */

import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { WorkerFactory, WorkerLike } from '../../src/plugins/runner';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface NodeWorkers {
  factory: WorkerFactory;
  /** Quanti Worker sono stati creati finora (per verificare i riavvii). */
  readonly created: () => number;
  /** Quanti sono ancora in vita. */
  readonly alive: () => number;
}

export async function nodeWorkers(): Promise<NodeWorkers> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-plugin-worker-'));
  const file = path.join(dir, 'worker.mjs');
  await build({
    entryPoints: [path.join(here, 'node-plugin-worker.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: file,
    logLevel: 'silent',
  });
  let created = 0;
  let alive = 0;
  const factory: WorkerFactory = () => {
    const worker = new Worker(file);
    created++;
    alive++;
    worker.on('exit', () => {
      alive--;
    });
    const like: WorkerLike = {
      postMessage: (message, transfer) => worker.postMessage(message, transfer as unknown as Array<ArrayBuffer>),
      terminate: () => {
        void worker.terminate();
      },
      onmessage: null,
      onerror: null,
    };
    worker.on('message', (data) => like.onmessage?.({ data }));
    worker.on('error', (error) => like.onerror?.(error));
    return like;
  };
  return { factory, created: () => created, alive: () => alive };
}
