/// <reference lib="webworker" />
/**
 * Worker dei plugin. Va servito dal PROPRIO percorso (`plugin-worker.js`) con una CSP dedicata
 * (vedi csp.ts, PLUGIN_WORKER_CSP): `connect-src 'none'` — anche per un bug, da qui non esce nessuna
 * richiesta di rete — e `'wasm-unsafe-eval'` solo per poter compilare WebAssembly (non JavaScript).
 */

import { createWorkerCore } from '../worker-core';

declare const self: DedicatedWorkerGlobalScope;

const core = createWorkerCore((message) => self.postMessage(message));
self.onmessage = (event: MessageEvent): void => core.handle(event.data);
