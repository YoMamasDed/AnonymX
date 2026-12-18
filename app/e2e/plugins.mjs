/**
 * Prova nel browser vero dei PLUGIN: app VERA (build in dist/), server di segnalazione reale,
 * Worker dei plugin con la sua CSP inviata come intestazione HTTP.
 *
 *   node e2e/plugins.mjs [cartella-schermate]
 *   VIEWPORT=390x844 node e2e/plugins.mjs
 *
 * Copre: installazione con conferma e impronta, tema, filtro in uscita (il messaggio ARRIVA già oscurato),
 * filtro in entrata (solo per mostrare), plugin che non risponde (fermato, messaggio NON inviato, nemmeno
 * al secondo tentativo: resta acceso finché l'utente non lo spegne), browser senza Worker (invio bloccato),
 * persistenza dopo uscita/rientro, cifratura a riposo in IndexedDB, rete inaccessibile dal Worker, CSP del
 * Worker, funzionamento offline dalla cache del service worker, ospiti esclusi, accessibilità (axe).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PASSWORD, createAccount, enterGuest, go, myUserId, openRequests, sendRequest, shot, sleep } from './lib.mjs';
import { launch, newClient, startStack } from './stack.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const OUT = process.argv[2] ?? null;
if (OUT) fs.mkdirSync(OUT, { recursive: true });

const [VW, VH] = (process.env.VIEWPORT ?? '1280x800').split('x').map(Number);
const MOBILE = VW < 700;
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const snap = async (page, name) => {
  if (OUT) await shot(page, OUT, `${MOBILE ? 'm-' : ''}${name}`);
};

async function axeCheck(page, label) {
  await sleep(450);
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    const out = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } });
    return out.violations.map((v) => ({ id: v.id, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')), summary: (v.nodes[0]?.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 260) }));
  });
  check(`accessibilità (axe): ${label}`, violations.length === 0, violations.map((v) => `${v.id}(${v.nodes}) ${v.targets.join(' | ')} — ${v.summary}`).join(' ;; '));
}

// ───────────── i plugin di prova ─────────────

const dist = path.join(root, 'plugins', 'dist');
const readPlugin = (name) => fs.readFileSync(path.join(dist, `${name}.axplugin`), 'utf8');
const sha = (name) => crypto.createHash('sha256').update(Buffer.from(JSON.parse(readPlugin(name)).wasm, 'base64')).digest('hex');

async function loopPlugin() {
  const wabt = await (await import(require.resolve('wabt'))).default();
  const wat = `(module
    (memory (export "memory") 1 1)
    (func (export "input_ptr") (result i32) (i32.const 1024))
    (func (export "input_cap") (result i32) (i32.const 8192))
    (func (export "output_ptr") (result i32) (i32.const 16384))
    (func (export "output_cap") (result i32) (i32.const 32768))
    (func (export "handle") (param $hook i32) (param $len i32) (result i32) (loop $l (br $l)) (i32.const 0)))`;
  const m = wabt.parseWat('loop.wat', wat);
  m.validate();
  const wasm = Buffer.from(m.toBinary({ log: false, write_debug_names: false }).buffer);
  return JSON.stringify({ format: 'anonymx-plugin/1', id: 'sempre-occupato', name: 'Sempre occupato', version: '1.0', author: 'prova', description: 'Non finisce mai.', kind: 'filter', hooks: ['outgoing'], wasm: wasm.toString('base64') });
}

// ───────────── azioni ─────────────

const backToList = async (page) => {
  if (MOBILE) await page.getByRole('button', { name: 'Indietro' }).first().click();
};

async function befriend(alice, bob) {
  const bobId = await myUserId(bob.page);
  await backToList(bob.page);
  await alice.page.waitForSelector('text=Online');
  await sendRequest(alice.page, bobId, 'Ciao Bob');
  await backToList(alice.page);
  await bob.page.getByRole('button', { name: 'Richieste di contatto (1)' }).waitFor({ timeout: 20_000 });
  await openRequests(bob.page);
  await bob.page.getByRole('button', { name: 'Accetta' }).click();
  await bob.page.waitForSelector('.chat');
  await alice.page.locator('.chat-row').first().waitFor({ timeout: 20_000 });
  await alice.page.locator('.chat-row').first().click();
  await alice.page.waitForSelector('.chat');
}

const openPlugins = async (page) => {
  await go(page, '#/settings/plugins');
  await page.getByRole('heading', { name: 'Plugin' }).first().waitFor();
};
const openChat = async (page) => {
  await go(page, '#/');
  await page.locator('.chat-row').first().click();
  await page.waitForSelector('.chat');
};
const toasts = (page) => page.locator('.toast').allInnerTexts();

/** Installa dal file nascosto: attende la finestra di conferma, controlla l'impronta, conferma. */
async function installFile(page, name, { expectTitle, axe = null }) {
  await page.locator('input[type=file][aria-label="File del plugin"]').setInputFiles({ name: `${name}.axplugin`, mimeType: 'application/json', buffer: Buffer.from(readPlugin(name)) });
  const dialog = page.getByRole('dialog', { name: expectTitle });
  await dialog.waitFor({ timeout: 10_000 });
  return dialog;
}

