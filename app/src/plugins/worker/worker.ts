/// <reference lib="webworker" />

import { createWorkerCore } from '../worker-core';

declare const self: DedicatedWorkerGlobalScope;

const core = createWorkerCore((message) => self.postMessage(message));
self.onmessage = (event: MessageEvent): void => core.handle(event.data);
