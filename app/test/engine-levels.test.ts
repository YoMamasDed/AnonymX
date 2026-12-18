import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { b64 } from '../src/core/bytes';
import { generateIdentity } from '../src/core/identity';
import { seal } from '../src/core/sealed';
import { UserError } from '../src/domain/engine';
import { LIMITS } from '../src/domain/types';
import { InnerType, buildRequestBody, encodeInner, newId16 } from '../src/domain/wire';
import { SignalCore } from '../src/core/signal';
import { MemoryStorage } from '../src/core/storage';
import {
  befriend,
  fakeJpeg,
  fakePng,
  forgeSend,
  makePeer,
  quiet,
  rawClient,
  restartPeer,
  textsIn,
  type Peer,
  type PeerOptions,
} from './support/peers';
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

async function pair(options: { a?: PeerOptions; b?: PeerOptions } = {}): Promise<{ alice: Peer; bob: Peer }> {
  const alice = await mk('Alice', options.a);
  const bob = await mk('Bob', options.b);
  await befriend(alice, bob);
  return { alice, bob };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

describe('livelli e foto profilo', () => {
  it('le foto si scambiano solo se entrambi si considerano almeno Amici, e spariscono se la fiducia viene tolta', async () => {
    const { alice, bob } = await pair();
    const png = fakePng(80);
    const jpg = fakeJpeg(90);
    await alice.m.setOwnImage('pfp', png, 'image/png');
    await bob.m.setOwnImage('pfp', jpg, 'image/jpeg');

    // Solo Alice concede fiducia: nessuna foto passa, in nessuna direzione.
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.levelTheyGive === 'friend', 'Bob sa del livello di Alice');
    await quiet(300);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    expect(await alice.m.getContactImage(bob.m.fingerprint, 'pfp')).toBeUndefined();

    // Concede fiducia anche Bob: le foto vengono scambiate.
    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'pfp')) !== undefined, 'Bob riceve la foto di Alice');
    await waitUntil(async () => (await alice.m.getContactImage(bob.m.fingerprint, 'pfp')) !== undefined, 'Alice riceve la foto di Bob');
    const seen = (await bob.m.getContactImage(alice.m.fingerprint, 'pfp'))!;
    expect(seen.mime).toBe('image/png');
    expect(sameBytes(seen.data, png)).toBe(true);
    const seenByAlice = (await alice.m.getContactImage(bob.m.fingerprint, 'pfp'))!;
    expect(seenByAlice.mime).toBe('image/jpeg');
    expect(sameBytes(seenByAlice.data, jpg)).toBe(true);

    // Bob torna a considerare Alice una sconosciuta: la foto sparisce da lui e, quando Alice lo sa, anche da Alice.
    await bob.m.setLevel(alice.m.fingerprint, 'unknown');
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    expect(bob.m.getContact(alice.m.fingerprint)!.hasPfp).toBe(false);
    await waitUntil(async () => (await alice.m.getContactImage(bob.m.fingerprint, 'pfp')) === undefined, 'la foto di Bob esce dal vista di Alice');
    expect(alice.m.getContact(bob.m.fingerprint)!.hasPfp).toBe(false);

    // Se la fiducia torna, tornano anche le foto (chi le ha le rimanda).
    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'pfp')) !== undefined, 'la foto di Alice torna');
    await waitUntil(async () => (await alice.m.getContactImage(bob.m.fingerprint, 'pfp')) !== undefined, 'la foto di Bob torna');
  });

  it('togliere la propria foto la toglie anche ai contatti; cambiare nome e biografia si propaga', async () => {
    const { alice, bob } = await pair();
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    await alice.m.setOwnImage('banner', fakeJpeg(70), 'image/jpeg');
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'banner')) !== undefined, 'banner ricevuto');

    await alice.m.setProfile({ name: 'Alice Rossi', bio: 'Mi piacciono i gatti' });
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.name === 'Alice Rossi', 'nome aggiornato');
    expect(bob.m.getContact(alice.m.fingerprint)!.bio).toBe('Mi piacciono i gatti');

    await alice.m.removeOwnImage('banner');
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'banner')) === undefined, 'banner rimosso');
    expect(bob.m.getContact(alice.m.fingerprint)!.hasBanner).toBe(false);
  });

  it('il destinatario scarta le immagini non permesse, qualunque cosa faccia il mittente', async () => {
    const { alice, bob } = await pair();
    // Bob considera Alice una sconosciuta; Alice (modificata) manda comunque una foto.
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakePng(64)), rev: 9 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'il messaggio è stato consumato e confermato');
    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    await quiet(300);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    expect(bob.m.getContact(alice.m.fingerprint)!.hasPfp).toBe(false);
  });

  it('immagini con tipo dichiarato falso, troppo grandi o di formato non ammesso vengono scartate', async () => {
    const { alice, bob } = await pair();
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    const good = fakePng(64);
    await alice.m.setOwnImage('pfp', good, 'image/png');
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'pfp')) !== undefined, 'foto valida ricevuta');

    // Dichiara PNG ma i byte sono JPEG.
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakeJpeg(64)), rev: 99 });
    // Oltre il limite di dimensione.
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/png', data: b64(fakePng(LIMITS.imageBytes + 1)), rev: 99 });
    // Un SVG (script nelle immagini) non è nemmeno un tipo ammesso.
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/svg+xml', data: b64(new TextEncoder().encode('<svg onload=alert(1)>')), rev: 99 });
    // Byte che non sono un'immagine.
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/png', data: b64(new Uint8Array(40).fill(1)), rev: 99 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'tutto consumato');

    const still = (await bob.m.getContactImage(alice.m.fingerprint, 'pfp'))!;
    expect(sameBytes(still.data, good)).toBe(true);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'banner')).toBeUndefined();
  });
});

