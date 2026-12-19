export const PASSWORD = 'una frase lunga e unica 2026';

export async function acceptDisclaimer(page) {
  await page.waitForSelector('.splash');
  if (await page.locator('.lang-chip').count()) {
    const italian = page.locator('.lang-chip', { hasText: 'Italiano' });
    if (await italian.count()) await italian.first().click();
    await page.getByRole('button', { name: /Continua/ }).click();
    await page.waitForSelector('.switch');
  }
  if (await page.getByRole('button', { name: 'Continua' }).count()) {
    await page.locator('.switch').first().click();
    await page.getByRole('button', { name: 'Continua' }).click();
  }
}

export async function createAccount(page, { username, displayName, password = PASSWORD }) {
  await acceptDisclaimer(page);
  await page.getByRole('radio', { name: 'Crea account' }).click();
  await page.getByLabel('Nome utente').fill(username);
  await page.getByLabel('Nome visibile').fill(displayName);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Ripeti la password').fill(password);
  await page.getByRole('switch', { name: 'Ho capito, ricorderò la password' }).click();
  await page.getByRole('button', { name: 'Crea account' }).last().click();
  await page.waitForSelector('.shell', { timeout: 60_000 });
}

export async function enterGuest(page) {
  await acceptDisclaimer(page);
  await page.getByRole('radio', { name: 'Ospite' }).click();
  await page.getByRole('button', { name: 'Entra come ospite' }).click();
  await page.waitForSelector('.token-grid', { timeout: 30_000 });
  const token = (await page.locator('.token-grid').innerText()).replace(/\s+/g, '');
  await page.locator('.modal .switch').click();
  await page.getByRole('button', { name: "L'ho salvato" }).click();
  await page.waitForSelector('.shell');
  return token;
}

export async function go(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

export async function myUserId(page) {
  await page.getByRole('button', { name: 'Aggiungi un contatto' }).click();
  await page.waitForSelector('.userid');
  const id = (await page.locator('.userid').first().innerText()).trim();
  return id;
}

export async function sendRequest(page, userId, text) {
  await page.getByRole('button', { name: 'Aggiungi un contatto' }).click();
  await page.getByLabel(/ID o link d'invito della persona/).fill(userId);
  if (text) await page.getByLabel(/Messaggio di presentazione/).fill(text);
  await page.getByRole('button', { name: 'Invia richiesta' }).click();
  await page.waitForSelector('.page-inner');
}

export async function openRequests(page) {
  await page.getByRole('button', { name: /Richieste di contatto/ }).click();
}

export async function sendChat(page, text) {
  const box = page.getByLabel('Messaggio', { exact: true });
  await box.fill(text);
  await page.getByRole('button', { name: 'Invia' }).click();
}

export async function shot(page, dir, name, options = {}) {
  await page.screenshot({ path: `${dir}/${name}.png`, ...options });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
