import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { KeyedLimiter, SessionLimiter } from '../src/ratelimit.js';
import { startServer, TestClient } from './helpers.js';

const PAYLOAD = Buffer.from('x').toString('base64');

describe('token bucket', () => {
  it('consuma i token fino a esaurimento', () => {
    const limiter = new SessionLimiter({ capacity: 3, refillPerSec: 0 }, 0);
    assert.equal(limiter.allow(0), true);
    assert.equal(limiter.allow(0), true);
    assert.equal(limiter.allow(0), true);
    assert.equal(limiter.allow(0), false);
  });

  it('ricarica nel tempo senza superare la capacità', () => {
    const limiter = new SessionLimiter({ capacity: 2, refillPerSec: 1 }, 0);
    assert.equal(limiter.allow(0), true);
    assert.equal(limiter.allow(0), true);
    assert.equal(limiter.allow(0), false);

    // Dopo un secondo torna disponibile esattamente un token.
    assert.equal(limiter.allow(1000), true);
    assert.equal(limiter.allow(1000), false);

    // Dopo un tempo lungo il bucket è pieno, non oltre.
    assert.equal(limiter.allow(1_000_000), true);
    assert.equal(limiter.allow(1_000_000), true);
    assert.equal(limiter.allow(1_000_000), false);
  });

  it('mantiene bucket indipendenti per chiave', () => {
    const limiter = new KeyedLimiter({ capacity: 1, refillPerSec: 0 });
    assert.equal(limiter.allow('a', 0), true);
    assert.equal(limiter.allow('a', 0), false);
    assert.equal(limiter.allow('b', 0), true);
  });

  it('libera i bucket inattivi e pieni, per non crescere senza limite', () => {
    const limiter = new KeyedLimiter({ capacity: 2, refillPerSec: 10 }, 1000);
    limiter.allow('a', 0);
    limiter.allow('b', 0);
    assert.equal(limiter.size, 2);

    // A t=10s i bucket si sono ricaricati completamente e sono inattivi.
    assert.equal(limiter.sweep(10_000), 2);
    assert.equal(limiter.size, 0);
  });

  it('libera anche i bucket che non si ricaricano mai, dopo un tempo lungo', () => {
    const limiter = new KeyedLimiter({ capacity: 2, refillPerSec: 0 }, 1000, 5000);
    limiter.allow('a', 0);
    assert.equal(limiter.sweep(2000), 0); // inattivo ma non ancora "stale"
    assert.equal(limiter.sweep(6000), 1); // oltre la soglia dura
    assert.equal(limiter.size, 0);
  });
});

describe('rate limiting sul protocollo', () => {
  it('limita i RELAY oltre la soglia della sessione', async () => {
    const srv = await startServer({
      ANONYMX_RELAY_BURST: '3',
      ANONYMX_RELAY_REFILL_PER_SEC: '0',
    });

    const alice = new TestClient();
    const bob = new TestClient();
    await alice.connect(srv.port);
    await bob.connect(srv.port);
    await alice.authenticate();
    await bob.authenticate();
    await alice.waitFor('AUTH_OK');
    await bob.waitFor('AUTH_OK');

    for (let i = 0; i < 3; i++) {
      alice.send({ t: 'RELAY', to: bob.identity.fingerprint, payload: PAYLOAD });
    }
    await new Promise((r) => setTimeout(r, 150));

    alice.clearReceived();
    alice.send({ t: 'RELAY', to: bob.identity.fingerprint, payload: PAYLOAD });

    const err = await alice.waitFor('RELAY_ERR');
    assert.equal(err.code, 'RATE_LIMITED');

    // Il rate limit non deve buttare giù la connessione: chi supera la soglia
    // rallenta, non viene disconnesso. Disconnettere renderebbe banale un
    // attacco di negazione del servizio contro un utente specifico.
    assert.ok(alice.frames.every((f) => f.t !== 'BYE'));

    await alice.close();
    await bob.close();
    await srv.stop();
  });

  it('limita i tentativi di autenticazione per origine di rete', async () => {
    const srv = await startServer({
      ANONYMX_AUTH_BURST: '2',
      ANONYMX_AUTH_REFILL_PER_SEC: '0',
    });

    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const client = new TestClient();
      await client.connect(srv.port);
      await client.authenticate();
      const outcome = await Promise.race([
        client.waitFor('AUTH_OK').then((f) => f.t as string),
        client.waitFor('AUTH_ERR').then((f) => f.code as string),
      ]);
      outcomes.push(outcome);
      await client.close();
    }

    assert.deepEqual(outcomes, ['AUTH_OK', 'AUTH_OK', 'RATE_LIMITED']);

    await srv.stop();
  });
});