describe('Amico Fidato', () => {
  it('richiede il numero di sicurezza verificato; togliendo la verifica il livello scende ad Amico', async () => {
    const { alice, bob } = await pair();
    await expect(alice.m.setLevel(bob.m.fingerprint, 'trusted')).rejects.toBeInstanceOf(UserError);
    await expect(alice.m.setLevel(bob.m.fingerprint, 'trusted')).rejects.toThrow(/numero di sicurezza/);

    await alice.m.setVerified(bob.m.fingerprint, true);
    await alice.m.setLevel(bob.m.fingerprint, 'trusted');
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('trusted');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.levelTheyGive === 'trusted', 'Bob vede Amico Fidato');

    await alice.m.setVerified(bob.m.fingerprint, false);
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.levelTheyGive === 'friend', 'Bob vede il livello sceso');
  });

  it('un livello inviato più volte uguale non genera traffico inutile', async () => {
    const { alice, bob } = await pair();
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => alice.m.pendingOutbox === 0, 'consegnato');
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    expect(alice.m.pendingOutbox).toBe(0);
  });
});

describe('ospiti: solo testo, in entrambe le direzioni', () => {
  it('non si può elevare un ospite oltre Sconosciuto, e le immagini non passano né in entrata né in uscita', async () => {
    const bob = await mk('Bob');
    const gus = await mk('Gus', { kind: 'guest' });
    await befriend(gus, bob);

    await expect(bob.m.setLevel(gus.m.fingerprint, 'friend')).rejects.toThrow(/ospiti/);
    await expect(bob.m.setLevel(gus.m.fingerprint, 'trusted')).rejects.toBeInstanceOf(UserError);

    // L'ospite (modificato) prova a mandare una foto: Bob la scarta.
    await forgeSend(gus, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakePng(64)), rev: 5 });
    await waitUntil(() => gus.m.pendingOutbox === 0, 'consumato');
    expect(await bob.m.getContactImage(gus.m.fingerprint, 'pfp')).toBeUndefined();
    expect(bob.m.getContact(gus.m.fingerprint)!.hasPfp).toBe(false);

    // Bob (modificato) prova a mandare una foto all'ospite: l'ospite la scarta.
    await forgeSend(bob, gus.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakePng(64)), rev: 5 });
    await waitUntil(() => bob.m.pendingOutbox === 0, 'consumato');
    expect(await gus.m.getContactImage(bob.m.fingerprint, 'pfp')).toBeUndefined();
    expect(gus.m.getContact(bob.m.fingerprint)!.hasPfp).toBe(false);

    // Il testo, invece, passa.
    await gus.m.sendText(bob.m.fingerprint, 'solo testo');
    await bob.m.sendText(gus.m.fingerprint, 'anche da me');
    await waitUntil(async () => (await textsIn(bob, gus.m.fingerprint)).includes('solo testo'), 'testo a Bob');
    await waitUntil(async () => (await textsIn(gus, bob.m.fingerprint)).includes('anche da me'), 'testo all’ospite');
  });
});

