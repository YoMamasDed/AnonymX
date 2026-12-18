import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { startServer, TestClient, TestIdentity, type StartedServer } from './helpers.js';

describe('handshake e autenticazione', () => {
  let srv: StartedServer;

  before(async () => {
    srv = await startServer();
  });

  after(async () => {
    await srv.stop();
  });

  it('invia HELLO con un challenge da 32 byte appena connesso', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    const hello = await client.waitFor('HELLO');

    assert.equal(hello.ver, 2);
    assert.equal(Buffer.from(hello.challenge, 'base64url').length, 32);
    assert.ok(Math.abs(hello.serverTime - Date.now()) < 5000);

    await client.close();
  });

  it('emette un challenge diverso per ogni connessione', async () => {
    const a = new TestClient();
    const b = new TestClient();
    await a.connect(srv.port);
    await b.connect(srv.port);

    const helloA = await a.waitFor('HELLO');
    const helloB = await b.waitFor('HELLO');

    assert.notEqual(helloA.challenge, helloB.challenge);

    await a.close();
    await b.close();
  });

  it('accetta una firma valida', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();

    const ok = await client.waitFor('AUTH_OK');
    assert.ok(ok.sessionId.length > 0);

    await client.close();
  });

  it('rifiuta una firma prodotta con una chiave diversa', async () => {
    const client = new TestClient();
    const impostor = new TestIdentity();
    await client.connect(srv.port);

    const hello = await client.waitFor('HELLO');
    const frame = client.makeAuthFrame(hello.challenge);
    // Firma dell'impostore sullo stesso blob.
    const forged = new TestClient(impostor);
    forged.audience = client.audience;
    const forgedFrame = forged.makeAuthFrame(hello.challenge);
    client.send({ ...frame, sig: forgedFrame.sig });

    const err = await client.waitFor('AUTH_ERR');
    assert.equal(err.code, 'BAD_SIGNATURE');

    await client.close();
  });

  it('rifiuta un fingerprint che non deriva dalla chiave dichiarata', async () => {
    const client = new TestClient();
    const other = new TestIdentity();
    await client.connect(srv.port);

    const hello = await client.waitFor('HELLO');
    const frame = client.makeAuthFrame(hello.challenge);
    client.send({ ...frame, fp: other.fingerprint }); // fingerprint di qualcun altro

    const err = await client.waitFor('AUTH_ERR');
    assert.equal(err.code, 'BAD_FINGERPRINT');

    await client.close();
  });

  it('rifiuta il replay di una firma valida su una nuova connessione', async () => {
    const identity = new TestIdentity();

    const first = new TestClient(identity);
    await first.connect(srv.port);
    const hello = await first.waitFor('HELLO');
    const frame = first.makeAuthFrame(hello.challenge);
    first.send(frame);
    await first.waitFor('AUTH_OK');

    // Stessa firma su una connessione nuova: il challenge è diverso, deve fallire.
    const replay = new TestClient(identity);
    await replay.connect(srv.port);
    await replay.waitFor('HELLO');
    replay.send(frame);

    const err = await replay.waitFor('AUTH_ERR');
    assert.equal(err.code, 'BAD_SIGNATURE');

    await first.close();
    await replay.close();
  });

  it('chiude la connessione su frame malformato', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    await client.waitFor('HELLO');

    client.send('{ questo non è json valido');

    const bye = await client.waitFor('BYE');
    assert.equal(bye.reason, 'PROTOCOL_ERROR');

    await client.close();
  });

  it('chiude la connessione su frame AUTH senza audience', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    const hello = await client.waitFor('HELLO');
    const { aud: _aud, ...withoutAud } = client.makeAuthFrame(hello.challenge);
    client.send(withoutAud);

    const bye = await client.waitFor('BYE');
    assert.equal(bye.reason, 'PROTOCOL_ERROR');

    await client.close();
  });

  it('risponde PONG a PING', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    await client.waitFor('AUTH_OK');

    client.send({ t: 'PING' });
    await client.waitFor('PONG');

    await client.close();
  });

  it('non emette credenziali TURN se il segreto non è configurato', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    const ok = await client.waitFor('AUTH_OK');

    assert.equal(ok.turn, null);
    await client.close();
  });
});

