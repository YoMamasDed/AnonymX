import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { UserError } from '../src/domain/engine';
import { Clock, allMessages, befriend, forgeSend, makePeer, quiet, restartPeer, textsIn, type Peer, type PeerOptions } from './support/peers';
import { startRealServer, waitUntil, type RunningServer } from './support/server';

let server: RunningServer;
const peers: Peer[] = [];

beforeEach(async () => {
  server = await startRealServer();
});

afterEach(async () => {
  for (const p of peers.splice(0)) p.m.stop();
  await server.stop();
});

const mk = async (name: string, options?: PeerOptions): Promise<Peer> => {
  const p = await makePeer(server, name, options);
  peers.push(p);
  return p;
};

async function chatting(options: { a?: PeerOptions; b?: PeerOptions } = {}): Promise<{ alice: Peer; bob: Peer }> {
  const alice = await mk('Alice', options.a);
  const bob = await mk('Bob', options.b);
  await befriend(alice, bob);
  for (let i = 0; i < 3; i++) {
    await alice.m.sendText(bob.m.fingerprint, `segreto di Alice ${i}`);
    await bob.m.sendText(alice.m.fingerprint, `segreto di Bob ${i}`);
  }
  await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 3, 'Bob ha 3 messaggi');
  await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).length === 3, 'Alice ha 3 messaggi');
  await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'code vuote');
  return { alice, bob };
}

const dump = async (p: Peer, withFp: string) => JSON.stringify(await p.storage.list(`m:${withFp}`));