describe('ripristino della sessione', () => {
  it('un ospite che ritorna con lo stesso token riprende la conversazione, senza che Bob perda lo storico', async () => {
    const bob = await mk('Bob');
    const gus1 = await mk('Gus', { kind: 'guest' });
    await befriend(gus1, bob);
    await gus1.m.sendText(bob.m.fingerprint, 'primo giorno');
    await waitUntil(async () => (await textsIn(bob, gus1.m.fingerprint)).length === 1, 'primo messaggio');
    gus1.m.stop();

    // L'ospite chiude la scheda e la riapre: stesso token, RAM vuota.
    const gus2 = await mk('Gus', { kind: 'guest', token: gus1.token! });
    expect(gus2.m.fingerprint).toBe(gus1.m.fingerprint);
    expect(gus2.m.listContacts()).toHaveLength(0);
    await gus2.m.requestContact(bob.m.userId, 'sono io, di nuovo');

    // Bob lo riconosce (stessa identità e stessa chiave Signal) e ripristina la sessione da solo.
    await waitUntil(() => gus2.m.getContact(bob.m.fingerprint)?.state === 'active', 'sessione ripristinata');
    expect(bob.m.listIncoming()).toHaveLength(0);
    await gus2.m.sendText(bob.m.fingerprint, 'secondo giorno');
    await bob.m.sendText(gus2.m.fingerprint, 'bentornato');
    await waitUntil(async () => (await textsIn(bob, gus1.m.fingerprint)).includes('secondo giorno'), 'messaggio dopo il ritorno');
    await waitUntil(async () => (await textsIn(gus2, bob.m.fingerprint)).includes('bentornato'), 'risposta a Gus');
    expect(await textsIn(bob, gus1.m.fingerprint)).toEqual(['primo giorno', 'secondo giorno']);
  });

  it('un utente standard può reimpostare la sessione: lo storico resta, i messaggi tornano a passare', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'prima');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'prima');

    await alice.m.resyncContact(bob.m.fingerprint);
    await waitUntil(() => alice.m.listOutgoing().length === 0, 'richiesta di ripristino evasa');
    await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'code vuote');

    await alice.m.sendText(bob.m.fingerprint, 'dopo');
    await bob.m.sendText(alice.m.fingerprint, 'risposta');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('dopo'), 'dopo');
    await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).includes('risposta'), 'risposta');
    expect(await textsIn(bob, alice.m.fingerprint)).toEqual(['prima', 'dopo']);
    // Non è comparsa alcuna richiesta da confermare a mano.
    expect(bob.m.listIncoming()).toHaveLength(0);
    expect(alice.m.listIncoming()).toHaveLength(0);
  });

  it('una richiesta di ripristino con un\'altra chiave Signal viene respinta con un avviso', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'prima');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'prima');

    // Chi ha rubato la chiave di rete di Alice (ma non quella Signal) prova a rimpiazzare la sessione.
    alice.m.stop();
    const impostor = await rawClient(server, { identity: alice.identity });
    const core = new SignalCore(new MemoryStorage());
    await core.init();
    const bundle = await core.transaction(async (tx) => ({ result: (await tx.createBundle()).bundle }));
    const body = buildRequestBody(alice.identity, bob.identity.publicKey, {
      reqId: newId16().text,
      ts: Date.now(),
      kind: 'standard',
      name: 'Alice',
      text: '',
      resync: true,
      bundle,
    });
    impostor.send(bob.m.fingerprint, await seal(bob.identity.publicKey, encodeInner(InnerType.Request, alice.identity.publicKey, body)));
    await quiet(500);
    impostor.stop();

    expect(bob.events.some((e) => e.type === 'notice' && e.level === 'warn' && /sicurezza è cambiata/.test(e.text))).toBe(true);
    expect(bob.m.listIncoming()).toHaveLength(0);

    // La sessione vera non è stata toccata.
    const alice2 = await mk('Alice', { storage: alice.storage, identity: alice.identity });
    await alice2.m.sendText(bob.m.fingerprint, 'sono ancora io');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('sono ancora io'), 'sessione intatta');
  });

  it('una richiesta di ripristino ripresentata alla rete (replay) non rimpiazza di nuovo la sessione', async () => {
    const { alice, bob } = await pair();
    // Registriamo ciò che Alice manda in rete durante il ripristino.
    const wire: Uint8Array[] = [];
    const aClient = (alice.m as unknown as { client: { send: (to: string, payload: Uint8Array, cid?: string) => boolean } }).client;
    const aSend = aClient.send.bind(aClient);
    aClient.send = (to, payload, cid) => {
      wire.push(payload);
      return aSend(to, payload, cid);
    };
    await alice.m.resyncContact(bob.m.fingerprint);
    await waitUntil(() => alice.m.listOutgoing().length === 0, 'ripristino concluso');
    await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'code vuote');
    expect(wire.length).toBeGreaterThan(0);
    await alice.m.sendText(bob.m.fingerprint, 'dopo il ripristino');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('dopo il ripristino'), 'messaggio');
    // Aspetta che l'ack di Bob sia già partito e arrivato: da qui in poi Bob deve restare zitto.
    await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'tutto confermato');
    await quiet(100);

    // Bob non deve rispondere a nulla di ciò che gli viene rimandato.
    const bClient = (bob.m as unknown as { client: { send: (...a: unknown[]) => boolean } }).client;
    const bSend = bClient.send.bind(bClient);
    let bobSends = 0;
    bClient.send = (...args: unknown[]) => {
      bobSends++;
      return bSend(...args);
    };
    const before = bob.m.getContact(alice.m.fingerprint)!.lastResyncTs;
    const intruder = await rawClient(server);
    // La richiesta di ripristino (il primo invio) ripresentata: ignorata, Bob non risponde nulla.
    intruder.send(bob.m.fingerprint, wire[0]!);
    await quiet(500);
    expect(bobSends).toBe(0);
    expect(bob.m.getContact(alice.m.fingerprint)!.lastResyncTs).toBe(before);
    // Tutto il resto ripresentato: i messaggi già visti non si duplicano (al massimo si riconfermano).
    for (const payload of wire.slice(1)) intruder.send(bob.m.fingerprint, payload);
    await quiet(500);
    intruder.stop();
    expect(bob.m.getContact(alice.m.fingerprint)!.lastResyncTs).toBe(before);

    // La sessione corrente è quella di prima: la conversazione prosegue senza intoppi.
    await alice.m.sendText(bob.m.fingerprint, 'ancora');
    await bob.m.sendText(alice.m.fingerprint, 'ricevuto');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('ancora'), 'ancora');
    await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).includes('ricevuto'), 'ricevuto');
    expect(await textsIn(bob, alice.m.fingerprint)).toEqual(['dopo il ripristino', 'ancora']);
  });
});