describe('audience binding', () => {
  let srv: StartedServer;
  const AUDIENCE = 'wss://signal.example.test';

  before(async () => {
    srv = await startServer({ ANONYMX_AUDIENCE: AUDIENCE });
  });

  after(async () => {
    await srv.stop();
  });

  it('accetta un client che firma l\'audience corretta', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate({ aud: AUDIENCE });
    await client.waitFor('AUTH_OK');
    await client.close();
  });

  it('rifiuta un client che dichiara un\'audience diversa', async () => {
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate({ aud: 'wss://altro-server.example.test' });

    const err = await client.waitFor('AUTH_ERR');
    assert.equal(err.code, 'BAD_AUDIENCE');
    await client.close();
  });

  it('lega l\'audience alla firma: dichiararne una diversa da quella firmata fallisce', async () => {
    // Scenario: un server malevolo ottiene da un client una firma prodotta per
    // la SUA audience e prova a presentarla a questo server dichiarando
    // l'audience di questo server. La firma non copre quell'audience.
    const client = new TestClient();
    await client.connect(srv.port);
    const hello = await client.waitFor('HELLO');

    const signedForEvil = client.makeAuthFrame(hello.challenge, { aud: 'wss://evil.example.test' });
    client.send({ ...signedForEvil, aud: AUDIENCE });

    const err = await client.waitFor('AUTH_ERR');
    assert.equal(err.code, 'BAD_SIGNATURE');
    await client.close();
  });
});

describe('server in modalità sviluppo (audience non configurata)', () => {
  it('accetta qualunque audience, purché coerente con la firma', async () => {
    const srv = await startServer();
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate({ aud: 'wss://qualunque.example.test' });
    await client.waitFor('AUTH_OK');
    await client.close();
    await srv.stop();
  });
});

describe('credenziali TURN', () => {
  it('emette credenziali a tempo quando il segreto è configurato', async () => {
    const srv = await startServer({
      ANONYMX_TURN_SECRET: 'a'.repeat(48),
      ANONYMX_TURN_URIS: 'turn:relay.example:3478?transport=udp',
      ANONYMX_TURN_TTL_SEC: '600',
    });

    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    const ok = await client.waitFor('AUTH_OK');

    assert.ok(ok.turn !== null);
    assert.equal(ok.turn.ttl, 600);
    assert.deepEqual(ok.turn.uris, ['turn:relay.example:3478?transport=udp']);

    // username = <expiry>:<opaque>, e l'opaque NON deve essere il fingerprint:
    // il server TURN non deve poter correlare le sessioni a un'identità stabile.
    const [expiry, opaque] = ok.turn.username.split(':');
    assert.ok(Number(expiry) > Math.floor(Date.now() / 1000));
    assert.notEqual(opaque, client.identity.fingerprint);
    assert.ok(!ok.turn.username.includes(client.identity.fingerprint));

    await client.close();
    await srv.stop();
  });
});

describe('rinnovo delle credenziali TURN', () => {
  it('risponde a TURN con credenziali nuove (diverse dalle precedenti)', async () => {
    const srv = await startServer({
      ANONYMX_TURN_SECRET: 'b'.repeat(48),
      ANONYMX_TURN_URIS: 'turn:relay.example:3478?transport=udp',
      ANONYMX_TURN_TTL_SEC: '600',
    });
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    const ok = await client.waitFor('AUTH_OK');
    client.send({ t: 'TURN' });
    const again = await client.waitFor('TURN_OK');
    assert.ok(ok.turn !== null && again.turn !== null);
    assert.equal(again.turn.ttl, 600);
    assert.notEqual(again.turn.username, ok.turn.username);
    assert.notEqual(again.turn.credential, ok.turn.credential);
    await client.close();
    await srv.stop();
  });

  it('senza segreto configurato risponde con turn nullo', async () => {
    const srv = await startServer();
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    await client.waitFor('AUTH_OK');
    client.send({ t: 'TURN' });
    const r = await client.waitFor('TURN_OK');
    assert.equal(r.turn, null);
    await client.close();
    await srv.stop();
  });

  it('prima dell\'autenticazione è una violazione di protocollo', async () => {
    const srv = await startServer();
    const client = new TestClient();
    await client.connect(srv.port);
    await client.waitFor('HELLO');
    client.send({ t: 'TURN' });
    const bye = await client.waitFor('BYE');
    assert.equal(bye.reason, 'PROTOCOL_ERROR');
    await client.close();
    await srv.stop();
  });
});
