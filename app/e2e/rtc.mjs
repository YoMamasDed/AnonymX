/**
 * Prova di `net/rtc.ts` in un Chromium vero, con un server TURN vero (coturn) su loopback.
 *
 *   node e2e/rtc.mjs
 *
 * Verifica: trasferimento di dati (contropressione, integrità), chiamata audio (byte che
 * passano davvero, microfono rilasciato, muto), e soprattutto che con la policy «relay» il
 * collegamento passi SOLO dal relay TURN. Serve `turnserver` installato.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { launch } from './stack.mjs';
import { INSTRUMENT, TURN_PORT, startTurn, turnCredentials } from './turn.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  const out = path.join(os.tmpdir(), `ax-rtc-${process.pid}`);
  fs.mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [path.join(here, 'rtc-harness.ts')],
    bundle: true,
    format: 'iife',
    outfile: path.join(out, 'harness.js'),
    target: 'chrome120',
    logLevel: 'warning',
  });
  const html = '<!doctype html><meta charset="utf-8"><title>rtc</title><script src="/harness.js"></script>';
  const web = http.createServer((req, res) => {
    if (req.url === '/harness.js') {
      res.setHeader('content-type', 'text/javascript');
      res.end(fs.readFileSync(path.join(out, 'harness.js')));
    } else {
      res.setHeader('content-type', 'text/html');
      res.end(html);
    }
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${web.address().port}/`;

  const turn = await startTurn();
  const browser = await launch([
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    // Solo per la prova: sulla stessa macchina gli indirizzi diretti non passino da mDNS.
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ]);
  const problems = [];
  try {
    const context = await browser.newContext();
    await context.grantPermissions(['microphone'], { origin: url.replace(/\/$/, '') });
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`console.error: ${m.text()}`);
    });
    await page.addInitScript(INSTRUMENT);
    await page.goto(url);
    await page.waitForFunction(() => window.__h);

    const relay = () => {
      const c = turnCredentials();
      return { policy: 'relay', servers: [{ urls: [`turn:127.0.0.1:${TURN_PORT}?transport=udp`], ...c }] };
    };
    const reset = () => page.evaluate(() => {
      window.__pcs.length = 0;
      window.__streams.length = 0;
    });

    // ── 1. Trasferimento dati attraverso il relay (policy «relay») ──
    await reset();
    const t = await page.evaluate((cfg) => window.__h.transfer(cfg, 3 * 1024 * 1024 + 123), relay());
    console.log('   trasferimento relay:', JSON.stringify({ gatherMs: Math.round(t.gatherMs), transferMs: Math.round(t.transferMs), sdpChars: t.sdpChars, pair: t.pair }));
    check('relay/dati: contenuto identico (3 MiB)', t.same);
    check('relay/dati: SDP accettati dai controlli del dominio', t.problems.every((p) => p === null), JSON.stringify(t.problems));
    check('relay/dati: nell\'offerta ci sono SOLO candidati relay', t.offerTypes.length > 0 && t.offerTypes.every((x) => x === 'relay'), t.offerTypes.join(','));
    check('relay/dati: nella risposta ci sono SOLO candidati relay', t.answerTypes.length > 0 && t.answerTypes.every((x) => x === 'relay'), t.answerTypes.join(','));
    check('relay/dati: il browser ha ricevuto iceTransportPolicy=relay', t.policies.length === 2 && t.policies.every((p) => p === 'relay'), t.policies.join(','));
    check('relay/dati: la coppia scelta è relay↔relay', t.pair?.local === 'relay' && t.pair?.remote === 'relay', JSON.stringify(t.pair));

    // ── 2. Chiamata audio attraverso il relay ──
    await reset();
    const c = await page.evaluate((cfg) => window.__h.call(cfg, 2500), relay());
    console.log('   chiamata relay:', JSON.stringify({ inbound: c.inbound, outbound: c.outbound, pair: c.pair }));
    check('relay/audio: SDP accettati dai controlli del dominio', c.problems.every((p) => p === null), JSON.stringify(c.problems));
    check('relay/audio: solo candidati relay nell\'offerta', c.offerTypes.length > 0 && c.offerTypes.every((x) => x === 'relay'), c.offerTypes.join(','));
    check('relay/audio: byte audio ricevuti e inviati', c.inbound > 2000 && c.outbound > 2000, `in=${c.inbound} out=${c.outbound}`);
    check('relay/audio: coppia scelta relay↔relay', c.pair?.local === 'relay' && c.pair?.remote === 'relay', JSON.stringify(c.pair));
    check('relay/audio: il flusso remoto è attivo e il gestore è stato chiamato', c.remoteLive && c.callbackFired);
    check('relay/audio: muto e riattivazione agiscono sulla traccia', c.mutedOk && c.unmutedOk);
    check('relay/audio: chiudendo il microfono viene rilasciato (tracce terminate)', c.micReleased);
    check('relay/audio: il gestore onClosed scatta alla chiusura', c.closedA);

    // ── 3. Collegamento diretto (policy «all»), come tra Amici Fidati ──
    await reset();
    const direct = await page.evaluate(() => window.__h.transfer({ policy: 'all', servers: [] }, 1024 * 1024));
    console.log('   trasferimento diretto:', JSON.stringify({ gatherMs: Math.round(direct.gatherMs), transferMs: Math.round(direct.transferMs), types: direct.offerTypes, pair: direct.pair }));
    check('diretto/dati: contenuto identico', direct.same);
    check('diretto/dati: candidati non relay (host)', direct.offerTypes.length > 0 && direct.offerTypes.every((x) => x === 'host'), direct.offerTypes.join(','));

    // ── 4. Errori del microfono → frasi chiare ──
    const mic = await page.evaluate(() => window.__h.micDenied());
    check('microfono: permesso negato → frase sul permesso', /permesso/.test(mic.NotAllowedError), mic.NotAllowedError);
    check('microfono: assente → frase sul dispositivo', /nessun microfono/i.test(mic.NotFoundError), mic.NotFoundError);
    check('microfono: occupato → frase sull\'uso da parte di altre app', /occupato/.test(mic.NotReadableError), mic.NotReadableError);
    check('microfono: errore sconosciuto → frase generica, senza dettagli tecnici', /Impossibile usare il microfono/.test(mic.SomethingElse), mic.SomethingElse);

    // ── 5. Sessione che non trova mai l'altro capo ──
    const never = await page.evaluate(() => window.__h.neverAnswered());
    check('timeout: il collegamento non riuscito fallisce nei tempi', never.error === 'timeout del collegamento' && never.waited < 2500, JSON.stringify(never));
    check('timeout: chiudere la sessione avvisa chi ascolta', never.closedBy === 'chiusa', JSON.stringify(never));

    check('nessun errore di pagina', problems.length === 0, problems.join(' | '));
  } finally {
    await browser.close();
    turn.stop();
    web.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} controlli superati`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
