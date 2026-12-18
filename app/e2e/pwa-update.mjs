/** Aggiornamento della PWA: la versione nuova resta in attesa, l'utente la vede e la applica. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, newClient, startStack } from './stack.mjs';
import { acceptDisclaimer, enterGuest, go, sleep } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, '..', 'dist');
const served = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-update-'));
fs.cpSync(dist, served, { recursive: true });

const stack = await startStack({ dist: served });
const browser = await launch();
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${String(e.stack ?? e).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

try {
  const c = await newClient(browser, stack.url, { name: 'update' });
  const { page } = c;
  await page.waitForSelector('.splash');
  const oldCache = await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
    return (await caches.keys()).find((k) => k.startsWith('ax-shell-'));
  });
  assert.ok(oldCache);

  // "Pubblico" una versione nuova: cambia il nome della cache dentro sw.js, quindi i byte del service worker sono diversi.
  const swPath = path.join(served, 'sw.js');
  const next = 'ax-shell-nuovaversione0001';
  fs.writeFileSync(swPath, fs.readFileSync(swPath, 'utf8').replaceAll(oldCache, next));

  await check('la versione nuova viene scaricata e resta in attesa (senza cambiare la pagina aperta)', async () => {
    await acceptDisclaimer(page);
    await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
    });
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting, null, { timeout: 15_000 });
    const keys = await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('ax-shell-')).sort());
    assert.deepEqual(keys, [oldCache, next].sort(), 'le due cache coesistono finché non si applica l\'aggiornamento');
    const controllerScript = await page.evaluate(() => navigator.serviceWorker.controller?.state);
    assert.equal(controllerScript, 'activated');
  });

  await check('l\'utente vede l\'avviso e lo applica da Informazioni', async () => {
    await enterGuest(page);
    await go(page, '#/settings/about');
    // Il segnale parte quando il browser avvisa; se l'aggiornamento è già in attesa all'apertura, compare comunque.
    await page.reload();
    await page.waitForSelector('.splash');
    await page.locator('.switch').count();
    await enterGuest(page);
    await go(page, '#/settings/about');
    await page.getByText("C'è una versione nuova.").waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Aggiorna ora' }).click();
    await page.getByText('perde subito contatti e messaggi', { exact: false }).waitFor();
    const navigated = page.waitForEvent('framenavigated', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Aggiorna e riavvia' }).click();
    await navigated;
    await page.waitForSelector('.splash', { timeout: 15_000 });
    const after = await page.evaluate(async () => {
      for (let i = 0; i < 50; i++) {
        const keys = (await caches.keys()).filter((k) => k.startsWith('ax-shell-'));
        if (keys.length === 1) return keys;
        await new Promise((r) => setTimeout(r, 100));
      }
      return (await caches.keys()).filter((k) => k.startsWith('ax-shell-'));
    });
    assert.deepEqual(after, [next], 'la cache vecchia è stata cancellata');
  });
} finally {
  await browser.close();
  await stack.stop();
  fs.rmSync(served, { recursive: true, force: true });
}
console.log(failed === 0 ? '\nAggiornamento PWA: tutto ok' : `\nAggiornamento PWA: ${failed} controlli falliti`);
process.exit(failed === 0 ? 0 : 1);
