/**
 * Un solo apritore per account, nel browser vero: la stessa identità non può essere aperta in due schede
 * (stesso browser) contemporaneamente. Una seconda apertura è rifiutata con una frase chiara; chiusa la prima,
 * la seconda può entrare e trova i dati intatti.
 *
 *   node e2e/tabs.mjs
 */

import { PASSWORD, acceptDisclaimer, createAccount, sleep } from './lib.mjs';
import { launch, newClient, startStack } from './stack.mjs';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function login(page, { username = 'alice', password = PASSWORD } = {}) {
  await acceptDisclaimer(page);
  await page.getByRole('radio', { name: 'Accedi' }).click();
  await page.getByRole('textbox', { name: 'Nome utente' }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Accedi', exact: true }).last().click();
}

const stack = await startStack();
const browser = await launch();
try {
  const first = await newClient(browser, stack.url, { name: 'scheda 1' });
  await createAccount(first.page, { username: 'alice', displayName: 'Alice Rossi' });
  check('scheda 1: account creato e aperto', (await first.page.locator('.shell').count()) === 1);

  // Seconda scheda NELLO STESSO browser (stessi dati, stessi blocchi).
  const second = await first.context.newPage();
  await second.goto(stack.url);
  await login(second);
  const err = await second.locator('[role=alert], .field-error, .toast-error').filter({ hasText: /già aperto in un’altra scheda/ }).first().innerText({ timeout: 60_000 }).catch(() => '');
  check('scheda 2: lo stesso account viene rifiutato con una frase chiara', /già aperto in un’altra scheda/.test(err), err.replace(/\s+/g, ' '));
  check('scheda 2: non è entrata', (await second.locator('.shell').count()) === 0);
  check('scheda 1: nessun disturbo (resta aperta e funzionante)', (await first.page.locator('.shell').count()) === 1);

  // Una password sbagliata dà il solito errore, senza rivelare che l'account è aperto altrove.
  await second.reload();
  await login(second, { password: 'una password completamente diversa 1' });
  const wrong = await second.locator('[role=alert], .field-error, .toast-error').filter({ hasText: /Nome utente o password non validi/ }).first().innerText({ timeout: 60_000 }).catch(() => '');
  check('password sbagliata: stesso errore di sempre, nessun accenno all\'altra scheda', /non validi/.test(wrong) && !/altra scheda/.test(wrong), wrong.replace(/\s+/g, ' '));

  // La prima scheda esce: il blocco si libera e la seconda può entrare, con i dati intatti.
  await first.page.evaluate(() => {
    window.location.hash = '#/settings';
  });
  await first.page.getByRole('button', { name: 'Blocca ed esci' }).click();
  await first.page.getByRole('radio', { name: 'Accedi' }).waitFor({ timeout: 15_000 });
  await sleep(300);
  await second.reload();
  await login(second);
  await second.waitForSelector('.shell', { timeout: 60_000 });
  check('scheda 1 uscita: la scheda 2 entra', (await second.locator('.shell').count()) === 1);

  // Ora è la 1 a non poter rientrare.
  await login(first.page);
  const back = await first.page.locator('[role=alert], .field-error, .toast-error').filter({ hasText: /già aperto in un’altra scheda/ }).first().innerText({ timeout: 60_000 }).catch(() => '');
  check('a parti invertite vale lo stesso', /già aperto in un’altra scheda/.test(back));

  // Chiudere la scheda (anche di colpo) libera il blocco.
  await second.close();
  await sleep(500);
  await first.page.reload();
  await login(first.page);
  await first.page.waitForSelector('.shell', { timeout: 60_000 });
  check('chiusa la scheda che lo teneva, l\'account si può riaprire', (await first.page.locator('.shell').count()) === 1);

  const bad = first.problems.filter((p) => !/Failed to load resource/.test(p));
  check('console pulita', bad.length === 0, bad.slice(0, 3).join(' | '));
  await first.context.close();
} finally {
  await browser.close().catch(() => {});
  await stack.stop().catch(() => {});
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} controlli superati`);
if (failed.length > 0) {
  console.log(`FALLITI:\n - ${failed.map((f) => f.name).join('\n - ')}`);
  process.exit(1);
}
