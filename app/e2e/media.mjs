/**
 * Prova completa nel browser: due utenti con l'app VERA (build in dist/), server di segnalazione
 * REALE e server TURN REALE (coturn) su loopback. Microfono finto di Chromium.
 *
 *   node e2e/media.mjs [cartella-schermate]
 *
 * Copre: foto, nota vocale, video, file (livello Amico Fidato), chiamata vocale, rifiuto, e —
 * soprattutto — che tra Amici tutto passi dal relay TURN e tra Amici Fidati in modo diretto.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';

import { acceptDisclaimer, createAccount, myUserId, openRequests, sendRequest, shot, sleep } from './lib.mjs';
import { launch, newClient, startStack } from './stack.mjs';
import { INSTRUMENT, TURN_PORT, TURN_SECRET, startTurn } from './turn.mjs';

const OUT = process.argv[2] ?? null;
if (OUT) fs.mkdirSync(OUT, { recursive: true });
void acceptDisclaimer;

// VIEWPORT=390x844 node e2e/media.mjs  → stessa prova con le dimensioni di un telefono.
const [VW, VH] = (process.env.VIEWPORT ?? '1280x800').split('x').map(Number);
const MOBILE = VW < 700;
const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const snap = async (page, name) => {
  if (OUT) await shot(page, OUT, `${MOBILE ? 'm-' : ''}${name}`);
};

/** Controllo di accessibilità automatico (axe-core) sullo stato attuale della pagina. */
async function axeCheck(page, label) {
  await sleep(450); // lascia finire le animazioni di comparsa: a metà dissolvenza i colori sarebbero falsati
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    const out = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } });
    return out.violations.map((v) => ({ id: v.id, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')), summary: (v.nodes[0]?.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 260) }));
  });
  check(`accessibilità (axe): ${label}`, violations.length === 0, violations.map((v) => `${v.id}(${v.nodes}) ${v.targets.join(' | ')} — ${v.summary}`).join(' ;; '));
}

// ───────────── un PNG vero, senza dipendenze ─────────────

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng(w, h) {
  const row = w * 3 + 1;
  const raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * row + 1 + x * 3;
      raw[o] = Math.round((x * 255) / w);
      raw[o + 1] = Math.round((y * 255) / h);
      raw[o + 2] = Math.round(((x + y) * 255) / (w + h));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
const pseudo = (n, seed = 3) => {
  const out = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
};

// ───────────── azioni sull'interfaccia ─────────────

/** Sul telefono le schermate si sostituiscono a vicenda: per tornare all'elenco serve «Indietro». */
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

/** Dalla chat: apre la scheda del contatto, imposta il livello (e la verifica, se serve) e torna alla chat. */
async function setLevel(page, label) {
  await page.getByRole('button', { name: /Scheda del contatto/ }).first().click();
  await page.getByRole('radio', { name: label, exact: true }).waitFor();
  if (label === 'Amico Fidato') {
    const sw = page.getByRole('switch', { name: 'Ho confrontato il numero' });
    if ((await sw.getAttribute('aria-checked')) !== 'true') await sw.click();
    await page.waitForFunction(() => document.querySelector('[role=radio]:not([disabled])[aria-checked]') !== null);
  }
  await page.getByRole('radio', { name: label, exact: true }).click();
  await page.waitForFunction((l) => [...document.querySelectorAll('[role=radio]')].some((r) => r.textContent === l && r.getAttribute('aria-checked') === 'true'), label);
  await page.getByRole('button', { name: 'Indietro' }).click();
  await page.waitForSelector('.chat');
}

const pcStats = (page) =>
  page.evaluate(async () => {
    let inbound = 0;
    let outbound = 0;
    const pairs = [];
    const policies = [];
    for (const pc of window.__pcs) {
      try {
        policies.push(pc.getConfiguration().iceTransportPolicy);
      } catch {
        // chiusa
      }
      if (pc.connectionState === 'closed') continue;
      const report = await pc.getStats();
      const byId = new Map();
      report.forEach((s) => byId.set(s.id, s));
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'audio') inbound += s.bytesReceived;
        if (s.type === 'outbound-rtp' && s.kind === 'audio') outbound += s.bytesSent;
        if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
          pairs.push([byId.get(s.localCandidateId)?.candidateType, byId.get(s.remoteCandidateId)?.candidateType]);
        }
      });
    }
    return { inbound, outbound, pairs, policies };
  });

