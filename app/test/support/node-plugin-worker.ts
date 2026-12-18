/** Punto d'ingresso del Worker dei plugin per Node (worker_threads): stesso cuore del Worker del browser. */
import { parentPort } from 'node:worker_threads';

import { createWorkerCore } from '../../src/plugins/worker-core';

const port = parentPort;
if (!port) throw new Error('va eseguito come worker');
const core = createWorkerCore((message) => port.postMessage(message));
port.on('message', (data) => core.handle(data));
