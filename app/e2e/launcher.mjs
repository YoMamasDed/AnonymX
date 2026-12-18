/**
 * Prova dell'avvio in locale (`node tools/local.mjs`), così come lo userà chi lo lancia sul proprio PC:
 * il processo vero, due browser veri, un messaggio da una persona all'altra. Verifica anche gli errori che l'utente
 * può incontrare (porta occupata) e che il processo non scriva nulla su stderr.
 *
 *   node e2e/launcher.mjs
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAccount, go, myUserId, openRequests, sendRequest, sleep } from './lib.mjs';
import { launch, newClient } from './stack.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function run(port) {
  const child = spawn(process.execPath, [path.join(root, 'tools', 'local.mjs'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '', code: null, child };
  child.stdout.on('data', (d) => (out.stdout += d));
  child.stderr.on('data', (d) => (out.stderr += d));
  out.exited = new Promise((resolve) =>
    child.on('exit', (code) => {
      out.code = code;
      resolve(code);
    }),
  );
  return out;
}

async function waitFor(fn, ms = 15_000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return true;
    await sleep(100);
  }
  return false;
}

const port = 18000 + Math.floor(Math.random() * 1000);
const url = `http://localhost:${port}/`;
const proc = run(port);
let browser;
try {
  check('parte e dice dove aprire l\'app', await waitFor(() => proc.stdout.includes(url)), proc.stdout.split('\n').find((l) => l.includes('Apri')) ?? proc.stderr);
  check('dice che il relay TURN non è configurato', /TURN: non configurato/.test(proc.stdout));

  // Intestazioni di sicurezza servite anche in locale: stesse CSP della produzione.
  const page = await fetch(url);
  const worker = await fetch(`${url}plugin-worker.js`);
  check('la pagina ha la CSP con frame-ancestors', /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') ?? ''));
  check('il Worker dei plugin ha la sua CSP (senza rete, con wasm)', /connect-src 'none'/.test(worker.headers.get('content-security-policy') ?? '') && /wasm-unsafe-eval/.test(worker.headers.get('content-security-policy') ?? ''));

  // Una seconda copia sulla stessa porta: errore chiaro, nessun disastro.
  const second = run(port);
  const code = await Promise.race([second.exited, sleep(10_000).then(() => 'timeout')]);
  if (code === 'timeout') second.child.kill();
  check('porta occupata: esce con un messaggio comprensibile', code === 1 && /porta .* occupata/.test(second.stderr), second.stderr.trim());

  browser = await launch();
  const alice = await newClient(browser, url, { name: 'alice' });
  const bob = await newClient(browser, url, { name: 'bob' });
  await createAccount(alice.page, { username: 'alice', displayName: 'Alice Rossi' });
  await createAccount(bob.page, { username: 'bob', displayName: 'Bob Verdi' });
  const bobId = await myUserId(bob.page);
  await go(bob.page, '#/');
  await alice.page.waitForSelector('text=Online');
  await sendRequest(alice.page, bobId, 'Ciao Bob, sono Alice');
  await go(alice.page, '#/');
  const arrived = await bob.page.getByRole('button', { name: 'Richieste di contatto (1)' }).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  check('Bob (altro browser) riceve la richiesta tramite il server locale', arrived);
  await openRequests(bob.page);
  await bob.page.getByRole('button', { name: 'Accetta' }).click();
  await bob.page.waitForSelector('.chat');
  await alice.page.locator('.chat-row').first().waitFor({ timeout: 30_000 });
  await alice.page.locator('.chat-row').first().click();
  await alice.page.waitForSelector('.chat');
  const box = bob.page.getByLabel('Messaggio', { exact: true });
  await box.fill('Ciao Alice, arrivato');
  await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
  const got = await alice.page.locator('.bubble', { hasText: 'Ciao Alice, arrivato' }).first().waitFor({ timeout: 40_000 }).then(() => true, () => false);
  check('Alice riceve il messaggio cifrato di Bob', got);
  check('nessun errore o avviso nella console dei due browser', alice.problems.length + bob.problems.length === 0, [...alice.problems, ...bob.problems].join(' | '));
} finally {
  await browser?.close().catch(() => undefined);
  proc.child.kill('SIGINT');
  await Promise.race([proc.exited, sleep(5_000)]);
}
check('si ferma con Ctrl+C (uscita pulita)', proc.code === 0, `exit=${proc.code}`);
check('non scrive nulla su stderr', proc.stderr === '', proc.stderr);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} controlli superati`);
process.exit(failed.length === 0 ? 0 : 1);