const resetPcs = (page) =>
  page.evaluate(() => {
    window.__pcs.length = 0;
    window.__streams.length = 0;
  });

const micReleased = (page) => page.evaluate(() => window.__streams.length > 0 && window.__streams.every((s) => s.getTracks().every((t) => t.readyState === 'ended')));
const sysLines = (page) => page.locator('.sys-msg').allInnerTexts();

async function callCycle(from, to, label, { hangupBy = 'to', holdMs = 3000, expectPair }) {
  await resetPcs(from.page);
  await resetPcs(to.page);
  await from.page.getByRole('button', { name: 'Chiamata vocale', exact: true }).click();
  const incoming = to.page.getByRole('dialog', { name: 'Chiamata in arrivo' });
  await incoming.waitFor({ timeout: 20_000 });
  check(`${label}: la chiamata in arrivo mostra come viaggia l'audio`, /server di inoltro|collegamento diretto/i.test(await incoming.innerText()));
  await snap(to.page, `call-incoming-${label}`);
  await axeCheck(to.page, `chiamata in arrivo (${label})`);
  await incoming.getByRole('button', { name: 'Rispondi' }).click();
  await to.page.locator('.call-bar .call-timer').waitFor({ timeout: 25_000 });
  await from.page.locator('.call-bar .call-timer').waitFor({ timeout: 25_000 });
  await sleep(holdMs);
  const a = await pcStats(from.page);
  const b = await pcStats(to.page);
  console.log(`   ${label}: chiamante in=${a.inbound} out=${a.outbound} coppie=${JSON.stringify(a.pairs)} | chiamato in=${b.inbound} out=${b.outbound} coppie=${JSON.stringify(b.pairs)}`);
  check(`${label}: l'audio passa davvero nei due versi`, a.inbound > 1500 && a.outbound > 1500 && b.inbound > 1500 && b.outbound > 1500);
  check(`${label}: tipo di collegamento ${expectPair}`, expectPair === 'relay' ? [a, b].every((s) => s.pairs.length > 0 && s.pairs.every(([l, r]) => l === 'relay' && r === 'relay')) : [a, b].every((s) => s.pairs.length > 0 && s.pairs.every(([l, r]) => l !== 'relay' && r !== 'relay')), JSON.stringify([a.pairs, b.pairs]));
  check(`${label}: policy ICE del browser = ${expectPair === 'relay' ? 'relay' : 'all'}`, [a, b].every((s) => s.policies.length > 0 && s.policies.every((p) => p === (expectPair === 'relay' ? 'relay' : 'all'))), JSON.stringify([a.policies, b.policies]));

  // Muto
  const mute = from.page.getByRole('button', { name: 'Spegni il microfono' });
  await mute.click();
  await from.page.getByRole('button', { name: 'Riattiva il microfono' }).waitFor();
  check(`${label}: il muto si vede nella barra`, /microfono spento/.test(await from.page.locator('.call-state').innerText()));
  await snap(from.page, `call-active-${label}`);
  await axeCheck(from.page, `chiamata in corso, microfono spento (${label})`);
  await from.page.getByRole('button', { name: 'Riattiva il microfono' }).click();

  const hanger = hangupBy === 'to' ? to : from;
  await hanger.page.getByRole('button', { name: 'Termina la chiamata' }).click();
  await from.page.locator('.call-bar').waitFor({ state: 'detached', timeout: 15_000 });
  await to.page.locator('.call-bar').waitFor({ state: 'detached', timeout: 15_000 });
  await from.page.locator('.sys-msg', { hasText: /^Chiamata vocale · \d+:\d{2}$/ }).first().waitFor({ timeout: 10_000 });
  await to.page.locator('.sys-msg', { hasText: /^Chiamata vocale · \d+:\d{2}$/ }).first().waitFor({ timeout: 10_000 });
  check(`${label}: a fine chiamata entrambi hanno la riga con la durata`, true);
  await sleep(300);
  check(`${label}: il microfono viene rilasciato da entrambi`, (await micReleased(from.page)) && (await micReleased(to.page)));
}

