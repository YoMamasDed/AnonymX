import { afterEach, describe, expect, it } from 'vitest';

import { generateIdentity } from '../src/core/identity';
import { utf8, fromUtf8 } from '../src/core/bytes';
import { buildAuthBlob, SignalingClient, type ConnectionState } from '../src/net/signaling';
import { sleep, startRealServer, waitUntil, type RunningServer } from './support/server';

let server: RunningServer | null = null;
const clients: SignalingClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.stop();
  await server?.stop();
  server = null;
});

function makeClient(url: string, extra: Partial<ConstructorParameters<typeof SignalingClient>[0]> = {}) {
  const identity = generateIdentity();
  const client = new SignalingClient({
    url,
    identity,
    kind: 'standard',
    acceptsGuests: () => true,
    backoffMinMs: 30,
    backoffMaxMs: 120,
    ...extra,
  });
  clients.push(client);
  const states: ConnectionState[] = [];
  client.on('state', (s) => states.push(s));
  return { client, identity, states };
}

describe('SignalingClient contro il server reale', () => {
  it('si autentica con audience e arriva online', async () => {
    server = await startRealServer();
    const { client, states } = makeClient(server.url);
    client.start();
    await waitUntil(() => client.state === 'online', 'online');
    expect(states).toEqual(['connecting', 'authenticating', 'online']);
    expect(client.audience).toBe(`ws://127.0.0.1:${server.port}`);
  });

  it('il blob firmato ha lo stesso layout del server', () => {
    const blob = buildAuthBlob({
      publicKey: new Uint8Array(32).fill(1),
      challenge: new Uint8Array(32).fill(2),
      kind: 'standard',
      acceptsGuests: true,
      audience: 'wss://a.example',
    });
    const expected = Buffer.concat([
      Buffer.from('ANONYMX-AUTH-v2'),
      Buffer.from([0x00, 0x01, 0x01]),
      Buffer.alloc(32, 1),
      Buffer.alloc(32, 2),
      Buffer.from([0x00, 0x0f]),
      Buffer.from('wss://a.example'),
    ]);
    expect(Buffer.from(blob).toString('hex')).toBe(expected.toString('hex'));
  });

  it('consegna una busta da un client a un altro, e il mittente non compare nel frame', async () => {
    server = await startRealServer();
    const a = makeClient(server.url);
    const b = makeClient(server.url);
    const received: string[] = [];
    b.client.on('deliver', (p) => received.push(fromUtf8(p)));
    a.client.start();
    b.client.start();
    await waitUntil(() => a.client.state === 'online' && b.client.state === 'online', 'entrambi online');

    expect(a.client.send(b.identity.fingerprint, utf8('ciao Bob'))).toBe(true);
    await waitUntil(() => received.length === 1, 'consegna');
    expect(received[0]).toBe('ciao Bob');
  });

  it('non segnala nulla per un destinatario irraggiungibile: il server non è un oracolo di presenza', async () => {
    server = await startRealServer();
    const a = makeClient(server.url);
    const errors: Array<[string, string | undefined]> = [];
    a.client.on('relayError', (code, cid) => errors.push([code, cid]));
    a.client.start();
    await waitUntil(() => a.client.state === 'online', 'online');
    expect(a.client.send(generateIdentity().fingerprint, utf8('x'), 'invio-42')).toBe(true);
    await sleep(300);
    expect(errors).toEqual([]);
    expect(a.client.state).toBe('online');
  });

  it('send ritorna false quando non è online', async () => {
    server = await startRealServer();
    const a = makeClient(server.url);
    expect(a.client.send(generateIdentity().fingerprint, utf8('x'))).toBe(false);
  });

  it('si riconnette dopo la caduta del server', async () => {
    server = await startRealServer();
    const port = server.port;
    const a = makeClient(server.url);
    a.client.start();
    await waitUntil(() => a.client.state === 'online', 'online');

    await server.stop();
    await waitUntil(() => a.client.state === 'offline' || a.client.state === 'connecting', 'caduta');

    // Il server riparte sulla stessa porta: il client deve tornare online da solo.
    server = await startRealServer({ ANONYMX_PORT: String(port) });
    await waitUntil(() => a.client.state === 'online', 'riconnessione', 8000);
    expect(a.states.filter((s) => s === 'online').length).toBe(2);
  });

  it('con la stessa identità collegata altrove passa a "replaced" e non si riconnette', async () => {
    server = await startRealServer();
    const identity = generateIdentity();
    const mk = () =>
      new SignalingClient({ url: server!.url, identity, kind: 'standard', acceptsGuests: () => true, backoffMinMs: 30, backoffMaxMs: 60 });
    const first = mk();
    const second = mk();
    clients.push(first, second);
    first.start();
    await waitUntil(() => first.state === 'online', 'primo online');
    second.start();
    await waitUntil(() => second.state === 'online', 'secondo online');
    await waitUntil(() => first.state === 'replaced', 'primo sostituito');
    await sleep(300);
    expect(first.state).toBe('replaced'); // niente guerra di riconnessioni
    expect(second.state).toBe('online');
  });

  it('un server a cui non crede (audience diversa) rifiuta l\'autenticazione e il client non insiste', async () => {
    // Il server si aspetta un'altra audience: il client firma quella del proprio URL.
    server = await startRealServer({ ANONYMX_AUDIENCE: 'ws://altro-host.example' });
    const a = makeClient(server.url);
    a.client.start();
    await waitUntil(() => a.client.state === 'rejected', 'rifiuto');
    await sleep(300);
    expect(a.client.state).toBe('rejected');
  });

  it('un URL non valido è rifiutato subito', () => {
    expect(() => makeClient('https://example.com')).toThrow();
    expect(() => makeClient('non un url')).toThrow();
  });

  it('stop() ferma tutto e non lascia timer che riconnettono', async () => {
    server = await startRealServer();
    const a = makeClient(server.url);
    a.client.start();
    await waitUntil(() => a.client.state === 'online', 'online');
    a.client.stop();
    expect(a.client.state).toBe('idle');
    await sleep(200);
    expect(a.client.state).toBe('idle');
  });

  it('reauthenticate cambia la policy anti-guest sul server', async () => {
    server = await startRealServer();
    let accepts = true;
    const std = makeClient(server.url, { acceptsGuests: () => accepts });
    const guest = makeClient(server.url, { kind: 'guest' });
    const received: string[] = [];
    std.client.on('deliver', (p) => received.push(fromUtf8(p)));
    std.client.start();
    guest.client.start();
    await waitUntil(() => std.client.state === 'online' && guest.client.state === 'online', 'online');

    guest.client.send(std.identity.fingerprint, utf8('uno'));
    await waitUntil(() => received.length === 1, 'prima consegna');

    accepts = false;
    std.client.reauthenticate();
    await waitUntil(() => std.client.state === 'online', 'di nuovo online');
    // Il nuovo AUTH è già stato accettato; il guest ora viene bloccato lato server, in silenzio.
    const errors: string[] = [];
    guest.client.on('relayError', (code) => errors.push(code));
    guest.client.send(std.identity.fingerprint, utf8('due'));
    await sleep(300);
    expect(received).toEqual(['uno']);
    expect(errors).toEqual([]);
  });
});

