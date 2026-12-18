import fs from 'node:fs';
import { launch, newClient, startStack } from './stack.mjs';
import { createAccount, enterGuest, go, shot, sleep, PASSWORD } from './lib.mjs';

const OUT = process.argv[2];
const PHOTO = process.argv[3];
fs.mkdirSync(OUT, { recursive: true });
const stack = await startStack();
const browser = await launch();
const all = [];
try {
  const alice = await newClient(browser, stack.url, { name: 'alice' });
  all.push(alice);
  const { page } = alice;
  await createAccount(page, { username: 'alice', displayName: 'Alice Rossi' });
  await page.getByRole('button', { name: 'Impostazioni', exact: true }).click();
  await sleep(200);
  await shot(page, OUT, '20-settings-menu');
  await go(page, '#/settings/profile');
  await sleep(200);
  // foto profilo: file grande, deve essere ridotta a <30KB
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Scegli' }).first().click()]);
  await chooser.setFiles(PHOTO);
  await page.waitForSelector('text=Immagine aggiornata', { timeout: 15000 });
  await sleep(500);
  await shot(page, OUT, '21-settings-profile');
  await go(page, '#/settings/privacy');
  await sleep(200);
  await shot(page, OUT, '22-settings-privacy', { fullPage: false });
  await go(page, '#/settings/security');
  await sleep(300);
  await shot(page, OUT, '23-settings-security');
  await page.getByRole('button', { name: 'Cambia password' }).first().click();
  await sleep(200);
  await shot(page, OUT, '24-change-password');
  await page.keyboard.press('Escape');
  await go(page, '#/settings/appearance');
  await sleep(200);
  await shot(page, OUT, '25-settings-appearance');
  await page.getByRole('button', { name: /Carta/ }).click();
  await sleep(300);
  await shot(page, OUT, '26-theme-light');
  await page.getByRole('button', { name: 'Nero Deep + Cyber Orange', exact: true }).click();
  await go(page, '#/settings/about');
  await sleep(200);
  await shot(page, OUT, '27-settings-about');
  // tenda di privacy
  await go(page, '#/');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(200);
  await shot(page, OUT, '28-curtain');
  const covered = await page.locator('.curtain').count();
  console.log('curtain shown:', covered);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(200);
  console.log('curtain after visible:', await page.locator('.curtain').count());

  // ospite
  const guest = await newClient(browser, stack.url, { name: 'guest' });
  all.push(guest);
  await guest.page.waitForSelector('.splash');
  await guest.page.locator('.switch').click();
  await guest.page.getByRole('button', { name: 'Continua' }).click();
  await guest.page.getByRole('radio', { name: 'Ospite' }).click();
  await guest.page.getByRole('button', { name: 'Entra come ospite' }).click();
  await guest.page.waitForSelector('.token-grid');
  await sleep(300);
  await shot(guest.page, OUT, '29-guest-token');
  console.log(all.map((c) => `${c.name}: ${JSON.stringify(c.problems)}`).join('\n'));
} finally {
  await browser.close();
  await stack.stop();
}
