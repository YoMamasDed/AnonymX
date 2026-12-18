/// <reference lib="webworker" />
/**
 * Service worker di AnonymX. Fa tre cose, e solo queste:
 *
 *  1. Tiene in cache il "guscio" dell'app (HTML, JS, CSS, icone) così si apre anche senza rete.
 *  2. Non tocca mai nulla che non sia dello stesso origine e non è mai nel percorso dei messaggi
 *     (il WebSocket non passa dal service worker). Non salva dati dell'utente: la cache contiene
 *     solo file pubblici dell'applicazione.
 *  3. Esegue il controllo di autodistruzione per inattività quando il browser lo sveglia
 *     (Periodic Background Sync, dove disponibile) e a ogni attivazione.
 *
 * Gli aggiornamenti NON si applicano da soli: la nuova versione resta "in attesa" finché
 * l'utente non la accetta (o chiude tutte le schede). Così una sessione aperta non cambia
 * codice sotto i piedi.
 */

import { destroyExpiredVaults } from '../core/expiry';

declare const self: ServiceWorkerGlobalScope;
/** Elenco [percorso relativo, revisione] dei file da tenere in cache. Lo inserisce la build. */
declare const __PRECACHE__: ReadonlyArray<readonly [string, string]>;
/** Nome della cache di questa versione (dipende dal contenuto di tutti i file). */
declare const __CACHE_NAME__: string;

const CACHE_PREFIX = 'ax-shell-';
const scope = self.registration.scope;
const urlOf = (path: string): string => new URL(path, scope).href;
const INDEX_URL = urlOf('index.html');
const SHELL_URLS: string[] = __PRECACHE__.map(([path]) => urlOf(path));

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(__CACHE_NAME__);
      await Promise.all(
        SHELL_URLS.map(async (url) => {
          // `reload`: bypassa la cache HTTP del browser, altrimenti si potrebbe congelare un file vecchio.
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
  // Niente di ciò che esce dall'origine passa di qui.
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

  // File del guscio: dalla cache; tutto il resto, dalla rete senza memorizzarlo.
  if (SHELL_URLS.includes(url.origin + url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(__CACHE_NAME__);
        return (await cache.match(url.origin + url.pathname)) ?? fetch(request);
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
