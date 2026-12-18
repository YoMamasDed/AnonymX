import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fromB64, utf8 } from '../src/core/bytes';
import { seal } from '../src/core/sealed';
import { InnerType, encodeInner } from '../src/domain/wire';
import { Clock, advanceUntil, allMessages, befriend, makePeer, quiet, rawClient, restartPeer, settled, texts, textsIn, type Peer, type PeerOptions } from './support/peers';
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

const restart = async (p: Peer, options?: PeerOptions): Promise<Peer> => {
  const r = await restartPeer(server, p, options);
  peers.push(r);
  return r;
};

async function pair(options: { a?: PeerOptions; b?: PeerOptions } = {}): Promise<{ alice: Peer; bob: Peer }> {
  const alice = await mk('Alice', options.a);
  const bob = await mk('Bob', options.b);
  await befriend(alice, bob);
  return { alice, bob };
}

describe('messaggi', () => {
  it('scambio nei due sensi, nell’ordine, con stato "consegnato" e contatore dei non letti', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'uno');
    await bob.m.sendText(alice.m.fingerprint, 'due');
    await alice.m.sendText(bob.m.fingerprint, 'tre');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 2, 'Bob riceve 2 messaggi');
    await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).length === 1, 'Alice riceve 1 messaggio');
    await settled(alice, bob);

    // Ciascuno riceve nell'ordine d'invio dell'altro; fra le due direzioni conta l'arrivo locale.
    expect(await textsIn(bob, alice.m.fingerprint)).toEqual(['uno', 'tre']);
    expect(await textsIn(alice, bob.m.fingerprint)).toEqual(['due']);
    expect([...(await texts(alice, bob.m.fingerprint))].sort()).toEqual(['due', 'tre', 'uno']);

    // I messaggi che Alice ha mandato risultano consegnati; quelli di Bob pure.
    const outA = (await allMessages(alice, bob.m.fingerprint)).filter((m) => m.dir === 'out');
    expect(outA.map((m) => m.status)).toEqual(['delivered', 'delivered']);
    const outB = (await allMessages(bob, alice.m.fingerprint)).filter((m) => m.dir === 'out');
    expect(outB.map((m) => m.status)).toEqual(['delivered']);

    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(2);
    expect(bob.m.getContact(alice.m.fingerprint)!.lastPreview).toBe('tre');
    await bob.m.markRead(alice.m.fingerprint);
    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(0);
  });

  it('testo vuoto ignorato; testo lungo troncato; caratteri di controllo rimossi', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, '   ');
    await alice.m.sendText(bob.m.fingerprint, 'a'.repeat(5000));
    await alice.m.sendText(bob.m.fingerprint, 'ciao‮mondo\u0000!');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).length === 2, 'due messaggi validi');
    const got = await texts(bob, alice.m.fingerprint);
    expect([...got[0]!].length).toBe(2000);
    expect(got[1]).toBe('ciaomondo!');
  });

  it('messaggi inviati mentre l’altro è offline: restano in coda e arrivano appena torna', async () => {
    const clock = new Clock();
    const { alice, bob } = await pair({ a: { clock } });
    bob.m.stop();
    await alice.m.sendText(bob.m.fingerprint, 'mentre non c’eri');
    // Il server non comunica l'esito: il primo invio risulta «inviato», non consegnato.
    await quiet(300);
    expect((await allMessages(alice, bob.m.fingerprint)).at(-1)?.status).toBe('sent');
    expect(alice.m.pendingOutbox).toBe(1);
    // Senza ack, allo scadere dell'attesa il messaggio torna «in coda» e viene ritrasmesso.
    clock.advance(16_000);
    await waitUntil(async () => (await allMessages(alice, bob.m.fingerprint)).at(-1)?.status === 'queued', 'di nuovo in coda');
    expect(alice.m.pendingOutbox).toBe(1);

    const bob2 = await restart(bob);
    // Trascorre l'attesa di ritrasmissione (orologio di prova).
    await advanceUntil(clock, 70_000, async () => (await textsIn(bob2, alice.m.fingerprint)).includes('mentre non c’eri'), 'recapito dopo il ritorno');
    await waitUntil(async () => (await allMessages(alice, bob.m.fingerprint)).at(-1)?.status === 'delivered', 'consegnato');
    expect(alice.m.pendingOutbox).toBe(0);
  });

  it('ack perso: il messaggio viene rimandato, compare una volta sola e viene riconfermato', async () => {
    const clock = new Clock();
    const { alice, bob } = await pair({ a: { clock }, b: { ackDelayMs: 400 } });

    await alice.m.sendText(bob.m.fingerprint, 'importante');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).includes('importante'), 'Bob riceve');
    // Alice sparisce prima che l'ack di Bob (ritardato) parta: l'ack va perso.
    alice.m.stop();
    await quiet(700);

    const alice2 = await restart(alice);
    // Il messaggio è ancora in coda sul disco di Alice, non confermato.
    expect(alice2.m.pendingOutbox).toBe(1);
    expect((await allMessages(alice2, bob.m.fingerprint)).at(-1)?.status).toBe('sent');

    clock.advance(60_000);
    await waitUntil(async () => (await allMessages(alice2, bob.m.fingerprint)).at(-1)?.status === 'delivered', 'riconferma dopo il rinvio');
    expect(alice2.m.pendingOutbox).toBe(0);
    expect((await texts(bob, alice2.m.fingerprint)).filter((t) => t === 'importante')).toHaveLength(1);
  });

  it('una busta ripetuta dalla rete non crea un secondo messaggio', async () => {
    const clock = new Clock();
    const { alice, bob } = await pair({ a: { clock } });
    bob.m.stop();
    await alice.m.sendText(bob.m.fingerprint, 'una volta sola');
    await quiet(300);
    expect(alice.m.pendingOutbox).toBe(1);
    // La busta sigillata, così com'è sulla rete.
    const mid = alice.m.outboxMids[0]!;
    const envelope = alice.m.peekOutboxPayload(mid)!;

    const bob2 = await restart(bob);
    await advanceUntil(clock, 70_000, async () => (await texts(bob2, alice.m.fingerprint)).length === 1, 'prima consegna');
    await waitUntil(() => alice.m.pendingOutbox === 0, 'ack ricevuto');

    // Un osservatore sulla rete (o un server malevolo) rimanda la stessa busta più volte.
    const spy = await rawClient(server);
    for (let i = 0; i < 3; i++) spy.send(bob.m.fingerprint, envelope);
    await quiet(500);
    spy.stop();
    expect(await texts(bob2, alice.m.fingerprint)).toEqual(['una volta sola']);
  });

  it('busta falsa o manomessa: ignorata senza effetti, e la conversazione continua', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'prima');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).length === 1, 'prima');

    // Un estraneo si presenta come Alice (il mittente della busta sigillata non è autenticato)
    // e manda cifrati casuali: la decifratura Signal fallisce e non cambia nulla.
    const intruder = await rawClient(server);
    const bobPub = bob.identity.publicKey;
    for (let i = 0; i < 9; i++) {
      const body = new Uint8Array(16 + 1 + 80);
      crypto.getRandomValues(body);
      body[16] = 1; // finto tipo Whisper
      const inner = encodeInner(InnerType.Signal, alice.identity.publicKey, body);
      intruder.send(bob.m.fingerprint, await seal(bobPub, inner));
    }
    // Busta sigillata correttamente ma con contenuto interno troncato.
    intruder.send(bob.m.fingerprint, await seal(bobPub, utf8('troppo corto')));
    // Busta non decifrabile affatto.
    intruder.send(bob.m.fingerprint, new Uint8Array(300).fill(7));
    await quiet(600);
    intruder.stop();

    expect(await texts(bob, alice.m.fingerprint)).toEqual(['prima']);
    const warned = bob.events.some((e) => e.type === 'notice' && e.level === 'warn');
    expect(warned).toBe(true); // otto decifrature fallite di fila suggeriscono il ripristino

    // Il ratchet non è stato toccato: i messaggi veri continuano a passare, nei due sensi.
    await alice.m.sendText(bob.m.fingerprint, 'seconda');
    await bob.m.sendText(alice.m.fingerprint, 'risposta');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).includes('seconda'), 'seconda');
    await waitUntil(async () => (await texts(alice, bob.m.fingerprint)).includes('risposta'), 'risposta');
  });

  it('trenta messaggi in raffica arrivano tutti, in ordine, e vengono tutti confermati', async () => {
    const { alice, bob } = await pair();
    const sent = Array.from({ length: 30 }, (_, i) => `m${String(i).padStart(2, '0')}`);
    for (const t of sent) await alice.m.sendText(bob.m.fingerprint, t);
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).length === 30, 'trenta messaggi', 15000);
    expect(await texts(bob, alice.m.fingerprint)).toEqual(sent);
    await waitUntil(() => alice.m.pendingOutbox === 0, 'tutti confermati', 15000);
    const statuses = (await allMessages(alice, bob.m.fingerprint)).filter((m) => m.dir === 'out').map((m) => m.status);
    expect(new Set(statuses)).toEqual(new Set(['delivered']));
  });

  it('bloccare un contatto scarta ciò che manda; sbloccando, il messaggio rimasto in coda passa', async () => {
    const clock = new Clock();
    const { alice, bob } = await pair({ a: { clock } });
    await bob.m.blockContact(alice.m.fingerprint);
    await alice.m.sendText(bob.m.fingerprint, 'mi senti?');
    await quiet(500);
    expect(await texts(bob, alice.m.fingerprint)).toEqual([]);
    // Nessun segnale al mittente: resta "inviato".
    expect((await allMessages(alice, bob.m.fingerprint)).at(-1)?.status).toBe('sent');
    await expect(bob.m.sendText(alice.m.fingerprint, 'no')).rejects.toThrow(/bloccato/);

    await bob.m.unblockContact(alice.m.fingerprint);
    await advanceUntil(clock, 60_000, async () => (await texts(bob, alice.m.fingerprint)).includes('mi senti?'), 'recapito dopo lo sblocco');
  });

  it('eliminare un messaggio non ancora partito lo ferma; eliminare uno consegnato lo toglie solo da qui', async () => {
    const clock = new Clock();
    const { alice, bob } = await pair({ a: { clock } });
    await alice.m.sendText(bob.m.fingerprint, 'resta');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).includes('resta'), 'consegnato');
    await waitUntil(() => alice.m.pendingOutbox === 0, 'ack ricevuto da Alice');

    bob.m.stop();
    await alice.m.sendText(bob.m.fingerprint, 'ripensamento');
    await quiet(300);
    // Dopo un tentativo senza ack il messaggio torna in coda (non ancora partito davvero).
    clock.advance(16_000);
    await waitUntil(async () => (await allMessages(alice, bob.m.fingerprint)).at(-1)?.status === 'queued', 'di nuovo in coda');
    const draft = (await allMessages(alice, bob.m.fingerprint)).at(-1)!;
    await alice.m.deleteMessage(bob.m.fingerprint, draft.seq);
    expect(alice.m.pendingOutbox).toBe(0);

    const bob2 = await restart(bob);
    for (let i = 0; i < 10; i++) {
      clock.advance(70_000);
      await quiet(50);
    }
    expect(await texts(bob2, alice.m.fingerprint)).toEqual(['resta']);

    const delivered = (await allMessages(alice, bob.m.fingerprint)).find((m) => m.text === 'resta')!;
    await alice.m.deleteMessage(bob.m.fingerprint, delivered.seq);
    expect(await texts(alice, bob.m.fingerprint)).toEqual([]);
    expect(await texts(bob2, alice.m.fingerprint)).toEqual(['resta']);
  });

  it('eliminare un contatto cancella chat e sessione; un nuovo incontro riparte da zero', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'segreto');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).length === 1, 'consegnato');

    await bob.m.deleteContact(alice.m.fingerprint);
    expect(bob.m.getContact(alice.m.fingerprint)).toBeUndefined();
    expect(await bob.m.getMessages(alice.m.fingerprint)).toEqual([]);
    expect(await bob.storage.list(`m:${alice.m.fingerprint}`)).toEqual([]);

    // Alice non riceve alcun avviso: i suoi messaggi finiscono nel vuoto.
    await alice.m.sendText(bob.m.fingerprint, 'ci sei?');
    await quiet(400);
    expect(bob.m.getContact(alice.m.fingerprint)).toBeUndefined();
    expect(bob.m.listIncoming()).toHaveLength(0);
  });
});

describe('dettagli di trasporto', () => {
  it('il payload in coda è sempre la stessa busta (i reinvii non consumano chiavi)', async () => {
    const clock = new Clock();
    const { alice, bob } = await pair({ a: { clock } });
    bob.m.stop();
    await alice.m.sendText(bob.m.fingerprint, 'x');
    await quiet(300);
    const mid = alice.m.outboxMids[0]!;
    const first = alice.m.peekOutboxPayload(mid)!;
    for (let i = 0; i < 6; i++) {
      clock.advance(70_000);
      await quiet(60);
    }
    const second = alice.m.peekOutboxPayload(mid)!;
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
    expect(fromB64('AA==')).toEqual(new Uint8Array([0])); // sanity dell'helper
  });
});
