/**
 * Verifica la PWA nel browser vero: installabilità (criteri di Chromium), service worker,
 * apertura senza rete e autodistruzione eseguita dal service worker.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { CHROMIUM, launch, newClient, startStack } from './stack.mjs';
import { createAccount, go, sleep } from './lib.mjs';

const stack = await startStack();
const browser = await launch();
let failed = 0;
const ok = (name) => console.log(`  ok   ${name}`);
const check = async (name, fn) => {
  try {
    await fn();
    ok(name);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${String(e.message ?? e).split('\n').join('\n       ')}`);
  }
};

try {
  const c = await newClient(browser, stack.url, { name: 'pwa' });
  const { page, context } = c;
  await page.waitForSelector('.splash');

  await check('il service worker si registra e prende il controllo', async () => {
    const state = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      // La prima volta la pagina non è ancora controllata: dopo clients.claim() lo diventa.
      for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
      return { scope: reg.scope, active: reg.active?.state, controlled: !!navigator.serviceWorker.controller, script: reg.active?.scriptURL };
    });
    assert.equal(state.active, 'activated');
    assert.equal(state.controlled, true);
    assert.match(state.script, /\/sw\.js$/);
  });

  await check('Chromium non trova errori di installabilità (profilo persistente, come un browser vero)', async () => {
    // Un contesto di prova di Playwright è "in incognito" e Chromium rifiuta l'installazione per quel solo motivo:
    // qui si usa un profilo persistente, così l'elenco degli errori deve essere vuoto.
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-pwa-'));
    const persistent = await chromium.launchPersistentContext(profile, { executablePath: CHROMIUM, headless: true, args: ['--no-sandbox'] });
    try {
      const pp = persistent.pages()[0] ?? (await persistent.newPage());
      await pp.goto(stack.url);
      await pp.evaluate(async () => (await navigator.serviceWorker.ready).active?.state);
      const cdp = await persistent.newCDPSession(pp);
      const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
      assert.deepEqual(installabilityErrors, []);
      const manifest = await cdp.send('Page.getAppManifest');
      assert.deepEqual(manifest.errors, []);
      const m = JSON.parse(manifest.data);
      assert.equal(m.name, 'AnonymX');
      assert.equal(m.display, 'standalone');
      assert.equal(m.background_color, '#000000');
      assert.equal(m.theme_color, '#000000');
      const sizes = m.icons.map((i) => `${i.sizes}/${i.purpose}`);
      assert.ok(sizes.includes('192x192/any'), sizes.join());
      assert.ok(sizes.includes('512x512/any'), sizes.join());
      assert.ok(sizes.includes('512x512/maskable'), sizes.join());
    } finally {
      await persistent.close();
      fs.rmSync(profile, { recursive: true, force: true });
    }
  });

  await check('tutte le icone dichiarate esistono e sono immagini', async () => {
    const res = await page.evaluate(async () => {
      const m = await (await fetch('./manifest.webmanifest')).json();
      const out = [];
      for (const i of m.icons) {
        const r = await fetch(new URL(i.src, location.href));
        out.push([i.src, r.status, r.headers.get('content-type')]);
      }
      return out;
    });
    for (const [src, status, type] of res) {
      assert.equal(status, 200, src);
      assert.match(type, /^image\//, src);
    }
  });

  await check('una sola cache del guscio, con tutti i file', async () => {
    const info = await page.evaluate(async () => {
      const keys = (await caches.keys()).filter((k) => k.startsWith('ax-shell-'));
      const cache = await caches.open(keys[0]);
      const urls = (await cache.keys()).map((r) => new URL(r.url).pathname.replace(/^\//, ''));
      return { keys, urls };
    });
    assert.equal(info.keys.length, 1);
    for (const f of ['index.html', 'manifest.webmanifest']) assert.ok(info.urls.includes(f), `manca ${f}: ${info.urls}`);
    assert.ok(info.urls.some((u) => /^assets\/index-.*\.js$/.test(u)));
    assert.ok(info.urls.some((u) => /^assets\/style-.*\.css$/.test(u)));
    assert.ok(!info.urls.includes('sw.js'), 'il service worker non va in cache');
  });

  await check('senza rete l\'app si apre lo stesso (dal service worker)', async () => {
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('.splash', { timeout: 10_000 });
    assert.equal(await page.title(), 'AnonymX');
    await context.setOffline(false);
  });

  await check('i dati degli utenti non finiscono nella cache del service worker', async () => {
    await page.locator('.switch').click();
    await page.getByRole('button', { name: 'Continua' }).click();
    const bad = await page.evaluate(async () => {
      const urls = [];
      for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) urls.push(r.url);
      return urls.filter((u) => /\/ws|api|token|account/i.test(new URL(u).pathname));
    });
    assert.deepEqual(bad, []);
  });

  await check('il service worker non intercetta richieste verso altri origini', async () => {
    const r = await page.evaluate(async () => {
      try {
        await fetch('http://127.0.0.1:1/x', { mode: 'no-cors' });
        return 'ok';
      } catch (e) {
        return String(e.name);
      }
    });
    // Bloccata dalla CSP (connect-src), non dal service worker: comunque non esce.
    assert.equal(r, 'TypeError');
  });

  await check('autodistruzione: il service worker cancella un archivio scaduto senza che l\'app sia aperta sull\'account', async () => {
    const c2 = await newClient(browser, stack.url, { name: 'expiry' });
    const p = c2.page;
    await createAccount(p, { username: 'scaduto', displayName: 'Scaduto' });
    await p.getByRole('button', { name: 'Impostazioni', exact: true }).click();
    await go(p, '#/settings/security');
    await p.getByRole('radio', { name: '15 giorni' }).click();
    await sleep(500);
    // Esce (blocca l'archivio), poi si "invecchia" la policy come se l'ultimo accesso fosse 20 giorni fa.
    await go(p, '#/settings');
    await p.getByRole('button', { name: 'Blocca ed esci' }).click();
    await p.waitForSelector('text=Accedi');
    const before = await p.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.startsWith('ax1-')));
    assert.equal(before.length, 1);
    await p.evaluate(
      (name) =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open(name);
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('meta', 'readwrite');
            tx.objectStore('meta').put({ destructDays: 15, lastActiveAt: Date.now() - 20 * 86_400_000 }, 'policy');
            tx.oncomplete = () => {
              db.close();
              resolve(undefined);
            };
            tx.onerror = () => reject(tx.error);
          };
          open.onerror = () => reject(open.error);
        }),
      before[0],
    );
    // Il service worker riceve l'ordine di controllare (lo stesso codice gira in periodicsync/activate).
    await p.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      reg.active.postMessage({ type: 'PURGE_EXPIRED' });
    });
    let after = before;
    for (let i = 0; i < 40 && after.length > 0; i++) {
      await sleep(100);
      after = await p.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.startsWith('ax1-')));
    }
    assert.deepEqual(after, [], 'l\'archivio scaduto doveva essere cancellato');
  });

  await check('console pulita (nessun errore di CSP, nessun 404)', async () => {
    // Escludo il rumore che producono le prove stesse: le richieste annullate dal ricaricamento e la fetch ostile verso un altro origine.
    const real = c.problems.filter((p) => !/ERR_ABORTED/.test(p) && !/127\.0\.0\.1:1\/x/.test(p));
    assert.deepEqual(real, []);
    // Il blocco della CSP, invece, deve esserci stato davvero (è la prova che la difesa funziona).
    assert.ok(c.problems.some((p) => /Content Security Policy/.test(p) && /127\.0\.0\.1:1\/x/.test(p)));
  });
} finally {
  await browser.close();
  await stack.stop();
}
console.log(failed === 0 ? '\nPWA: tutto ok' : `\nPWA: ${failed} controlli falliti`);
process.exit(failed === 0 ? 0 : 1);