async function sendChat(page, text) {
  const box = page.getByLabel('Messaggio', { exact: true });
  await box.fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
}

const lastBubble = async (page) => (await page.locator('.bubble').last().innerText()).replace(/\s+/g, ' ').trim();

// ───────────── la prova ─────────────

const stack = await startStack();
const browser = await launch();
const clients = [];
try {
  const opts = { viewport: { width: VW, height: VH } };
  const alice = await newClient(browser, stack.url, { name: 'alice', ...opts });
  const bob = await newClient(browser, stack.url, { name: 'bob', ...opts });
  clients.push(alice, bob);
  await Promise.all([createAccount(alice.page, { username: 'alice', displayName: 'Alice Rossi' }), createAccount(bob.page, { username: 'bob', displayName: 'Bob Bianchi' })]);
  await befriend(alice, bob);

  // ───────────── intestazioni e confinamento del Worker ─────────────
  const headers = await alice.page.evaluate(async () => {
    const r = await fetch('plugin-worker.js', { cache: 'no-store' });
    const p = await fetch('./', { cache: 'no-store' });
    return { workerCsp: r.headers.get('content-security-policy'), workerType: r.headers.get('content-type'), pageCsp: p.headers.get('content-security-policy') };
  });
  check('il file del Worker arriva con la sua CSP: nessuna rete, solo WebAssembly', /connect-src 'none'/.test(headers.workerCsp ?? '') && /script-src 'wasm-unsafe-eval'/.test(headers.workerCsp ?? ''), headers.workerCsp ?? 'assente');
  check('la pagina principale NON ha wasm-unsafe-eval', !/wasm-unsafe-eval/.test(headers.pageCsp ?? '') && /script-src 'self'/.test(headers.pageCsp ?? ''), headers.pageCsp ?? 'assente');
  check('il Worker è servito come JavaScript', /javascript/.test(headers.workerType ?? ''), headers.workerType ?? '');

  // ───────────── schermata e installazione ─────────────
  await openPlugins(alice.page);
  check('schermata plugin: nessuno installato', (await alice.page.getByText('Nessun plugin installato').count()) === 1);
  await snap(alice.page, 'plugins-empty');
  await axeCheck(alice.page, 'plugin: elenco vuoto');

  let dialog = await installFile(alice.page, 'oscura-numeri', { expectTitle: /Installare «Oscura numeri lunghi»\?/ });
  const text = await dialog.innerText();
  check("conferma: mostra l'impronta SHA-256 intera del modulo", text.includes(sha('oscura-numeri')), sha('oscura-numeri').slice(0, 16));
  check('conferma: dice cosa fa e cosa NON può fare', /prima.*dell'invio/is.test(text) && /Non può: usare la rete/.test(text));
  check('conferma: mostra autore e tipo', /AnonymX \(esempio\)/.test(text) && /Filtro di testo \(testo in uscita\)/.test(text));
  await snap(alice.page, 'plugins-confirm');
  await axeCheck(alice.page, 'plugin: finestra di conferma');
  await dialog.getByRole('button', { name: 'Annulla' }).click();
  await dialog.waitFor({ state: 'detached' });
  check('annullando non si installa nulla', (await alice.page.getByText('Nessun plugin installato').count()) === 1);

  dialog = await installFile(alice.page, 'oscura-numeri', { expectTitle: /Installare «Oscura numeri lunghi»\?/ });
  await dialog.getByRole('button', { name: 'Installa e attiva' }).click();
  const row = alice.page.getByRole('group', { name: 'Oscura numeri lunghi' });
  await row.waitFor({ timeout: 15_000 });
  check('installato: compare in elenco, attivo', (await row.getByRole('switch', { name: 'Attivo' }).getAttribute('aria-checked')) === 'true');
  check("l'impronta breve in elenco coincide con quella mostrata", (await row.innerText()).replace(/\s+/g, '').includes(sha('oscura-numeri').slice(0, 16)));

  // Tema (solo dati): installato incollando il testo
  await alice.page.getByLabel('Oppure incolla il contenuto del file').fill(readPlugin('tramonto'));
  await alice.page.getByRole('button', { name: 'Leggi e installa' }).click();
  dialog = alice.page.getByRole('dialog', { name: /Installare «.*»\?/ });
  await dialog.waitFor();
  check('tema: la conferma dice che non contiene codice', /non contiene codice/.test(await dialog.innerText()));
  await dialog.getByRole('button', { name: 'Installa e attiva' }).click();
  const themeRow = alice.page.getByRole('group', { name: /Tramonto/ });
  await themeRow.waitFor();
  const before = await alice.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase());
  await themeRow.getByRole('button', { name: 'Applica' }).click();
  await themeRow.getByRole('button', { name: 'In uso' }).waitFor();
  const after = await alice.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase());
  check('tema: «Applica» cambia davvero i colori', before !== after && after === '#ff5e6c', `${before} → ${after}`);
  await snap(alice.page, 'plugins-installed');
  await axeCheck(alice.page, 'plugin: elenco con filtro e tema (tema Tramonto)');

  // File sbagliati
  await alice.page.getByLabel('Oppure incolla il contenuto del file').fill('{"format":"anonymx-plugin/1","id":"cattivo","name":"X","version":"1","kind":"theme","permissions":["network"],"theme":{}}');
  await alice.page.getByRole('button', { name: 'Leggi e installa' }).click();
  await alice.page.getByText(/campo che AnonymX non conosce/).waitFor();
  check('un plugin che dichiara permessi sconosciuti viene rifiutato senza chiedere nulla', (await alice.page.getByRole('dialog').count()) === 0);
  await axeCheck(alice.page, 'plugin: errore sotto il campo di incolla');
  await alice.page.getByLabel('Oppure incolla il contenuto del file').fill('non è json');
  await alice.page.getByRole('button', { name: 'Leggi e installa' }).click();
  await alice.page.getByText(/non è un JSON valido/).waitFor();
  check('un file qualsiasi viene rifiutato con una frase chiara', true);
  await alice.page.getByLabel('Oppure incolla il contenuto del file').fill('');

  // Prova guidata
  await alice.page.getByRole('button', { name: 'Prova', exact: true }).click();
  await alice.page.locator('[data-testid=plugin-out]').waitFor();
  const outTest = (await alice.page.locator('[data-testid=plugin-out]').innerText()).trim();
  check('«Prova»: le cifre lunghe diventano pallini, il resto resta', outTest.startsWith('Chiamami al •••••••••• SUBITO') && !/3331234567/.test(outTest), outTest);
  await snap(alice.page, 'plugins-tester');

  // ───────────── cifratura a riposo ─────────────
  const dump = await alice.page.evaluate(async () => {
    const dbs = (await indexedDB.databases?.()) ?? [];
    let all = '';
    for (const info of dbs) {
      if (!info.name) continue;
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open(info.name);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      for (const store of [...db.objectStoreNames]) {
        const rows = await new Promise((res, rej) => {
          const r = db.transaction(store).objectStore(store).getAll();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        const keys = await new Promise((res, rej) => {
          const r = db.transaction(store).objectStore(store).getAllKeys();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        all += `${store}:${JSON.stringify(keys)}:${JSON.stringify(rows, (k, v) => (v instanceof ArrayBuffer ? Array.from(new Uint8Array(v)) : ArrayBuffer.isView(v) ? Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) : v))}\n`;
      }
      db.close();
    }
    return all;
  });
  const wasmB64 = JSON.parse(readPlugin('oscura-numeri')).wasm;
  const wasmBytes = [...Buffer.from(wasmB64, 'base64')];
  check('IndexedDB: né il nome né il modulo del plugin sono in chiaro', dump.length > 1000 && !dump.includes('Oscura numeri') && !dump.includes('oscura-numeri') && !dump.includes(wasmB64.slice(0, 40)) && !dump.includes(JSON.stringify(wasmBytes.slice(0, 24)).slice(1, -1)), `${dump.length} caratteri esaminati`);

  // ───────────── un filtro in entrata su Bob ─────────────
  await openPlugins(bob.page);
  dialog = await installFile(bob.page, 'calma-maiuscole', { expectTitle: /Installare «.*»\?/ });
  check('filtro in entrata: la conferma dice «solo per mostrarli»', /solo per mostrarli/.test(await dialog.innerText()));
  await dialog.getByRole('button', { name: 'Installa e attiva' }).click();
  await bob.page.getByRole('group', { name: /Calma/ }).waitFor();

  // ───────────── messaggi veri tra i due ─────────────
  await go(alice.page, '#/');
  await openChat(alice.page);
  await openChat(bob.page);
  await sendChat(alice.page, 'Chiamami al 3331234567 grazie');
  await bob.page.locator('.bubble', { hasText: 'Chiamami' }).waitFor({ timeout: 20_000 });
  const aliceSees = await lastBubble(alice.page);
  const bobSees = await lastBubble(bob.page);
  check('uscita: Alice vede il messaggio già oscurato', /Chiamami al •{10} grazie/.test(aliceSees), aliceSees);
  check('uscita: a Bob è ARRIVATO oscurato (il numero non è mai partito)', /Chiamami al •{10} grazie/.test(bobSees) && !/3331234567/.test(bobSees), bobSees);
  // Il numero non è nemmeno nel database cifrato in chiaro di Alice: la bolla è quella oscurata.
  await sendChat(alice.page, 'Alle 18 al 12');
  await bob.page.locator('.bubble', { hasText: 'Alle 18' }).waitFor({ timeout: 20_000 });
  const shortSeen = await bob.page.locator('.bubble', { hasText: 'Alle 18' }).last().innerText();
  check('uscita: una cifra corta non viene toccata', /Alle 18 al 12/.test(shortSeen), shortSeen.replace(/\s+/g, ' '));

  await sendChat(alice.page, 'ATTENZIONE RISPONDIMI SUBITO');
  // Il testo in arrivo resta nascosto finché il filtro non ha risposto: si aspetta che compaia già attenuato.
  await bob.page.waitForFunction(() => /attenzione rispondimi subito/.test([...document.querySelectorAll('.bubble')].at(-1)?.textContent ?? ''), null, { timeout: 20_000 });
  const calm = await lastBubble(bob.page);
  const raw = await lastBubble(alice.page);
  check('entrata: Bob vede il MAIUSCOLO attenuato dal suo filtro', /attenzione rispondimi subito/.test(calm), calm);
  check('entrata: Alice (senza filtro in entrata) vede il suo testo com\'è', /ATTENZIONE RISPONDIMI SUBITO/.test(raw), raw);
  await snap(bob.page, 'chat-bob-filtered');
  await axeCheck(bob.page, 'chat con filtro in entrata');

  // Il messaggio salvato non cambia: spegnendo il filtro Bob rivede l'originale
  await openPlugins(bob.page);
  const bobRow = bob.page.getByRole('group', { name: /Calma/ });
  await bobRow.getByRole('switch', { name: 'Attivo' }).click();
  await bobRow.getByRole('switch', { name: 'Attivo' }).waitFor();
  await sleep(300);
  check('il filtro si spegne dal suo interruttore', (await bobRow.getByRole('switch', { name: 'Attivo' }).getAttribute('aria-checked')) === 'false');
  await openChat(bob.page);
  await bob.page.locator('.bubble', { hasText: 'ATTENZIONE RISPONDIMI SUBITO' }).waitFor({ timeout: 10_000 });
  check('entrata: il messaggio salvato è quello ricevuto; il filtro agiva solo sulla vista', true);

  // ───────────── il Worker non ha rete (verificato DENTRO il Worker) ─────────────
  await openPlugins(alice.page);
  await alice.page.getByRole('button', { name: 'Prova', exact: true }).click(); // assicura che il Worker esista
  await alice.page.locator('[data-testid=plugin-out]').waitFor();
  const workers = alice.page.workers().filter((w) => /plugin-worker/.test(w.url()));
  check('esiste un Worker dei plugin, creato dalla pagina', workers.length === 1, workers.map((w) => w.url()).join(','));
  if (workers.length === 1) {
    const inside = await workers[0].evaluate(async () => {
      const probe = async (f) => {
        try {
          await f();
          return 'permesso';
        } catch (e) {
          return `bloccato (${e?.name ?? 'errore'})`;
        }
      };
      return {
        fetchSame: await probe(() => fetch(`${location.origin}/`)),
        fetchOther: await probe(() => fetch('http://127.0.0.1:9/')),
        websocket: await probe(
          () =>
            new Promise((res, rej) => {
              const ws = new WebSocket(`ws://${location.host}/`);
              ws.onopen = () => res();
              ws.onerror = () => rej(new Error('ws'));
              setTimeout(() => rej(new Error('timeout')), 1500);
            }),
        ),
        beacon: typeof navigator.sendBeacon === 'function' ? await probe(async () => { if (!navigator.sendBeacon(`${location.origin}/x`, 'x')) throw new Error('no'); }) : 'assente',
        xhr: typeof XMLHttpRequest === 'undefined' ? 'assente' : await probe(() => new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('GET', `${location.origin}/`); x.onload = () => res(); x.onerror = () => rej(new Error('xhr')); x.send(); })),
        importScripts: await probe(async () => importScripts(`${location.origin}/sw.js`)),
        dom: [typeof window, typeof document, typeof localStorage, typeof indexedDB].join(','),
      };
    });
    console.log('   dentro il Worker:', JSON.stringify(inside));
    check('Worker: fetch verso la propria origine bloccata dalla CSP', inside.fetchSame.startsWith('bloccato'));
    check('Worker: fetch verso un altro indirizzo bloccata', inside.fetchOther.startsWith('bloccato'));
    check('Worker: WebSocket bloccato', inside.websocket.startsWith('bloccato'));
    check('Worker: sendBeacon e XMLHttpRequest bloccati o assenti', !inside.beacon.startsWith('permesso') && !inside.xhr.startsWith('permesso'), `${inside.beacon} / ${inside.xhr}`);
    check('Worker: importScripts bloccato', inside.importScripts.startsWith('bloccato'));
    check('Worker: nessun DOM, nessuno storage', inside.dom === 'undefined,undefined,undefined,object' || inside.dom === 'undefined,undefined,undefined,undefined', inside.dom);
  }
  const reqs = stack.serverLog.join('\n');
  check('il server non ha visto testo né plugin nei suoi log', !/3331234567|ATTENZIONE|oscura-numeri/i.test(reqs));

  // ───────────── plugin che non risponde ─────────────
  await openPlugins(alice.page);
  await alice.page.getByLabel('Oppure incolla il contenuto del file').fill(await loopPlugin());
  await alice.page.getByRole('button', { name: 'Leggi e installa' }).click();
  dialog = alice.page.getByRole('dialog', { name: /Installare «Sempre occupato»\?/ });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Installa e attiva' }).click();
  const loopRow = alice.page.getByRole('group', { name: 'Sempre occupato' });
  await loopRow.waitFor({ timeout: 15_000 });
  check("il modulo valido ma 'infinito' si installa (il problema si vede solo eseguendolo)", true);
  await openChat(alice.page);
  await sleep(800);
  const bubblesBefore = await alice.page.locator('.bubble').count();
  const bobBefore = await bob.page.locator('.bubble').count();
  await sendChat(alice.page, 'questo non deve partire 4455667788');
  const toastText = await alice.page.locator('.toast').filter({ hasText: /non è riuscito a elaborare/ }).first().innerText({ timeout: 10_000 });
  check('plugin bloccato: Alice viene avvisata che il messaggio NON è stato inviato', /non è stato inviato/.test(toastText), toastText.replace(/\s+/g, ' '));
  await sleep(800);
  check('plugin bloccato: il testo scritto resta nella casella', (await alice.page.getByLabel('Messaggio', { exact: true }).inputValue()).includes('4455667788'));
  await snap(alice.page, 'plugin-timeout');
  await axeCheck(alice.page, 'chat dopo il plugin fermato');
  // Riprovare NON basta a farlo partire: il filtro guasto non si spegne da solo, quindi nemmeno il secondo tentativo esce in chiaro.
  await alice.page.getByRole('button', { name: 'Invia', exact: true }).click();
  await alice.page.locator('.toast', { hasText: /non è riuscito a elaborare/ }).nth(1).waitFor({ timeout: 10_000 });
  await sleep(800);
  const bubblesAfter = [await alice.page.locator('.bubble').count(), await bob.page.locator('.bubble').count()];
  check('plugin bloccato: anche al secondo tentativo nessuna bolla in più per Alice e nessun messaggio a Bob', bubblesAfter[0] === bubblesBefore && bubblesAfter[1] === bobBefore, `prima ${bubblesBefore}/${bobBefore}, dopo ${bubblesAfter}`);

  // ───────────── offline: il Worker si rilegge dalla cache del service worker ─────────────
  await alice.page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, { timeout: 15_000 }).catch(() => {});
  const cached = await alice.page.evaluate(async () => (await caches.keys()).length > 0 && !!(await caches.match(new URL('plugin-worker.js', document.baseURI).href)));
  check('plugin-worker.js è nella cache offline del service worker', cached);
  await openPlugins(alice.page);
  check('il filtro che non risponde è ANCORA acceso (nessun guasto lo spegne da solo)', (await loopRow.getByRole('switch', { name: 'Attivo' }).getAttribute('aria-checked')) === 'true' && (await loopRow.getByText('Sospeso').count()) === 0);
  await alice.context.setOffline(true);
  const offlineStatus = await alice.page.evaluate(async () => (await fetch('plugin-worker.js')).status).catch((e) => `errore ${e}`);
  check('offline: il file del Worker si legge comunque (dalla cache)', offlineStatus === 200, String(offlineStatus));
  // La «Prova» passa dai filtri accesi, compreso quello che non finisce mai: fallisce con una frase chiara e il Worker viene fermato.
  await alice.page.getByRole('button', { name: 'Prova', exact: true }).click();
  await alice.page.locator('[data-testid=plugin-out]').waitFor({ timeout: 10_000 });
  const failedOut = (await alice.page.locator('[data-testid=plugin-out]').innerText()).trim();
  check('la prova mostra il guasto invece di un testo «pulito»', /^✗ .*non è stato inviato/.test(failedOut), failedOut);
  // Lo spegne l'utente, di proposito. Il Worker ora è fermo: il successivo si crea a rete spenta, dalla cache.
  await loopRow.getByRole('switch', { name: 'Attivo' }).click();
  await alice.page.waitForFunction(() => [...document.querySelectorAll('[role=group][aria-label="Sempre occupato"] [role=switch]')].every((el) => el.getAttribute('aria-checked') === 'false'));
  await alice.page.getByRole('button', { name: 'Prova', exact: true }).click();
  await alice.page.waitForFunction(() => /•{10}/.test(document.querySelector('[data-testid=plugin-out]')?.textContent ?? ''), null, { timeout: 10_000 });
  const offlineOut = (await alice.page.locator('[data-testid=plugin-out]').innerText()).trim();
  check('offline: il filtro funziona con un Worker appena creato (letto dalla cache)', /•{10}/.test(offlineOut), offlineOut);
  await alice.context.setOffline(false);
  await openChat(alice.page);
  await sendChat(alice.page, 'dopo averlo spento 1122334455');
  await bob.page.locator('.bubble', { hasText: 'dopo averlo spento' }).waitFor({ timeout: 30_000 });
  check('dopo averlo spento di proposito si può inviare: il filtro buono continua a lavorare', /dopo averlo spento •{10}/.test(await lastBubble(bob.page)), await lastBubble(bob.page));

  // ───────────── uscita e rientro ─────────────
  await go(alice.page, '#/settings');
  await alice.page.getByRole('button', { name: 'Blocca ed esci' }).click();
  await alice.page.getByRole('radio', { name: 'Accedi' }).waitFor({ timeout: 15_000 });
  await alice.page.getByRole('textbox', { name: 'Nome utente' }).fill('alice');
  await alice.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await alice.page.getByRole('button', { name: 'Accedi', exact: true }).last().click();
  await alice.page.waitForSelector('.shell', { timeout: 60_000 });
  await openPlugins(alice.page);
  await alice.page.getByRole('group', { name: 'Oscura numeri lunghi' }).waitFor({ timeout: 15_000 });
  check('dopo uscita e rientro i plugin ci sono ancora', (await alice.page.getByRole('group').count()) >= 3);
  check('il filtro buono resta acceso; quello che l\'utente ha spento resta spento', (await alice.page.getByRole('group', { name: 'Oscura numeri lunghi' }).getByRole('switch', { name: 'Attivo' }).getAttribute('aria-checked')) === 'true' && (await alice.page.getByRole('group', { name: 'Sempre occupato' }).getByRole('switch').getAttribute('aria-checked')) === 'false');
  await openChat(alice.page);
  await sendChat(alice.page, 'ancora 9998887776 dopo il rientro');
  await bob.page.locator('.bubble', { hasText: 'dopo il rientro' }).waitFor({ timeout: 30_000 });
  check('dopo il rientro il filtro lavora ancora', /ancora •{10} dopo il rientro/.test(await lastBubble(bob.page)), await lastBubble(bob.page));

  // Rimozione
  await openPlugins(alice.page);
  await alice.page.getByRole('group', { name: 'Sempre occupato' }).getByRole('button', { name: 'Rimuovi' }).click();
  dialog = alice.page.getByRole('dialog', { name: /Rimuovere «Sempre occupato»\?/ });
  await dialog.waitFor();
  await axeCheck(alice.page, 'plugin: conferma di rimozione');
  await dialog.getByRole('button', { name: 'Rimuovi' }).click();
  await alice.page.getByRole('group', { name: 'Sempre occupato' }).waitFor({ state: 'detached' });
  check('rimozione: il plugin sparisce', true);

  // ───────────── browser che non può eseguire i Worker: l'invio si ferma, non passa in chiaro ─────────────
  await alice.context.addInitScript(() => {
    // eslint-disable-next-line no-undef
    delete window.Worker;
  });
  await alice.page.reload();
  await alice.page.getByRole('radio', { name: 'Accedi' }).waitFor({ timeout: 15_000 });
  await alice.page.getByRole('textbox', { name: 'Nome utente' }).fill('alice');
  await alice.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await alice.page.getByRole('button', { name: 'Accedi', exact: true }).last().click();
  await alice.page.waitForSelector('.shell', { timeout: 60_000 });
  check('(il Worker è stato davvero tolto dalla pagina)', await alice.page.evaluate(() => typeof Worker === 'undefined'));
  await alice.page.locator('.toast', { hasText: /non funziona.*i messaggi che scrivi non vengono inviati/ }).first().waitFor({ timeout: 15_000 });
  check("all'apertura Alice viene avvisata che il filtro non funziona e che i messaggi non partiranno", true);
  await openPlugins(alice.page);
  const blockedRow = alice.page.getByRole('group', { name: 'Oscura numeri lunghi' });
  await blockedRow.waitFor();
  check('la schermata dice «Blocca l’invio» e offre Riprova e Spegni', (await blockedRow.getByText('Blocca l’invio').count()) === 1 && (await blockedRow.getByRole('button', { name: 'Riprova' }).count()) === 1 && (await blockedRow.getByRole('button', { name: 'Spegni' }).count()) === 1);
  await snap(alice.page, 'plugins-blocking');
  await axeCheck(alice.page, 'plugin: filtro che blocca l\'invio');
  await openChat(alice.page);
  const rawBefore = await bob.page.locator('.bubble').count();
  await sendChat(alice.page, 'senza Worker 5566778899');
  await alice.page.locator('.toast', { hasText: /quindi il messaggio non è stato inviato/ }).first().waitFor({ timeout: 10_000 });
  await sleep(1000);
  check('senza Worker il messaggio NON parte (non esce in chiaro)', (await bob.page.locator('.bubble').count()) === rawBefore && (await alice.page.getByLabel('Messaggio', { exact: true }).inputValue()).includes('5566778899'));
  await openPlugins(alice.page);
  await blockedRow.getByRole('button', { name: 'Riprova' }).click();
  await alice.page.locator('.toast', { hasText: /I plugin non sono disponibili qui/ }).first().waitFor({ timeout: 10_000 });
  check('«Riprova» senza Worker fallisce con una frase chiara e il filtro resta bloccante', (await blockedRow.getByText('Blocca l’invio').count()) === 1);
  await blockedRow.getByRole('button', { name: 'Spegni' }).click();
  await blockedRow.getByRole('switch', { name: 'Attivo' }).waitFor();
  check('«Spegni» riporta il filtro a spento', (await blockedRow.getByRole('switch', { name: 'Attivo' }).getAttribute('aria-checked')) === 'false');
  await openChat(alice.page);
  await sendChat(alice.page, 'senza filtro, di proposito 5566778899');
  await bob.page.locator('.bubble', { hasText: 'senza filtro, di proposito' }).waitFor({ timeout: 30_000 });
  check("dopo averlo spento di proposito il messaggio parte com'è scritto", /5566778899/.test(await lastBubble(bob.page)), await lastBubble(bob.page));

  // ───────────── ospiti ─────────────
  const guest = await newClient(browser, stack.url, { name: 'guest', ...opts });
  clients.push(guest);
  await enterGuest(guest.page);
  await go(guest.page, '#/settings/plugins');
  await guest.page.getByText('Non disponibili per gli ospiti').waitFor();
  check('ospite: la schermata plugin dice che non sono disponibili', (await guest.page.locator('input[type=file]').count()) === 0 && (await guest.page.getByRole('button', { name: 'Leggi e installa' }).count()) === 0);
  await snap(guest.page, 'plugins-guest');
  await axeCheck(guest.page, 'plugin: ospite');
  const guestWorker = guest.page.workers().filter((w) => /plugin-worker/.test(w.url()));
  check("ospite: nessun Worker dei plugin viene nemmeno creato", guestWorker.length === 0);

  // ───────────── errori nella console ─────────────
  for (const c of clients) {
    // Le richieste che le SONDE della prova fanno dal Worker (e che la sua CSP blocca) sono attese; qualunque altra no.
    const probe = new Set([stack.url, `${stack.url}x`, 'http://127.0.0.1:9/']);
    const expected = (p) => {
      const m = /^requestfailed: (\S+) csp$/.exec(p);
      return m !== null && probe.has(m[1]);
    };
    const real = c.problems.filter((p) => !expected(p) && !/Failed to load resource|net::ERR_INTERNET_DISCONNECTED|WebSocket connection|requestfailed:.*(ws:|signal)/i.test(p));
    check(`${c.name}: nessun errore o avviso in console`, real.length === 0, real.slice(0, 4).join(' | '));
  }
} finally {
  for (const c of clients) await c.context.close().catch(() => {});
  await browser.close().catch(() => {});
  await stack.stop().catch(() => {});
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} controlli superati${MOBILE ? ' (telefono)' : ''}`);
if (failed.length > 0) {
  console.log(`FALLITI:\n - ${failed.map((f) => f.name).join('\n - ')}`);
  process.exit(1);
}
