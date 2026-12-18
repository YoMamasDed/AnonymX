import fs from 'node:fs';
import { launch, newClient, startStack } from './stack.mjs';
import { createAccount, myUserId, openRequests, sendChat, sendRequest, shot, sleep } from './lib.mjs';

const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const stack = await startStack();
const browser = await launch();
const all = [];
try {
  const alice = await newClient(browser, stack.url, { name: 'alice' });
  const bob = await newClient(browser, stack.url, { name: 'bob' });
  all.push(alice, bob);
  await Promise.all([
    createAccount(alice.page, { username: 'alice', displayName: 'Alice Rossi' }),
    createAccount(bob.page, { username: 'bob', displayName: 'Bob' }),
  ]);
  await shot(alice.page, OUT, '10-alice-empty');
  const bobId = await myUserId(bob.page);
  await shot(bob.page, OUT, '11-bob-add');
  await alice.page.waitForSelector('text=Online');
  await sendRequest(alice.page, bobId, 'Ciao Bob, sono Alice: ci siamo conosciuti alla conferenza.');
  await shot(alice.page, OUT, '12-alice-requests-out');
  // Bob riceve la richiesta (cieca)
  await bob.page.getByRole('button', { name: 'Richieste di contatto (1)' }).waitFor({ timeout: 20_000 });
  await openRequests(bob.page);
  await shot(bob.page, OUT, '13-bob-requests-in');
  await bob.page.getByRole('button', { name: 'Accetta' }).click();
  await bob.page.waitForSelector('.chat');
  await sleep(1200);
  await sendChat(bob.page, 'Ciao Alice! Piacere di rivederti.');
  await alice.page.getByRole('button', { name: /Bob/ }).first().waitFor({ timeout: 20_000 });
  await alice.page.locator('.chat-row').first().click();
  await alice.page.waitForSelector('.chat');
  await sendChat(alice.page, 'Ti scrivo da un account cifrato end-to-end 🔒');
  await sendChat(alice.page, 'Messaggio più lungo per vedere come va a capo nella bolla: è una riga davvero molto lunga, con parole lunghe e tutto il resto che serve a controllare il ritorno a capo e la larghezza massima.');
  await sleep(1500);
  await shot(alice.page, OUT, '14-alice-chat');
  await shot(bob.page, OUT, '15-bob-chat');
  // mobile
  await alice.page.setViewportSize({ width: 390, height: 844 });
  await sleep(300);
  await shot(alice.page, OUT, '16-alice-chat-mobile');
  await alice.page.getByRole('button', { name: 'Torna alle chat' }).click();
  await sleep(300);
  await shot(alice.page, OUT, '17-alice-list-mobile');
  await alice.page.setViewportSize({ width: 1280, height: 800 });
  await alice.page.locator('.chat-row').first().click();
  await alice.page.getByRole('button', { name: /Scheda del contatto/ }).first().click();
  await sleep(300);
  await shot(alice.page, OUT, '18-alice-contact', { fullPage: false });
  console.log(all.map((c) => `${c.name}: ${JSON.stringify(c.problems)}`).join('\n'));
} finally {
  await browser.close();
  await stack.stop();
}
