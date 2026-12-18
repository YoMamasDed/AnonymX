import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { sleep, startServer, TestClient, TestIdentity, type StartedServer } from './helpers.js';

const PAYLOAD = Buffer.from('busta cifrata finta').toString('base64');

describe('instradamento delle buste', () => {
  let srv: StartedServer;

  before(async () => {
    srv = await startServer();
  });

  after(async () => {
    await srv.stop();
  });

  async function pair(): Promise<[TestClient, TestClient]> {
    const alice = new TestClient();
    const bob = new TestClient();
    await alice.connect(srv.port);
    await bob.connect(srv.port);
    await alice.authenticate();
    await bob.authenticate();
    await alice.waitFor('AUTH_OK');
    await bob.waitFor('AUTH_OK');
    return [alice, bob];
  }

  it('consegna una busta tra due sessioni autenticate', async () => {
    const [alice, bob] = await pair();

    alice.send({ t: 'RELAY', to: bob.identity.fingerprint, payload: PAYLOAD });

    const delivered = await bob.waitFor('DELIVER');
    assert.equal(delivered.payload, PAYLOAD);

    await alice.close();
    await bob.close();
  });

  it('non rivela il mittente al livello di trasporto', async () => {
    const [alice, bob] = await pair();

    alice.send({ t: 'RELAY', to: bob.identity.fingerprint, payload: PAYLOAD });
    const delivered = await bob.waitFor('DELIVER');

    // Il frame DELIVER contiene SOLO il payload opaco. L'identità del mittente
    // viaggia dentro il payload, cifrata. Vedi ARCHITETTURA.md §3.3.
    assert.deepEqual(Object.keys(delivered).sort(), ['payload', 't']);
    assert.ok(!JSON.stringify(delivered).includes(alice.identity.fingerprint));

    await alice.close();
    await bob.close();
  });

  it('scarta in silenzio una busta per un destinatario non connesso, senza rivelarlo', async () => {
    const alice = new TestClient();
    await alice.connect(srv.port);
    await alice.authenticate();
    await alice.waitFor('AUTH_OK');
    alice.clearReceived();

    const ghost = new TestIdentity();
    alice.send({ t: 'RELAY', to: ghost.fingerprint, payload: PAYLOAD });
    await sleep(150);

    // Nessun esito: chi manda non può distinguere un destinatario offline da uno online.
    assert.ok(alice.frames.every((f) => f.t !== 'RELAY_ERR'), 'nessun errore per un invio non consegnabile');
    // La sessione resta viva e utilizzabile.
    alice.send({ t: 'PING' });
    await alice.waitFor('PONG');

    await alice.close();
  });

  it("rifiuta RELAY prima dell'autenticazione", async () => {
    const client = new TestClient();
    const target = new TestIdentity();
    await client.connect(srv.port);
    await client.waitFor('HELLO');

    client.send({ t: 'RELAY', to: target.fingerprint, payload: PAYLOAD });

    const err = await client.waitFor('RELAY_ERR');
    assert.equal(err.code, 'NOT_AUTHENTICATED');

    await client.close();
  });

  it("scarta in silenzio l'auto-instradamento", async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    await client.waitFor('AUTH_OK');
    client.clearReceived();

    client.send({ t: 'RELAY', to: client.identity.fingerprint, payload: PAYLOAD });
    await sleep(150);

    assert.ok(client.frames.every((f) => f.t !== 'DELIVER'));
    assert.ok(client.frames.every((f) => f.t !== 'RELAY_ERR'));

    await client.close();
  });

  it('scarta un payload oltre il limite applicativo (64 KiB)', async () => {
    const [alice, bob] = await pair();

    // 68 KiB grezzi → ~90 KiB in base64: sopra il limite di payload (64 KiB)
    // ma sotto il limite di frame WebSocket (96 KiB). Il rifiuto deve quindi
    // arrivare dal NOSTRO parser, non dal cap di trasporto di ws — e deve
    // avvenire senza mai allocare il Buffer decodificato.
    const oversized = Buffer.alloc(68 * 1024, 0x41).toString('base64');
    assert.ok(oversized.length < 96 * 1024, 'il payload di test deve stare sotto il cap di frame');

    alice.send({ t: 'RELAY', to: bob.identity.fingerprint, payload: oversized });

    const bye = await alice.waitFor('BYE');
    assert.equal(bye.reason, 'PROTOCOL_ERROR');
    assert.ok(bob.frames.every((f) => f.t !== 'DELIVER'));

    await alice.close();
    await bob.close();
  });

  it('chiude il socket per un frame oltre il limite di trasporto (96 KiB)', async () => {
    // Difesa in profondità: prima ancora del parser applicativo, `ws` rifiuta
    // il frame e chiude con 1009 (Message Too Big).
    const alice = new TestClient();
    await alice.connect(srv.port);
    await alice.authenticate();
    await alice.waitFor('AUTH_OK');

    const closed = alice.waitForClose();
    alice.send({ t: 'RELAY', to: 'B'.repeat(43), payload: 'A'.repeat(200 * 1024) });

    assert.equal(await closed, 1009);
    await alice.close();
  });

  it('sostituisce la sessione precedente quando la stessa identità si riconnette', async () => {
    const identity = new TestIdentity();

    const first = new TestClient(identity);
    await first.connect(srv.port);
    await first.authenticate();
    await first.waitFor('AUTH_OK');

    const second = new TestClient(identity);
    await second.connect(srv.port);
    await second.authenticate();
    await second.waitFor('AUTH_OK');

    const bye = await first.waitFor('BYE');
    assert.equal(bye.reason, 'REPLACED');

    await first.close();
    await second.close();
  });

  it('libera il fingerprint quando la sessione si chiude', async () => {
    const [alice, bob] = await pair();

    const bobFingerprint = bob.identity.fingerprint;
    await bob.close();
    await new Promise((r) => setTimeout(r, 100));

    alice.clearReceived();
    alice.send({ t: 'RELAY', to: bobFingerprint, payload: PAYLOAD });
    await sleep(150);
    assert.ok(alice.frames.every((f) => f.t !== 'RELAY_ERR'), 'la sessione chiusa non deve produrre errori');
    assert.ok(alice.frames.every((f) => f.t !== 'DELIVER'));

    await alice.close();
  });
  it('restituisce il cid negli errori che dipendono dal mittente (rate limit)', async () => {
    const limited = await startServer({ ANONYMX_RELAY_BURST: '1', ANONYMX_RELAY_REFILL_PER_SEC: '0' });
    const alice = new TestClient();
    await alice.connect(limited.port);
    await alice.authenticate();
    await alice.waitFor('AUTH_OK');
    alice.clearReceived();

    const ghost = new TestIdentity();
    alice.send({ t: 'RELAY', to: ghost.fingerprint, payload: PAYLOAD, cid: 'invio-1_A' });
    alice.send({ t: 'RELAY', to: ghost.fingerprint, payload: PAYLOAD, cid: 'invio-2_B' });

    const err = await alice.waitFor('RELAY_ERR');
    assert.deepEqual(err, { t: 'RELAY_ERR', code: 'RATE_LIMITED', cid: 'invio-2_B' });

    await alice.close();
    await limited.stop();
  });

  it('chiude la sessione se il cid è malformato', async () => {
    const alice = new TestClient();
    await alice.connect(srv.port);
    await alice.authenticate();
    await alice.waitFor('AUTH_OK');

    alice.send({ t: 'RELAY', to: new TestIdentity().fingerprint, payload: PAYLOAD, cid: 'ha spazi!' });
    assert.ok((await alice.waitForClose()) > 0);
  });
});
