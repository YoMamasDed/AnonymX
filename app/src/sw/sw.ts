/// <reference lib="webworker" />

import { destroyExpiredVaults } from '../core/expiry';

declare const self: ServiceWorkerGlobalScope;
declare const __PRECACHE__: ReadonlyArray<readonly [string, string]>;
declare const __CACHE_NAME__: string;

const CACHE_PREFIX = 'ax-shell-';
const TS_CACHE_PREFIX = 'ax-ts-';
const TS_CACHE = `${TS_CACHE_PREFIX}${__CACHE_NAME__}`;
const scope = self.registration.scope;
const urlOf = (path: string): string => new URL(path, scope).href;
const INDEX_URL = urlOf('index.html');
const SHELL_URLS: string[] = __PRECACHE__.map(([path]) => urlOf(path));
const TS_URLS = new Set([
  urlOf('ts/typescript.js'),
  urlOf('ts/ts-libs.js'),
  urlOf('py/skulpt.min.js'),
  urlOf('py/skulpt-stdlib.js'),
  urlOf('lua/fengari-web.js'),
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(__CACHE_NAME__);
      await Promise.all(
        SHELL_URLS.map(async (url) => {
          const response = await fetch(new Request(url, { cache: 'reload' }));
          if (!response.ok) throw new Error(`precache fallita: ${url} (${response.status})`);
          await cache.put(url, response);
        }),
      );
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(CACHE_PREFIX) && key !== __CACHE_NAME__) await caches.delete(key);
        if (key.startsWith(TS_CACHE_PREFIX) && key !== TS_CACHE) await caches.delete(key);
      }
      await destroyExpiredVaults().catch(() => 0);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown } | null;
  if (data && data.type === 'SKIP_WAITING') void self.skipWaiting();
  if (data && data.type === 'PURGE_EXPIRED') event.waitUntil(destroyExpiredVaults().catch(() => 0));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(__CACHE_NAME__);
        return (await cache.match(INDEX_URL)) ?? fetch(request);
      })(),
    );
    return;
  }

  if (SHELL_URLS.includes(url.origin + url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(__CACHE_NAME__);
        return (await cache.match(url.origin + url.pathname)) ?? fetch(request);
      })(),
    );
    return;
  }

  if (TS_URLS.has(url.origin + url.pathname)) {
    const key = url.origin + url.pathname;
    event.respondWith(
      (async () => {
        const cache = await caches.open(TS_CACHE);
        const hit = await cache.match(key);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) await cache.put(key, response.clone());
        return response;
      })(),
    );
  }
});

interface PeriodicSyncEvent extends ExtendableEvent {
  readonly tag: string;
}

self.addEventListener('periodicsync' as keyof ServiceWorkerGlobalScopeEventMap, (event) => {
  const e = event as unknown as PeriodicSyncEvent;
  if (e.tag === 'ax-expiry') e.waitUntil(destroyExpiredVaults().catch(() => 0));
});