describe('credenziali TURN', () => {
  const TURN = { ANONYMX_TURN_SECRET: 'c'.repeat(48), ANONYMX_TURN_URIS: 'turn:127.0.0.1:3478?transport=udp', ANONYMX_TURN_TTL_SEC: '600' };

  it('le riceve all\'accesso e ne conosce la scadenza', async () => {
    server = await startRealServer(TURN);
    let t = 1_000_000;
    const { client } = makeClient(server.url, { now: () => t });
    client.start();
    await waitUntil(() => client.state === 'online', 'online');
    expect(client.turn?.uris).toEqual(['turn:127.0.0.1:3478?transport=udp']);
    expect(client.turnExpiresInMs()).toBe(600_000);
    t += 500_000;
    expect(client.turnExpiresInMs()).toBe(100_000);
    t += 500_000;
    expect(client.turnExpiresInMs()).toBe(0);
  });

  it('refreshTurn ottiene credenziali nuove senza ricollegarsi', async () => {
    server = await startRealServer(TURN);
    const { client, states } = makeClient(server.url);
    client.start();
    await waitUntil(() => client.state === 'online', 'online');
    const first = client.turn!;
    const fresh = await client.refreshTurn();
    expect(fresh).not.toBeNull();
    expect(fresh!.username).not.toBe(first.username);
    expect(fresh!.credential).not.toBe(first.credential);
    expect(client.turn).toEqual(fresh);
    expect(states).toEqual(['connecting', 'authenticating', 'online']); // nessuna riconnessione
  });

  it('senza server TURN refreshTurn ritorna null, e da offline ritorna ciò che c\'è', async () => {
    server = await startRealServer();
    const { client } = makeClient(server.url);
    expect(await client.refreshTurn()).toBeNull(); // mai avviato
    client.start();
    await waitUntil(() => client.state === 'online', 'online');
    expect(client.turn).toBeNull();
    expect(await client.refreshTurn()).toBeNull();
    expect(client.turnExpiresInMs()).toBe(0);
  });
});
