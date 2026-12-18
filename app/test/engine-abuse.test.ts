/**
 * Abusi sul motore, emersi dalla revisione indipendente: coda delle buste in arrivo, casella delle richieste,
 * pulizia in blocco.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IncomingRequest } from '../src/domain/types';
import { LIMITS } from '../src/domain/types';
import { Clock, advanceUntil, allMessages, befriend, makePeer, quiet, restartPeer, texts, type Peer, type PeerOptions } from './support/peers';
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

interface Inner {
  incoming: Map<string, IncomingRequest>;
  deliverBacklog: number;
}
const inner = (p: Peer) => p.m as unknown as Inner;

describe('casella delle richieste', () => {
  it('«Ignora tutte» svuota la casella in un colpo, senza bloccare nessuno, e resta così dopo la riapertura', async () => {
    const bob = await mk('Bob');
    const senders = [await mk('Anna'), await mk('Carlo'), await mk('Dora')];
    for (const s of senders) await s.m.requestContact(bob.m.userId, `ciao da ${s.name}`);
    await waitUntil(() => bob.m.listIncoming().length === 3, 'tre richieste');
    const before = bob.events.filter((e) => e.type === 'requests').length;

    expect(await bob.m.ignoreAllRequests()).toBe(3);
    expect(bob.m.listIncoming()).toHaveLength(0);
    expect(bob.m.listBlocked()).toHaveLength(0);
    expect(bob.events.filter((e) => e.type === 'requests').length).toBeGreaterThan(before);
    expect(await bob.m.ignoreAllRequests()).toBe(0); // nulla da fare: nessun errore

    const reopened = await (async () => {
      const r = await restartPeer(server, bob);
      peers.push(r);
      return r;
    })();
    await quiet(300);
    expect(reopened.m.listIncoming()).toHaveLength(0);
  });

  it('a casella piena le nuove richieste si scartano, con UN solo avviso; ripulendo si torna a riceverle', async () => {
    const bob = await mk('Bob');
    const alice = await mk('Alice');
    const carol = await mk('Carol');
    const now = Date.now();
    for (let i = 0; i < LIMITS.maxPendingIn; i++) {
      const id = `fp${String(i).padStart(4, '0')}`;
      inner(bob).incoming.set(id, { id, ed: 'x', reqId: `r${i}`, kind: 'standard', name: `Ignoto ${i}`, text: '', ts: now, receivedAt: now, bundle: {} as never });
    }
    await alice.m.requestContact(bob.m.userId, 'sono Alice');
    await carol.m.requestContact(bob.m.userId, 'sono Carol');
    await waitUntil(() => bob.events.some((e) => e.type === 'notice' && /casella delle richieste.*piena/.test(e.text)), 'avviso di casella piena');
    await quiet(500);
    expect(inner(bob).incoming.size).toBe(LIMITS.maxPendingIn);
    expect(bob.m.listIncoming().some((r) => r.id === alice.m.fingerprint || r.id === carol.m.fingerprint)).toBe(false);
    expect(bob.events.filter((e) => e.type === 'notice' && /casella delle richieste.*piena/.test(e.text))).toHaveLength(1);

    // Ripulita la casella, una richiesta nuova arriva (Alice la rimanda da sola: non ha mai avuto risposta).
    await bob.m.ignoreAllRequests();
    const dave = await mk('Dave');
    await dave.m.requestContact(bob.m.userId, 'sono Dave');
    await waitUntil(() => bob.m.listIncoming().some((r) => r.id === dave.m.fingerprint), 'richiesta di Dave');
  });
});

describe('coda delle buste in arrivo', () => {
  it('oltre il tetto le buste si scartano SENZA conferma: il mittente riprova e il messaggio passa quando c\'è posto', async () => {
    const clock = new Clock();
    const alice = await mk('Alice', { clock });
    const bob = await mk('Bob');
    await befriend(alice, bob);

    // Come se Bob fosse sommerso di buste da elaborare.
    inner(bob).deliverBacklog = LIMITS.maxDeliverBacklog;
    await alice.m.sendText(bob.m.fingerprint, 'arrivo appena puoi');
    await quiet(500);
    expect(await texts(bob, alice.m.fingerprint)).toEqual([]);
    expect(alice.m.pendingOutbox).toBeGreaterThan(0); // nessuna conferma: Alice terrà il messaggio e lo rimanderà
    expect((await allMessages(alice, bob.m.fingerprint)).at(-1)?.status).not.toBe('delivered');

    inner(bob).deliverBacklog = 0;
    await advanceUntil(clock, 60_000, async () => (await texts(bob, alice.m.fingerprint)).includes('arrivo appena puoi'), 'recapito quando la coda si libera', 15_000);
    await waitUntil(() => alice.m.pendingOutbox === 0, 'conferma ricevuta');
    // Il contatore torna a zero da solo, qualunque sia l'esito dell'elaborazione.
    await waitUntil(() => inner(bob).deliverBacklog === 0, 'coda vuota');
  });

  it('il contatore delle buste in attesa non "perde" posti: dopo molte buste scartate o fallite torna a zero', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    await befriend(alice, bob);
    for (let i = 0; i < 12; i++) await alice.m.sendText(bob.m.fingerprint, `m${i}`);
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).length === 12, 'dodici messaggi', 15_000);
    await waitUntil(() => inner(bob).deliverBacklog === 0, 'coda vuota');
  });
});