describe('cancellazione reciproca della chat', () => {
  it('Alice chiede, Bob conferma: sparisce tutto da entrambi, la sessione resta utilizzabile', async () => {
    const { alice, bob } = await chatting();
    expect(await dump(alice, bob.m.fingerprint)).toContain('segreto di Bob 2');

    await alice.m.requestWipe(bob.m.fingerprint);
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)?.pendingWipe?.initiator === 'them', 'richiesta arrivata a Bob');
    expect(bob.events.some((e) => e.type === 'notice' && /cancellare la chat/.test(e.text))).toBe(true);
    // Finché Bob non conferma, nessuno cancella nulla.
    expect(await dump(alice, bob.m.fingerprint)).toContain('segreto di Bob 2');
    expect(await dump(bob, alice.m.fingerprint)).toContain('segreto di Alice 2');
    expect(alice.m.getContact(bob.m.fingerprint)!.pendingWipe?.initiator).toBe('me');

    await bob.m.respondWipe(alice.m.fingerprint, true);
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.pendingWipe === null, 'Alice riceve la conferma');
    await waitUntil(async () => (await dump(alice, bob.m.fingerprint)).includes('Chat cancellata'), 'Alice ha cancellato');

    for (const [p, other] of [[alice, bob], [bob, alice]] as const) {
      const d = await dump(p, other.m.fingerprint);
      expect(d).not.toContain('segreto di');
      const msgs = await allMessages(p, other.m.fingerprint);
      expect(msgs).toHaveLength(1);
      expect(msgs[0]!.kind).toBe('system');
      expect(p.m.getContact(other.m.fingerprint)!.pendingWipe).toBeNull();
      expect(p.m.getContact(other.m.fingerprint)!.unread).toBe(0);
    }

    // Il contatto e la sessione cifrata non sono stati toccati.
    await alice.m.sendText(bob.m.fingerprint, 'si riparte');
    await bob.m.sendText(alice.m.fingerprint, 'eccomi');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('si riparte'), 'dopo la cancellazione');
    await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).includes('eccomi'), 'risposta dopo la cancellazione');
  });

  it('se Bob rifiuta, la chat resta com\'è e Alice lo viene a sapere', async () => {
    const { alice, bob } = await chatting();
    await alice.m.requestWipe(bob.m.fingerprint);
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)?.pendingWipe?.initiator === 'them', 'richiesta a Bob');
    await bob.m.respondWipe(alice.m.fingerprint, false);
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.pendingWipe === null, 'Alice riceve il rifiuto');
    expect(await dump(alice, bob.m.fingerprint)).toContain('segreto di Bob 2');
    expect(await dump(bob, alice.m.fingerprint)).toContain('segreto di Alice 2');
    const sys = (await allMessages(alice, bob.m.fingerprint)).filter((m) => m.kind === 'system').map((m) => m.text);
    expect(sys.some((t) => /rifiutato/.test(t))).toBe(true);
    expect(bob.m.getContact(alice.m.fingerprint)!.pendingWipe).toBeNull();
  });

  it('richieste simultanee equivalgono a un consenso reciproco', async () => {
    const { alice, bob } = await chatting();
    await Promise.all([alice.m.requestWipe(bob.m.fingerprint), bob.m.requestWipe(alice.m.fingerprint)]);
    await waitUntil(async () => !(await dump(alice, bob.m.fingerprint)).includes('segreto di'), 'Alice cancellata');
    await waitUntil(async () => !(await dump(bob, alice.m.fingerprint)).includes('segreto di'), 'Bob cancellato');
    await waitUntil(
      () => alice.m.getContact(bob.m.fingerprint)!.pendingWipe === null && bob.m.getContact(alice.m.fingerprint)!.pendingWipe === null,
      'nessuna richiesta pendente',
    );
  });

  it('nessuno può cancellare la chat dell\'altro senza consenso', async () => {
    const { alice, bob } = await chatting();
    // Bob (modificato) manda una "conferma" che Alice non ha mai chiesto, e una con identificativo sbagliato.
    await forgeSend(bob, alice.m.fingerprint, { k: 'wipe', op: 'ack', wid: 'abcdefgh12345678' });
    await alice.m.requestWipe(bob.m.fingerprint);
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)?.pendingWipe?.initiator === 'them', 'richiesta a Bob');
    await forgeSend(bob, alice.m.fingerprint, { k: 'wipe', op: 'ack', wid: 'zzzzzzzzzzzzzzzz' });
    await quiet(500);
    expect(await dump(alice, bob.m.fingerprint)).toContain('segreto di Bob 2');
    expect(alice.m.getContact(bob.m.fingerprint)!.pendingWipe?.initiator).toBe('me');

    // E non si può rispondere a una richiesta che non c'è.
    await expect(alice.m.respondWipe(bob.m.fingerprint, true)).rejects.toBeInstanceOf(UserError);
  });

  it('una richiesta rimasta senza risposta si può ripetere solo dopo un minuto', async () => {
    const clock = new Clock();
    const { alice, bob } = await chatting({ a: { clock } });
    bob.m.stop();
    await alice.m.requestWipe(bob.m.fingerprint);
    await expect(alice.m.requestWipe(bob.m.fingerprint)).rejects.toThrow(/già in corso/);
    clock.advance(61_000);
    await alice.m.requestWipe(bob.m.fingerprint); // ammessa

    // Bob torna e riceve (la seconda) richiesta; può confermare normalmente.
    const bob2 = await restartPeer(server, bob);
    peers.push(bob2);
    for (let i = 0; i < 20 && bob2.m.getContact(alice.m.fingerprint)?.pendingWipe?.initiator !== 'them'; i++) {
      clock.advance(70_000);
      await quiet(80);
    }
    expect(bob2.m.getContact(alice.m.fingerprint)!.pendingWipe?.initiator).toBe('them');
    await bob2.m.respondWipe(alice.m.fingerprint, true);
    await waitUntil(async () => !(await dump(alice, bob2.m.fingerprint)).includes('segreto di'), 'cancellata anche da Alice');
  });

  it('non si può chiedere di cancellare quando è l\'altro ad averlo già chiesto', async () => {
    const { alice, bob } = await chatting();
    await alice.m.requestWipe(bob.m.fingerprint);
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)?.pendingWipe?.initiator === 'them', 'richiesta a Bob');
    await expect(bob.m.requestWipe(alice.m.fingerprint)).rejects.toThrow(/già chiesto/);
  });
});
