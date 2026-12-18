/**
 * Abusi di risorse, emersi dalla revisione indipendente: client che non leggono, indirizzi IPv6 ruotati,
 * connessioni non autenticate, PING a raffica, verifiche di firma a volontà.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConfigError, loadConfig } from '../src/config.js';
import { networkOrigin } from '../src/origin.js';
import { sleep, startServer, TestClient } from './helpers.js';

describe('origine di rete normalizzata', () => {
  it('riduce gli IPv6 al prefisso /64, qualunque sia la scrittura', () => {
    const a = networkOrigin('2001:db8:1:2::1');
    assert.equal(a, '2001:db8:1:2::/64');
    assert.equal(networkOrigin('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff'), a);
    assert.equal(networkOrigin('2001:db8:1:2:abcd::9'), a);
    assert.notEqual(networkOrigin('2001:db8:1:3::1'), a);
    assert.equal(networkOrigin('fe80::1%eth0'), 'fe80:0:0:0::/64');
    assert.equal(networkOrigin('::1'), '0:0:0:0::/64');
    assert.equal(networkOrigin('::'), '0:0:0:0::/64');
  });

  it('lascia stare gli IPv4 e riporta a IPv4 quelli mappati in IPv6', () => {
    assert.equal(networkOrigin('203.0.113.7'), '203.0.113.7');
    assert.equal(networkOrigin('::ffff:203.0.113.7'), '203.0.113.7');
    assert.equal(networkOrigin('::FFFF:203.0.113.7'), '203.0.113.7');
    assert.equal(networkOrigin(''), '');
  });
});

describe('prefissi IPv6 e tetto globale', () => {
  it('più indirizzi dello stesso /64 contano come UNA origine (con trustProxy)', async () => {
    const srv = await startServer({ ANONYMX_TRUST_PROXY: 'true', ANONYMX_MAX_CONN_PER_ORIGIN: '1' });
    const a = new TestClient();
    const b = new TestClient();
    const c = new TestClient();
    await a.connect(srv.port, { headers: { 'X-Forwarded-For': '2001:db8:1:2::1' } });
    await a.waitFor('HELLO');
    await b.connect(srv.port, { headers: { 'X-Forwarded-For': '2001:db8:1:2:ffff:aaaa:bbbb:cccc' } });
    assert.equal(await b.waitForClose(), 1013); // stesso /64: oltre il tetto
    await c.connect(srv.port, { headers: { 'X-Forwarded-For': '2001:db8:1:3::1' } });
    await c.waitFor('HELLO'); // altro /64: ha il suo posto
    await a.close();
    await c.close();
    await srv.stop();
  });

  it('il tetto GLOBALE vale anche quando ogni origine è diversa', async () => {
    const srv = await startServer({ ANONYMX_TRUST_PROXY: 'true', ANONYMX_MAX_CONNECTIONS: '3', ANONYMX_MAX_CONN_PER_ORIGIN: '1000' });
    const kept: TestClient[] = [];
    for (let i = 1; i <= 3; i++) {
      const c = new TestClient();
      await c.connect(srv.port, { headers: { 'X-Forwarded-For': `203.0.113.${i}` } });
      await c.waitFor('HELLO');
      kept.push(c);
    }
    const extra = new TestClient();
    await extra.connect(srv.port, { headers: { 'X-Forwarded-For': '198.51.100.99' } });
    assert.equal(await extra.waitForClose(), 1013);
    // Liberato un posto, si può di nuovo.
    await kept[0]!.close();
    await sleep(100);
    const again = new TestClient();
    await again.connect(srv.port, { headers: { 'X-Forwarded-For': '198.51.100.98' } });
    await again.waitFor('HELLO');
    await again.close();
    for (const c of kept.slice(1)) await c.close();
    await srv.stop();
  });
});

describe('connessioni non autenticate e PING', () => {
  it('chiude chi manda troppi frame prima di autenticarsi', async () => {
    const srv = await startServer();
    const c = new TestClient();
    await c.connect(srv.port);
    await c.waitFor('HELLO');
    for (let i = 0; i < 8; i++) c.send({ t: 'PING' });
    const bye = await c.waitFor('BYE');
    assert.equal(bye.reason, 'PROTOCOL_ERROR');
    await c.waitForClose();
    await srv.stop();
  });

  it('un client onesto (AUTH e qualche PING) non è toccato', async () => {
    const srv = await startServer();
    const c = new TestClient();
    await c.connect(srv.port);
    await c.authenticate();
    await c.waitFor('AUTH_OK');
    for (let i = 0; i < 3; i++) {
      c.clearReceived();
      c.send({ t: 'PING' });
      await c.waitFor('PONG');
    }
    assert.equal(c.closeCode, null);
    await c.close();
    await srv.stop();
  });

  it('i PING a raffica da una sessione autenticata la fanno chiudere', async () => {
    const srv = await startServer();
    const c = new TestClient();
    await c.connect(srv.port);
    await c.authenticate();
    await c.waitFor('AUTH_OK');
    for (let i = 0; i < 40; i++) c.send({ t: 'PING' });
    const bye = await c.waitFor('BYE');
    assert.equal(bye.reason, 'PROTOCOL_ERROR');
    await c.waitForClose();
    await srv.stop();
  });
});

describe('verifiche di firma: tetto globale', () => {
  it('oltre il budget comune, anche da origini diverse, l\'AUTH viene rifiutata prima di verificare', async () => {
    const srv = await startServer({
      ANONYMX_TRUST_PROXY: 'true',
      ANONYMX_AUTH_GLOBAL_BURST: '3',
      ANONYMX_AUTH_GLOBAL_REFILL_PER_SEC: '1',
    });
    const outcomes: string[] = [];
    const clients: TestClient[] = [];
    for (let i = 1; i <= 6; i++) {
      const c = new TestClient();
      await c.connect(srv.port, { headers: { 'X-Forwarded-For': `203.0.113.${i}` } }); // ognuna con la sua origine
      await c.authenticate();
      clients.push(c);
    }
    for (const c of clients) {
      const frame = await Promise.race([c.waitFor('AUTH_OK').then(() => 'ok'), c.waitFor('AUTH_ERR').then((f) => f.code)]);
      outcomes.push(frame);
    }
    assert.equal(outcomes.filter((o) => o === 'ok').length, 3, outcomes.join(','));
    assert.equal(outcomes.filter((o) => o === 'RATE_LIMITED').length, 3, outcomes.join(','));
    for (const c of clients) await c.close();
    await srv.stop();
  });
});

describe('client che non legge', () => {
  it('viene troncato quando la coda supera la soglia, e il resto del server non ne risente', async () => {
    // Soglia bassa e limiti di inoltro alti: così il test finisce in fretta ma esercita il percorso vero.
    const srv = await startServer({
      ANONYMX_MAX_BUFFERED_BYTES: String(256 * 1024),
      ANONYMX_RELAY_BURST: '100000',
      ANONYMX_RELAY_REFILL_PER_SEC: '100000',
    });
    const sender = new TestClient();
    const sloth = new TestClient();
    const bystander = new TestClient();
    for (const c of [sender, sloth, bystander]) {
      await c.connect(srv.port);
      await c.authenticate();
      await c.waitFor('AUTH_OK');
    }
    assert.equal(srv.server.activeSessions, 3);

    sloth.pauseReading();
    const payload = Buffer.alloc(48 * 1024, 0x61).toString('base64'); // ~64 KiB di testo
    let sent = 0;
    while (srv.server.activeSessions === 3 && sent < 1500) {
      sender.send({ t: 'RELAY', to: sloth.identity.fingerprint, payload });
      sent++;
      if (sent % 10 === 0) await sleep(5);
    }
    const sentMiB = (sent * 64) / 1024;
    assert.equal(srv.server.activeSessions, 2, `la sessione lenta doveva essere troncata (inviati ${sentMiB.toFixed(0)} MiB)`);
    // Il tetto del kernel (buffer TCP) conta, ma non può essere "tutto": ben prima dei 96 MiB massimi del ciclo.
    assert.ok(sent < 1500, `troncata solo dopo ${sentMiB.toFixed(0)} MiB`);

    // Da quel momento le buste per lui vengono scartate in silenzio; chi non c'entra continua a lavorare.
    sender.clearReceived();
    sender.send({ t: 'RELAY', to: sloth.identity.fingerprint, payload: 'AAAA' });
    await sleep(150);
    assert.ok(sender.frames.every((f) => f.t !== 'RELAY_ERR'), 'nessun esito per un destinatario troncato');
    sender.clearReceived();
    sender.send({ t: 'RELAY', to: bystander.identity.fingerprint, payload: 'AAAA' });
    await bystander.waitFor('DELIVER');
    bystander.clearReceived();
    bystander.send({ t: 'PING' });
    await bystander.waitFor('PONG');

    for (const c of [sender, bystander]) await c.close();
    await srv.stop();
  });
});

describe('configurazione dei nuovi limiti', () => {
  const dev = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ NODE_ENV: 'development', ...extra }) as NodeJS.ProcessEnv;

  it('ha default prudenti e rifiuta valori incoerenti', () => {
    const c = loadConfig(dev());
    assert.equal(c.maxConnections, 20_000);
    assert.equal(c.maxBufferedBytes, 1024 * 1024);
    assert.equal(c.maxPreAuthFrames, 4);
    assert.ok(c.authGlobalBurst >= 1 && c.authGlobalRefillPerSec >= 1);
    assert.throws(() => loadConfig(dev({ ANONYMX_MAX_CONNECTIONS: '0' })), ConfigError);
    assert.throws(() => loadConfig(dev({ ANONYMX_MAX_PREAUTH_FRAMES: '0' })), ConfigError);
    assert.throws(() => loadConfig(dev({ ANONYMX_AUTH_GLOBAL_BURST: '0' })), ConfigError);
    // Una soglia più piccola di due frame trasformerebbe ogni inoltro normale in «client lento».
    assert.throws(() => loadConfig(dev({ ANONYMX_MAX_BUFFERED_BYTES: '1000' })), ConfigError);
  });
});