describe('persistenza del motore (stesso storage, riavvio)', () => {
  it('dopo un riavvio i contatti, la sessione e le conversazioni continuano', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'prima del riavvio');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'consegnato');
    await alice.m.setLevel(bob.m.fingerprint, 'friend');

    const alice2 = await restartPeer(server, alice);
    peers.push(alice2);
    expect(alice2.m.listContacts()).toHaveLength(1);
    expect(alice2.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('friend');
    expect(await textsIn(bob, alice.m.fingerprint)).toEqual(['prima del riavvio']);

    await alice2.m.sendText(bob.m.fingerprint, 'dopo il riavvio');
    await bob.m.sendText(alice2.m.fingerprint, 'ricevuto');
    await waitUntil(async () => (await textsIn(bob, alice2.m.fingerprint)).includes('dopo il riavvio'), 'dopo il riavvio');
    await waitUntil(async () => (await textsIn(alice2, bob.m.fingerprint)).includes('ricevuto'), 'risposta');
  });

  it('una nuova identità ma lo stesso nome non è lo stesso contatto', async () => {
    const bob = await mk('Bob');
    const a1 = await mk('Alice');
    await befriend(a1, bob);
    const a2 = await mk('Alice', { identity: generateIdentity() });
    expect(a2.m.fingerprint).not.toBe(a1.m.fingerprint);
    await a2.m.requestContact(bob.m.userId, 'sono la nuova Alice');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta separata');
    expect(bob.m.listIncoming()[0]!.id).toBe(a2.m.fingerprint);
    expect(bob.m.listContacts()).toHaveLength(1);
  });
});