const stack = await startStack({
  signalingEnv: {
    ANONYMX_TURN_SECRET: TURN_SECRET,
    ANONYMX_TURN_URIS: `turn:127.0.0.1:${TURN_PORT}?transport=udp`,
    ANONYMX_TURN_TTL_SEC: '3600',
  },
});
const turn = await startTurn();
const browser = await launch(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns']);
const clients = [];
try {
  const opts = { initScripts: [INSTRUMENT], viewport: { width: VW, height: VH }, contextOptions: { permissions: ['microphone'], acceptDownloads: true } };
  const alice = await newClient(browser, stack.url, { name: 'alice', ...opts });
  const bob = await newClient(browser, stack.url, { name: 'bob', ...opts });
  clients.push(alice, bob);
  await Promise.all([createAccount(alice.page, { username: 'alice', displayName: 'Alice Rossi' }), createAccount(bob.page, { username: 'bob', displayName: 'Bob Bianchi' })]);
  await befriend(alice, bob);
  await setLevel(alice.page, 'Amico');
  await setLevel(bob.page, 'Amico');
  await alice.page.getByRole('button', { name: 'Chiamata vocale', exact: true }).waitFor({ timeout: 15_000 });
  check('livello Amico impostato da entrambi: il pulsante di chiamata è attivo', await alice.page.getByRole('button', { name: 'Chiamata vocale', exact: true }).isEnabled());

  // ───────────── foto ─────────────
  await alice.page.locator('input[type=file][accept*="image/jpeg"]').setInputFiles({ name: 'gita.png', mimeType: 'image/png', buffer: makePng(800, 600) });
  await alice.page.locator('.bubble-media img').first().waitFor({ timeout: 15_000 });
  await bob.page.locator('.bubble-media img').first().waitFor({ timeout: 30_000 });
  const dims = await bob.page.locator('.bubble-media img').first().evaluate((img) => [img.naturalWidth, img.naturalHeight]);
  check('foto: arriva a Bob da sola, decodificabile, con le dimensioni giuste', dims[0] === 800 && dims[1] === 600, JSON.stringify(dims));
  const p0 = await pcStats(bob.page);
  check('foto: il trasferimento tra Amici è passato con policy relay', p0.policies.length > 0 && p0.policies.every((p) => p === 'relay'), JSON.stringify(p0.policies));
  await snap(bob.page, 'photo-bob');
  await axeCheck(bob.page, 'foto ricevuta');
  await bob.page.locator('.media-img-btn').first().click();
  await bob.page.getByRole('dialog', { name: 'Foto' }).waitFor();
  check('foto: si apre a schermo intero', true);
  await axeCheck(bob.page, 'foto a schermo intero');
  await bob.page.getByRole('button', { name: 'Chiudi', exact: true }).last().click();

  // ───────────── nota vocale ─────────────
  await alice.page.getByRole('button', { name: 'Registra una nota vocale' }).click();
  await alice.page.getByRole('button', { name: 'Invia la nota vocale' }).waitFor();
  await snap(alice.page, 'recording-alice');
  await axeCheck(alice.page, 'registrazione in corso');
  await sleep(2600);
  await alice.page.getByRole('button', { name: 'Invia la nota vocale' }).click();
  await bob.page.locator('.voice-card .voice-play').first().waitFor({ timeout: 30_000 });
  await alice.page.locator('.voice-card .voice-play').first().waitFor({ timeout: 10_000 });
  check('nota vocale: arriva a Bob da sola e il microfono di Alice è stato rilasciato', await micReleased(alice.page));
  const label = await bob.page.locator('.voice-card .voice-time').first().innerText();
  check('nota vocale: la durata è mostrata', /^0:0[2-4]$/.test(label), label);
  await bob.page.getByRole('button', { name: 'Riproduci la nota vocale' }).click();
  await sleep(1200);
  const playing = await bob.page.locator('.voice-card audio').first().evaluate((a) => ({ paused: a.paused, t: a.currentTime }));
  check('nota vocale: si riproduce', !playing.paused && playing.t > 0.3, JSON.stringify(playing));
  await snap(bob.page, 'voice-bob');
  await axeCheck(bob.page, 'nota vocale in riproduzione');
  await bob.page.getByRole('button', { name: 'Metti in pausa la nota vocale' }).click();

  // ───────────── video (con avviso sui metadati) ─────────────
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), pseudo(20_000, 8)]);
  await alice.page.getByRole('button', { name: 'Allega', exact: true }).click();
  await snap(alice.page, 'attach-menu-friend');
  await axeCheck(alice.page, 'menu allegati');
  const fileItem = alice.page.getByRole('menuitem', { name: /^File/ });
  check('menu allegati: «File» è disattivo tra Amici e spiega perché', (await fileItem.getAttribute('aria-disabled')) === 'true' && /Amico Fidato/.test(await fileItem.innerText()));
  const chooser = alice.page.waitForEvent('filechooser');
  await alice.page.getByRole('menuitem', { name: /^Video/ }).click();
  await (await chooser).setFiles({ name: 'clip.webm', mimeType: 'video/webm', buffer: webm });
  await alice.page.getByRole('dialog', { name: /Inviare il video/ }).waitFor();
  check('video: prima di inviare avvisa che i metadati NON vengono tolti', /posizione GPS/.test(await alice.page.getByRole('dialog').innerText()));
  await axeCheck(alice.page, 'avviso sul video');
  await alice.page.getByRole('button', { name: 'Invia il video' }).click();
  await bob.page.locator('.video-card').first().waitFor({ timeout: 30_000 });
  await sleep(500);
  check('video: NON si scarica da solo (serve un tocco)', (await bob.page.locator('.video-card').first().innerText()).includes('Scarica'));
  await bob.page.locator('.video-card').getByRole('button', { name: /^Scarica/ }).click();
  await bob.page.locator('.video-card').getByRole('button', { name: 'Riproduci' }).waitFor({ timeout: 30_000 });
  check('video: dopo «Scarica» è pronto', true);
  await axeCheck(bob.page, 'video scaricato');

  // ───────────── chiamate tra Amici (relay) ─────────────
  await callCycle(alice, bob, 'amici', { hangupBy: 'to', expectPair: 'relay' });

  // Rifiuto
  await bob.page.getByRole('button', { name: 'Chiamata vocale', exact: true }).click();
  const dlg = alice.page.getByRole('dialog', { name: 'Chiamata in arrivo' });
  await dlg.waitFor({ timeout: 20_000 });
  await dlg.getByRole('button', { name: 'Rifiuta' }).click();
  await bob.page.locator('.sys-msg', { hasText: 'Chiamata rifiutata dal contatto' }).first().waitFor({ timeout: 15_000 });
  await alice.page.locator('.sys-msg', { hasText: /^Chiamata rifiutata$/ }).first().waitFor({ timeout: 15_000 });
  check('chiamata rifiutata: entrambi lo vedono nella chat', true);
  await bob.page.locator('.call-bar').waitFor({ state: 'detached', timeout: 5_000 });

  // ───────────── Amico Fidato: file e collegamento diretto ─────────────
  await setLevel(alice.page, 'Amico Fidato');
  await setLevel(bob.page, 'Amico Fidato');
  await alice.page.getByRole('button', { name: 'Allega', exact: true }).click();
  await sleep(400);
  const fileItem2 = alice.page.getByRole('menuitem', { name: /^File/ });
  await alice.page.waitForFunction(() => [...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.startsWith('File'))?.getAttribute('aria-disabled') === 'false', null, { timeout: 15_000 });
  check('menu allegati: «File» si attiva con l\'Amico Fidato', (await fileItem2.getAttribute('aria-disabled')) === 'false');
  const doc = pseudo(300_000, 11);
  const chooser2 = alice.page.waitForEvent('filechooser');
  await fileItem2.click();
  await (await chooser2).setFiles({ name: 'relazione.pdf', mimeType: 'application/pdf', buffer: doc });
  await bob.page.locator('.file-card', { hasText: 'relazione.pdf' }).waitFor({ timeout: 30_000 });
  await sleep(500);
  check('file: non si scarica da solo', (await bob.page.locator('.file-wrap', { hasText: 'relazione.pdf' }).innerText()).includes('Scarica'));
  await resetPcs(bob.page);
  await bob.page.locator('.file-wrap', { hasText: 'relazione.pdf' }).getByRole('button', { name: /^Scarica/ }).click();
  await bob.page.locator('.file-wrap', { hasText: 'relazione.pdf' }).getByRole('button', { name: 'Salva' }).waitFor({ timeout: 30_000 });
  const pf = await pcStats(bob.page);
  check('file: tra Amici Fidati il browser usa la policy «all» (collegamento diretto)', pf.policies.length > 0 && pf.policies.every((p) => p === 'all'), JSON.stringify(pf.policies));
  const [dl] = await Promise.all([bob.page.waitForEvent('download'), bob.page.locator('.file-wrap', { hasText: 'relazione.pdf' }).getByRole('button', { name: 'Salva' }).click()]);
  const saved = fs.readFileSync(await dl.path());
  check('file: il file salvato è identico (300 KB)', saved.equals(doc) && dl.suggestedFilename() === 'relazione.pdf', `${saved.length} byte, nome ${dl.suggestedFilename()}`);
  await snap(bob.page, 'file-bob');
  await axeCheck(bob.page, 'file ricevuto');

  // File eseguibile: avviso
  const chooser3 = alice.page.waitForEvent('filechooser');
  await alice.page.getByRole('button', { name: 'Allega', exact: true }).click();
  await alice.page.getByRole('menuitem', { name: /^File/ }).click();
  await (await chooser3).setFiles({ name: 'setup.exe', mimeType: 'application/octet-stream', buffer: pseudo(5000, 4) });
  await bob.page.locator('.file-wrap', { hasText: 'setup.exe' }).waitFor({ timeout: 30_000 });
  check('file eseguibile: compare l\'avviso sul tipo di file', /Attenzione/.test(await bob.page.locator('.file-wrap', { hasText: 'setup.exe' }).innerText()));
  check('file eseguibile: chi lo invia non vede l\'avviso (serve a chi riceve)', !/Attenzione/.test(await alice.page.locator('.file-wrap', { hasText: 'setup.exe' }).innerText()));
  await snap(bob.page, 'file-exe-bob');
  await axeCheck(bob.page, 'file eseguibile con avviso');

  // Chiamata diretta
  await callCycle(alice, bob, 'fidati', { hangupBy: 'from', expectPair: 'direct' });
  await snap(alice.page, 'chat-alice-final');
  await axeCheck(alice.page, 'chat del mittente a fine prova');

  for (const c of clients) check(`nessun errore o avviso in pagina (${c.name})`, c.problems.length === 0, c.problems.join(' | '));
} catch (e) {
  console.error(e);
  check('esecuzione senza eccezioni', false, String(e?.message ?? e));
  for (const c of clients) console.log(`problemi ${c.name}:`, c.problems);
  if (OUT) for (const c of clients) await c.page.screenshot({ path: `${OUT}/errore-${c.name}.png` }).catch(() => undefined);
} finally {
  await browser.close();
  turn.stop();
  await stack.stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} controlli superati`);
process.exit(failed.length === 0 ? 0 : 1);
