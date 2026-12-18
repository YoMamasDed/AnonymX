/**
 * Difese contro l'abuso: tetto di connessioni, origine dietro proxy, allowlist
 * degli Origin, timeout di chi non si autentica.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sleep, startServer, TestClient } from './helpers.js';

describe('tetto di connessioni per origine', () => {
  it('chiude le connessioni oltre il tetto e libera il posto quando una si chiude', async () => {
    const srv = await startServer({ ANONYMX_MAX_CONN_PER_ORIGIN: '2' });

    const a = new TestClient();
    const b = new TestClient();
    const c = new TestClient();
    await a.connect(srv.port);
    await b.connect(srv.port);
    await c.connect(srv.port);

    assert.equal(await c.waitForClose(), 1013);
    await a.waitFor('HELLO');
    await b.waitFor('HELLO');

    await a.close();
    await sleep(100);

    const d = new TestClient();
    await d.connect(srv.port);
    await d.waitFor('HELLO');

    await b.close();
    await d.close();
    await srv.stop();
  });
});

describe('origine di rete dietro un reverse proxy', () => {
  it('con trustProxy usa l\'ultimo hop di X-Forwarded-For', async () => {
    const srv = await startServer({
      ANONYMX_TRUST_PROXY: 'true',
      ANONYMX_MAX_CONN_PER_ORIGIN: '1',
    });

    const a = new TestClient();
    const b = new TestClient();
    const c = new TestClient();
    await a.connect(srv.port, { headers: { 'X-Forwarded-For': '203.0.113.1' } });
    await b.connect(srv.port, { headers: { 'X-Forwarded-For': '203.0.113.2' } });
    await a.waitFor('HELLO');
    await b.waitFor('HELLO'); // origine diversa: ha il suo posto

    // Un client può scrivere quello che vuole nei primi valori: conta solo
    // l'ultimo, aggiunto dal proxy. Questo condivide l'origine di `a`.
    await c.connect(srv.port, { headers: { 'X-Forwarded-For': '198.51.100.9, 203.0.113.1' } });
    assert.equal(await c.waitForClose(), 1013);

    await a.close();
    await b.close();
    await srv.stop();
  });

  it('senza trustProxy ignora X-Forwarded-For (altrimenti sarebbe falsificabile)', async () => {
    const srv = await startServer({ ANONYMX_MAX_CONN_PER_ORIGIN: '1' });

    const a = new TestClient();
    const b = new TestClient();
    await a.connect(srv.port, { headers: { 'X-Forwarded-For': '203.0.113.1' } });
    await b.connect(srv.port, { headers: { 'X-Forwarded-For': '203.0.113.2' } });

    // Stessa origine reale (127.0.0.1): la seconda è oltre il tetto.
    assert.equal(await b.waitForClose(), 1013);

    await a.close();
    await srv.stop();
  });

  it('non scrive mai l\'indirizzo nei log', async () => {
    const srv = await startServer({
      ANONYMX_TRUST_PROXY: 'true',
      ANONYMX_MAX_CONN_PER_ORIGIN: '1',
    });
    const a = new TestClient();
    const b = new TestClient();
    await a.connect(srv.port, { headers: { 'X-Forwarded-For': '203.0.113.77' } });
    await b.connect(srv.port, { headers: { 'X-Forwarded-For': '203.0.113.77' } });
    await b.waitForClose();

    const joined = srv.lines.join('\n');
    assert.ok(!joined.includes('203.0.113.77'));
    assert.ok(!joined.includes('127.0.0.1:') || joined.includes('[ip]'));

    await a.close();
    await srv.stop();
  });
});

describe('allowlist degli Origin', () => {
  it('accetta solo gli Origin configurati', async () => {
    const srv = await startServer({ ANONYMX_ALLOWED_ORIGINS: 'https://app.example.test' });

    const ok = new TestClient();
    await ok.connect(srv.port, { origin: 'https://app.example.test' });
    await ok.waitFor('HELLO');

    const wrong = new TestClient();
    await assert.rejects(wrong.connect(srv.port, { origin: 'https://evil.example.test' }));

    const none = new TestClient();
    await assert.rejects(none.connect(srv.port));

    await ok.close();
    await srv.stop();
  });

  it('senza allowlist accetta qualunque Origin (e anche client nativi senza Origin)', async () => {
    const srv = await startServer();
    const a = new TestClient();
    await a.connect(srv.port, { origin: 'https://qualunque.example.test' });
    await a.waitFor('HELLO');
    const b = new TestClient();
    await b.connect(srv.port);
    await b.waitFor('HELLO');
    await a.close();
    await b.close();
    await srv.stop();
  });
});

describe('timeout di autenticazione', () => {
  it('chiude chi non si autentica entro la finestra del challenge', async () => {
    const srv = await startServer({ ANONYMX_CHALLENGE_TTL_SEC: '1' });

    const idle = new TestClient();
    await idle.connect(srv.port);
    await idle.waitFor('HELLO');

    const bye = await idle.waitFor('BYE', 3000);
    assert.equal(bye.reason, 'IDLE_TIMEOUT');
    await idle.waitForClose();

    await srv.stop();
  });

  it('non tocca le sessioni già autenticate', async () => {
    const srv = await startServer({ ANONYMX_CHALLENGE_TTL_SEC: '1' });

    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    await client.waitFor('AUTH_OK');

    await sleep(1600);
    client.send({ t: 'PING' });
    await client.waitFor('PONG');
    assert.ok(client.frames.every((f) => f.t !== 'BYE'));

    await client.close();
    await srv.stop();
  });
});
