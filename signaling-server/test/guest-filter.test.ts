import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { startServer, TestClient, TestIdentity, type StartedServer } from './helpers.js';

const PAYLOAD = Buffer.from('testo semplice').toString('base64');

describe('filtro anti-guest', () => {
  let srv: StartedServer;

  before(async () => {
    srv = await startServer();
  });

  after(async () => {
    await srv.stop();
  });

  it('consegna da guest a utente che accetta i guest', async () => {
    const guest = new TestClient();
    const standard = new TestClient();
    await guest.connect(srv.port);
    await standard.connect(srv.port);
    await guest.authenticate({ kind: 'guest' });
    await standard.authenticate({ kind: 'standard', acceptsGuests: true });
    await guest.waitFor('AUTH_OK');
    await standard.waitFor('AUTH_OK');

    guest.send({ t: 'RELAY', to: standard.identity.fingerprint, payload: PAYLOAD });

    const delivered = await standard.waitFor('DELIVER');
    assert.equal(delivered.payload, PAYLOAD);

    await guest.close();
    await standard.close();
  });

  it('blocca la consegna da guest a utente che li rifiuta', async () => {
    const guest = new TestClient();
    const standard = new TestClient();
    await guest.connect(srv.port);
    await standard.connect(srv.port);
    await guest.authenticate({ kind: 'guest' });
    await standard.authenticate({ kind: 'standard', acceptsGuests: false });
    await guest.waitFor('AUTH_OK');
    await standard.waitFor('AUTH_OK');

    guest.clearReceived();
    guest.send({ t: 'RELAY', to: standard.identity.fingerprint, payload: PAYLOAD });
    await new Promise((r) => setTimeout(r, 150));

    assert.ok(standard.frames.every((f) => f.t !== 'DELIVER'));
    // Nessun errore: il guest non scopre di essere stato filtrato.
    assert.ok(guest.frames.every((f) => f.t !== 'RELAY_ERR'));

    await guest.close();
    await standard.close();
  });

  it('lascia passare gli utenti standard verso chi rifiuta i guest', async () => {
    const sender = new TestClient();
    const receiver = new TestClient();
    await sender.connect(srv.port);
    await receiver.connect(srv.port);
    await sender.authenticate({ kind: 'standard' });
    await receiver.authenticate({ kind: 'standard', acceptsGuests: false });
    await sender.waitFor('AUTH_OK');
    await receiver.waitFor('AUTH_OK');

    sender.send({ t: 'RELAY', to: receiver.identity.fingerprint, payload: PAYLOAD });

    const delivered = await receiver.waitFor('DELIVER');
    assert.equal(delivered.payload, PAYLOAD);

    await sender.close();
    await receiver.close();
  });

  it('lega il flag acceptsGuests alla firma: non è modificabile senza la chiave', async () => {
    // Il client firma un blob che include acceptsGuests. Dichiarare un valore
    // diverso da quello firmato invalida la firma. Impedisce a un intermediario
    // di alterare la policy di instradamento di un utente.
    const client = new TestClient();
    await client.connect(srv.port);

    const hello = await client.waitFor('HELLO');
    const frame = client.makeAuthFrame(hello.challenge, { acceptsGuests: false }); // firmato con false
    client.send({ ...frame, acceptsGuests: true }); // dichiarato true

    const err = await client.waitFor('AUTH_ERR');
    assert.equal(err.code, 'BAD_SIGNATURE');

    await client.close();
  });

  it('non risponde né a un guest bloccato né a un destinatario offline né a uno online che non risponde', async () => {
    // Proprietà anti-oracolo: qualunque risposta (o differenza di tempo)
    // permetterebbe di sondare il server per sapere chi è online e chi ha il
    // filtro attivo. Vedi ARCHITETTURA.md §10.3.
    const guest = new TestClient();
    const blocker = new TestClient();
    const accepter = new TestClient();
    for (const c of [guest, blocker, accepter]) await c.connect(srv.port);
    await guest.authenticate({ kind: 'guest' });
    await blocker.authenticate({ kind: 'standard', acceptsGuests: false });
    await accepter.authenticate({ kind: 'standard', acceptsGuests: true });
    for (const c of [guest, blocker, accepter]) await c.waitFor('AUTH_OK');

    const ghost = new TestIdentity();
    guest.clearReceived();
    // 1. guest bloccato  2. fingerprint mai esistito  3. utente online che accetta
    for (const to of [blocker.identity.fingerprint, ghost.fingerprint, accepter.identity.fingerprint]) {
      guest.send({ t: 'RELAY', to, payload: PAYLOAD });
    }
    // Il terzo viene consegnato (è online e accetta i guest)…
    await accepter.waitFor('DELIVER');
    await new Promise((r) => setTimeout(r, 150));
    // …ma il guest non riceve alcun esito per nessuno dei tre.
    assert.ok(guest.frames.every((f) => f.t !== 'RELAY_ERR'));

    await guest.close();
    await blocker.close();
    await accepter.close();
  });
});
