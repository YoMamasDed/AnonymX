import fs from 'node:fs';
import { createRequire } from 'node:module';
import { launch, newClient, startStack } from './stack.mjs';
import { createAccount, go, myUserId, openRequests, sendChat, sendRequest, sleep } from './lib.mjs';

const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const stack = await startStack();
const browser = await launch();
const results = [];

async function check(page, label) {
  await page.evaluate(axeSource);
  const r = await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    const out = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } });
    return out.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')), summary: v.nodes[0]?.failureSummary?.slice(0, 220) }));
  });
  results.push({ label, violations: r });
  console.log(`${r.length === 0 ? 'OK  ' : 'FAIL'} ${label}${r.length ? ' → ' + r.map((v) => `${v.id}(${v.nodes})`).join(', ') : ''}`);
}

try {
  const alice = await newClient(browser, stack.url, { name: 'alice' });
  const bob = await newClient(browser, stack.url, { name: 'bob' });
  const p = alice.page;
  await p.waitForSelector('.splash .lang-chip');
  await check(p, 'lingua');
  await p.getByRole('button', { name: /Continua/ }).click();
  await p.waitForSelector('.splash .switch');
  await check(p, 'disclaimer');
  await p.locator('.switch').first().click();
  await p.getByRole('button', { name: 'Continua' }).click();
  await check(p, 'accesso');
  await p.getByRole('radio', { name: 'Crea account' }).click();
  await sleep(250);
  await check(p, 'crea account');
  await p.getByRole('radio', { name: 'Ospite' }).click();
  await sleep(250);
  await check(p, 'ospite');
  await p.getByRole('radio', { name: 'Crea account' }).click();
  await p.getByLabel('Nome utente').fill('alice');
  await p.getByLabel('Nome visibile').fill('Alice');
  await p.getByLabel('Password', { exact: true }).fill('una frase lunga e unica 2026');
  await p.getByLabel('Ripeti la password').fill('una frase lunga e unica 2026');
  await p.getByRole('switch', { name: 'Ho capito, ricorderò la password' }).click();
  await p.getByRole('button', { name: 'Crea account' }).last().click();
  await p.waitForSelector('.shell', { timeout: 60000 });
  await createAccount(bob.page, { username: 'bob', displayName: 'Bob' });

  await check(p, 'elenco vuoto');
  const bobId = await myUserId(bob.page);
  await myUserId(p);
  await check(p, 'aggiungi contatto');
  await p.getByRole('button', { name: 'Aggiungi un contatto' }).click();
  await sendRequest(p, bobId, 'Ciao!');
  await sleep(400);
  await check(p, 'richieste (inviata)');
  await bob.page.getByRole('button', { name: 'Richieste di contatto (1)' }).waitFor({ timeout: 20000 });
  await openRequests(bob.page);
  await check(bob.page, 'richieste (ricevuta)');
  await bob.page.getByRole('button', { name: 'Accetta' }).click();
  await bob.page.waitForSelector('.chat');
  await sleep(1000);
  await sendChat(bob.page, 'ciao Alice');
  await p.locator('.chat-row').first().waitFor({ timeout: 20000 });
  await p.locator('.chat-row').first().click();
  await sendChat(p, 'ciao Bob');
  await sleep(800);
  await check(p, 'chat');
  await p.getByRole('button', { name: /Scheda del contatto/ }).first().click();
  await sleep(300);
  await check(p, 'scheda contatto');
  for (const s of ['menu', 'profile', 'privacy', 'security', 'devices', 'appearance', 'plugins', 'about']) {
    await go(p, s === 'menu' ? '#/settings' : `#/settings/${s}`);
    await sleep(250);
    await check(p, `impostazioni/${s}`);
  }
  await go(p, '#/settings/appearance');
  await p.getByRole('button', { name: /Carta/ }).click();
  await sleep(300);
  for (const [label, hash] of [['aspetto (chiaro)', '#/settings/appearance'], ['privacy (chiaro)', '#/settings/privacy'], ['scheda (chiaro)', null]]) {
    if (hash) await go(p, hash);
    else {
      await go(p, '#/');
      await p.locator('.chat-row').first().click();
      await p.getByRole('button', { name: /Scheda del contatto/ }).first().click();
    }
    await sleep(250);
    await check(p, label);
  }
  await go(p, '#/');
  await check(p, 'elenco chat (chiaro)');
  await p.locator('.chat-row').first().click();
  await sleep(300);
  await check(p, 'chat (chiaro)');
} finally {
  await browser.close();
  await stack.stop();
}
fs.writeFileSync(process.argv[2] ?? '/dev/null', JSON.stringify(results, null, 2));
const bad = results.flatMap((r) => r.violations.map((v) => ({ screen: r.label, ...v })));
console.log(`\n${bad.length} violazioni`);
for (const v of bad) console.log(`- [${v.impact}] ${v.screen}: ${v.id} — ${v.help}\n    ${v.targets.join(' | ')}\n    ${v.summary?.replace(/\s+/g, ' ')}`);
