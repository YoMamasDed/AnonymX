import fs from 'node:fs';
import { launch, newClient, startStack } from './stack.mjs';

const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const stack = await startStack();
const browser = await launch();
try {
  const a = await newClient(browser, stack.url, { name: 'alice' });
  const { page, problems } = a;
  await page.waitForSelector('.splash');
  await page.waitForSelector('.lang-chip');
  await page.screenshot({ path: `${OUT}/00-lingua.png` });
  await page.getByRole('button', { name: /Continua/ }).click();
  await page.waitForSelector('.splash .switch');
  await page.screenshot({ path: `${OUT}/01-disclaimer.png` });
  await page.getByRole('button', { name: 'Continua' }).isDisabled();
  await page.locator('.switch').first().click();
  await page.getByRole('button', { name: 'Continua' }).click();
  await page.waitForSelector('text=Accedi');
  await page.screenshot({ path: `${OUT}/02-login.png` });
  await page.getByRole('radio', { name: 'Crea account' }).click();
  await page.screenshot({ path: `${OUT}/03-create.png` });
  await page.getByRole('radio', { name: 'Ospite' }).click();
  await page.screenshot({ path: `${OUT}/04-guest.png` });
  console.log('problems:', problems);
} finally {
  await browser.close();
  await stack.stop();
}
