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
  agreeLevel,
  allMessages,
  befriend,
  fakeJpeg,
  fakePng,
  forgeSend,
  internals,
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

function fakeGif(size: number, salt = 1): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00]);
  for (let i = 10; i < size; i++) b[i] = (i * salt) & 0xff;
  return b;
}

describe('livelli e foto profilo', () => {
  it('le foto si scambiano solo se entrambi si considerano almeno Amici, e spariscono se la fiducia viene tolta', async () => {
    const { alice, bob } = await pair();
    const png = fakePng(80);
    const jpg = fakeJpeg(90);
    await alice.m.setOwnImage('pfp', png, 'image/png');
    await bob.m.setOwnImage('pfp', jpg, 'image/jpeg');

    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Bob riceve la richiesta di Alice');
    await quiet(300);
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    expect(await alice.m.getContactImage(bob.m.fingerprint, 'pfp')).toBeUndefined();

    await bob.m.respondLevel(alice.m.fingerprint, true);
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'pfp')) !== undefined, 'Bob riceve la foto di Alice');
    await waitUntil(async () => (await alice.m.getContactImage(bob.m.fingerprint, 'pfp')) !== undefined, 'Alice riceve la foto di Bob');
    const seen = (await bob.m.getContactImage(alice.m.fingerprint, 'pfp'))!;
    expect(seen.mime).toBe('image/png');
    expect(sameBytes(seen.data, png)).toBe(true);
    const seenByAlice = (await alice.m.getContactImage(bob.m.fingerprint, 'pfp'))!;
    expect(seenByAlice.mime).toBe('image/jpeg');
    expect(sameBytes(seenByAlice.data, jpg)).toBe(true);
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('friend');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('friend');

    await bob.m.setLevel(alice.m.fingerprint, 'unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('unknown');
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    expect(bob.m.getContact(alice.m.fingerprint)!.hasPfp).toBe(false);
    await waitUntil(async () => (await alice.m.getContactImage(bob.m.fingerprint, 'pfp')) === undefined, 'la foto di Bob esce dal vista di Alice');
    expect(alice.m.getContact(bob.m.fingerprint)!.hasPfp).toBe(false);

    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Alice riceve la richiesta di Bob');
    await alice.m.respondLevel(bob.m.fingerprint, true);
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'pfp')) !== undefined, 'la foto di Alice torna');
    await waitUntil(async () => (await alice.m.getContactImage(bob.m.fingerprint, 'pfp')) !== undefined, 'la foto di Bob torna');
  });

  it('togliere la propria foto la toglie anche ai contatti; cambiare nome e biografia si propaga', async () => {
    const { alice, bob } = await pair();
    await agreeLevel(alice, bob, 'friend');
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
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakePng(64)), rev: 9 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'il messaggio è stato consumato e confermato');
    await agreeLevel(alice, bob, 'friend');
    await quiet(300);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    expect(bob.m.getContact(alice.m.fingerprint)!.hasPfp).toBe(false);
  });

  it('immagini con tipo dichiarato falso, troppo grandi o di formato non ammesso vengono scartate', async () => {
    const { alice, bob } = await pair();
    await agreeLevel(alice, bob, 'friend');
    const good = fakePng(64);
    await alice.m.setOwnImage('pfp', good, 'image/png');
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'pfp')) !== undefined, 'foto valida ricevuta');

    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakeJpeg(64)), rev: 99 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/png', data: b64(fakePng(LIMITS.imageBytes + 1)), rev: 99 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/svg+xml', data: b64(new TextEncoder().encode('<svg onload=alert(1)>')), rev: 99 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/png', data: b64(new Uint8Array(40).fill(1)), rev: 99 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'tutto consumato');

    const still = (await bob.m.getContactImage(alice.m.fingerprint, 'pfp'))!;
    expect(sameBytes(still.data, good)).toBe(true);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'banner')).toBeUndefined();
  });
});

describe('cornici e GIF animate del profilo', () => {
  it('la cornice si scambia solo tra amici reciproci e sparisce togliendo la fiducia', async () => {
    const { alice, bob } = await pair();
    await alice.m.setOwnFrame('a-07');
    await quiet(300);
    expect(bob.m.getContactFrame(alice.m.fingerprint)).toBe('');

    await agreeLevel(alice, bob, 'friend');
    await waitUntil(() => bob.m.getContactFrame(alice.m.fingerprint) === 'a-07', 'Bob vede la cornice di Alice');
    expect(bob.m.getContact(alice.m.fingerprint)!.frame).toBe('a-07');

    await bob.m.setOwnFrame('f-05');
    await waitUntil(() => alice.m.getContactFrame(bob.m.fingerprint) === 'f-05', 'Alice vede la cornice di Bob');

    await alice.m.setOwnFrame('f-12');
    await waitUntil(() => bob.m.getContactFrame(alice.m.fingerprint) === 'f-12', 'cornice aggiornata');
    await alice.m.setOwnFrame(null);
    await waitUntil(() => bob.m.getContactFrame(alice.m.fingerprint) === '', 'cornice rimossa');
    expect(bob.m.getContact(alice.m.fingerprint)!.frame).toBe('');
    await alice.m.setOwnFrame('a-20');
    await waitUntil(() => bob.m.getContactFrame(alice.m.fingerprint) === 'a-20', 'cornice impostata di nuovo');

    await bob.m.setLevel(alice.m.fingerprint, 'unknown');
    expect(bob.m.getContactFrame(alice.m.fingerprint)).toBe('');
    expect(bob.m.getContact(alice.m.fingerprint)!.frame).toBe('');
    await waitUntil(() => alice.m.getContactFrame(bob.m.fingerprint) === '', 'la cornice di Bob esce dalla vista di Alice');
    expect(alice.m.getContact(bob.m.fingerprint)!.frame).toBe('');

    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Alice riceve la richiesta di Bob');
    await alice.m.respondLevel(bob.m.fingerprint, true);
    await waitUntil(() => bob.m.getContactFrame(alice.m.fingerprint) === 'a-20', 'la cornice di Alice torna');
    await waitUntil(() => alice.m.getContactFrame(bob.m.fingerprint) === 'f-05', 'la cornice di Bob torna');
  });

  it('il destinatario scarta cornici non permesse o malformate, e il mittente non può usarle da ospite', async () => {
    const { alice, bob } = await pair();
    await forgeSend(alice, bob.m.fingerprint, { k: 'frame', id: 'a-01', rev: 99 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'messaggio consumato');
    await agreeLevel(alice, bob, 'friend');
    await quiet(300);
    expect(bob.m.getContactFrame(alice.m.fingerprint)).toBe('');
    expect(bob.m.getContact(alice.m.fingerprint)!.frame).toBe('');

    await expect(alice.m.setOwnFrame('Cornice!')).rejects.toBeInstanceOf(UserError);
    await expect(alice.m.setOwnFrame('x'.repeat(40))).rejects.toThrow(/Cornice non valida/);
    await alice.m.setOwnFrame('f-01');
    expect(alice.m.getProfile().frame).toBe('f-01');
    const rev = alice.m.getProfile().rev;
    await alice.m.setOwnFrame('f-01');
    expect(alice.m.getProfile().rev).toBe(rev);

    const gus = await mk('Gus', { kind: 'guest' });
    await expect(gus.m.setOwnFrame('f-01')).rejects.toThrow(/ospiti/);
  });

  it('una GIF animata grande viaggia a blocchi e viene riassemblata integra', async () => {
    const { alice, bob } = await pair();
    await agreeLevel(alice, bob, 'friend');
    const big = fakeGif(70_000);
    expect(big.length).toBeGreaterThan(LIMITS.imageChunkBytes * 2);
    expect(big.length).toBeLessThanOrEqual(LIMITS.animatedBytes);
    await alice.m.setOwnImage('banner', big, 'image/gif');
    expect(alice.m.getProfile().bannerMime).toBe('image/gif');

    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'banner')) !== undefined, 'Bob riceve la GIF animata');
    const seen = (await bob.m.getContactImage(alice.m.fingerprint, 'banner'))!;
    expect(seen.mime).toBe('image/gif');
    expect(sameBytes(seen.data, big)).toBe(true);
    expect(bob.m.getContact(alice.m.fingerprint)!.hasBanner).toBe(true);

    const small = fakeGif(400, 3);
    await alice.m.setOwnImage('pfp', small, 'image/gif');
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'pfp')) !== undefined, 'Bob riceve la GIF piccola');
    const seenPfp = (await bob.m.getContactImage(alice.m.fingerprint, 'pfp'))!;
    expect(sameBytes(seenPfp.data, small)).toBe(true);
  });

  it('blocchi incompleti, manomessi o con numero errato non producono alcuna immagine', async () => {
    const { alice, bob } = await pair();
    await agreeLevel(alice, bob, 'friend');
    const part = LIMITS.imageChunkBytes;
    const gif = fakeGif(part * 2, 5);
    const c0 = gif.subarray(0, part);
    const c1 = gif.subarray(part);
    const bad = new Uint8Array(c0);
    bad[0] = 0x00;

    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/gif', data: b64(c0), rev: 50, part: 0, parts: 2 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'primo blocco consumato');
    await quiet(200);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'banner')).toBeUndefined();

    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/gif', data: b64(bad), rev: 51, part: 0, parts: 2 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/gif', data: b64(c1), rev: 51, part: 1, parts: 2 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'blocchi manomessi consumati');
    await quiet(200);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'banner')).toBeUndefined();
    expect(bob.m.getContact(alice.m.fingerprint)!.hasBanner).toBe(false);

    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/gif', data: b64(c0), rev: 52, part: 0, parts: 3 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/gif', data: b64(c1), rev: 52, part: 2, parts: 3 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'blocchi con indice mancante consumati');
    await quiet(200);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'banner')).toBeUndefined();

    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/gif', data: b64(c0), rev: 53, part: 0, parts: 2 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'banner', mime: 'image/gif', data: b64(c1), rev: 53, part: 1, parts: 2 });
    await waitUntil(async () => (await bob.m.getContactImage(alice.m.fingerprint, 'banner')) !== undefined, 'blocchi corretti riassemblati');
    expect(sameBytes((await bob.m.getContactImage(alice.m.fingerprint, 'banner'))!.data, gif)).toBe(true);
  });

  it('una GIF a blocchi non permessa o con tipo sbagliato viene ignorata', async () => {
    const { alice, bob } = await pair();
    const part = LIMITS.imageChunkBytes;
    const gif = fakeGif(part * 2, 9);
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/gif', data: b64(gif.subarray(0, part)), rev: 1, part: 0, parts: 2 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/gif', data: b64(gif.subarray(part)), rev: 1, part: 1, parts: 2 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'consumato');
    await agreeLevel(alice, bob, 'friend');
    await quiet(300);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();

    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(gif.subarray(0, part)), rev: 7, part: 0, parts: 2 });
    await forgeSend(alice, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(gif.subarray(part)), rev: 7, part: 1, parts: 2 });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'consumato');
    await quiet(200);
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
  });
});

describe('Amico Fidato', () => {
  it('richiede il numero di sicurezza verificato; togliendo la verifica il livello scende ad Amico', async () => {
    const { alice, bob } = await pair();
    await expect(alice.m.setLevel(bob.m.fingerprint, 'trusted')).rejects.toBeInstanceOf(UserError);
    await expect(alice.m.setLevel(bob.m.fingerprint, 'trusted')).rejects.toThrow(/numero di sicurezza/);

    await alice.m.setVerified(bob.m.fingerprint, true);
    await alice.m.setLevel(bob.m.fingerprint, 'trusted');
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(alice.m.getContact(bob.m.fingerprint)!.pendingLevel).toMatchObject({ level: 'trusted', initiator: 'me' });
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Bob riceve la richiesta di Amico Fidato');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('unknown');
    await bob.m.respondLevel(alice.m.fingerprint, true);
    await waitUntil(
      () => alice.m.getContact(bob.m.fingerprint)!.levelIGive === 'trusted' && bob.m.getContact(alice.m.fingerprint)!.levelTheyGive === 'trusted',
      'Bob vede Amico Fidato',
    );
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('trusted');
    expect(alice.m.getContact(bob.m.fingerprint)!.pendingLevel).toBeNull();

    await alice.m.setVerified(bob.m.fingerprint, false);
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('friend');
    expect(alice.m.getContact(bob.m.fingerprint)!.levelTheyGive).toBe('friend');
    await waitUntil(
      () => bob.m.getContact(alice.m.fingerprint)!.levelTheyGive === 'friend' && bob.m.getContact(alice.m.fingerprint)!.levelIGive === 'friend',
      'Bob vede il livello sceso',
    );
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

    await forgeSend(gus, bob.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakePng(64)), rev: 5 });
    await waitUntil(() => gus.m.pendingOutbox === 0, 'consumato');
    expect(await bob.m.getContactImage(gus.m.fingerprint, 'pfp')).toBeUndefined();
    expect(bob.m.getContact(gus.m.fingerprint)!.hasPfp).toBe(false);

    await forgeSend(bob, gus.m.fingerprint, { k: 'img', slot: 'pfp', mime: 'image/png', data: b64(fakePng(64)), rev: 5 });
    await waitUntil(() => bob.m.pendingOutbox === 0, 'consumato');
    expect(await gus.m.getContactImage(bob.m.fingerprint, 'pfp')).toBeUndefined();
    expect(gus.m.getContact(bob.m.fingerprint)!.hasPfp).toBe(false);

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

    const gus2 = await mk('Gus', { kind: 'guest', token: gus1.token! });
    expect(gus2.m.fingerprint).toBe(gus1.m.fingerprint);
    expect(gus2.m.listContacts()).toHaveLength(0);
    await gus2.m.requestContact(bob.m.userId, 'sono io, di nuovo');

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
    await quiet(80);

    await alice.m.resyncContact(bob.m.fingerprint);
    await waitUntil(() => alice.m.listOutgoing().length === 0, 'richiesta di ripristino evasa', 12_000);
    await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'code vuote', 12_000);

    await alice.m.sendText(bob.m.fingerprint, 'dopo');
    await bob.m.sendText(alice.m.fingerprint, 'risposta');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('dopo'), 'dopo');
    await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).includes('risposta'), 'risposta');
    expect(await textsIn(bob, alice.m.fingerprint)).toEqual(['prima', 'dopo']);
    expect(bob.m.listIncoming()).toHaveLength(0);
    expect(alice.m.listIncoming()).toHaveLength(0);
  });

  it('ripristino mentre una conferma è ancora in volo: le code si svuotano senza aspettare la scadenza', async () => {
    const { alice, bob } = await pair();
    const client = internals(bob.m).client!;
    const realSend = client.send.bind(client);
    client.send = () => true;
    await alice.m.sendText(bob.m.fingerprint, 'prima');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'prima');
    await quiet(150);
    client.send = realSend;
    await alice.m.resyncContact(bob.m.fingerprint);
    await waitUntil(() => alice.m.listOutgoing().length === 0, 'richiesta di ripristino evasa', 12_000);
    await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'code vuote', 12_000);
    const prima = (await allMessages(alice, bob.m.fingerprint)).find((m) => m.text === 'prima');
    expect(prima?.status).toBe('failed');
    await alice.m.sendText(bob.m.fingerprint, 'dopo');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('dopo'), 'dopo');
    expect(await textsIn(bob, alice.m.fingerprint)).toEqual(['prima', 'dopo']);
  });

  it('una richiesta di ripristino con un\'altra chiave Signal viene respinta con un avviso', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'prima');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'prima');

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

    const alice2 = await mk('Alice', { storage: alice.storage, identity: alice.identity });
    await alice2.m.sendText(bob.m.fingerprint, 'sono ancora io');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('sono ancora io'), 'sessione intatta');
  });

  it('una richiesta di ripristino ripresentata alla rete (replay) non rimpiazza di nuovo la sessione', async () => {
    const { alice, bob } = await pair();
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
    await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'tutto confermato');
    await quiet(100);

    const bClient = (bob.m as unknown as { client: { send: (...a: unknown[]) => boolean } }).client;
    const bSend = bClient.send.bind(bClient);
    let bobSends = 0;
    bClient.send = (...args: unknown[]) => {
      bobSends++;
      return bSend(...args);
    };
    const before = bob.m.getContact(alice.m.fingerprint)!.lastResyncTs;
    const intruder = await rawClient(server);
    intruder.send(bob.m.fingerprint, wire[0]!);
    await quiet(500);
    expect(bobSends).toBe(0);
    expect(bob.m.getContact(alice.m.fingerprint)!.lastResyncTs).toBe(before);
    for (const payload of wire.slice(1)) intruder.send(bob.m.fingerprint, payload);
    await quiet(500);
    intruder.stop();
    expect(bob.m.getContact(alice.m.fingerprint)!.lastResyncTs).toBe(before);

    await alice.m.sendText(bob.m.fingerprint, 'ancora');
    await bob.m.sendText(alice.m.fingerprint, 'ricevuto');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).includes('ancora'), 'ancora');
    await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).includes('ricevuto'), 'ricevuto');
    expect(await textsIn(bob, alice.m.fingerprint)).toEqual(['dopo il ripristino', 'ancora']);
  });
});

describe('richiesta di livello: salire serve a due, scendere basta uno', () => {
  it('alzare il livello invia una richiesta e cambia per entrambi solo dopo l\'accettazione', async () => {
    const { alice, bob } = await pair();
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(alice.m.getContact(bob.m.fingerprint)!.levelTheyGive).toBe('unknown');
    expect(alice.m.getContact(bob.m.fingerprint)!.pendingLevel).toMatchObject({ level: 'friend', initiator: 'me' });

    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Bob riceve la richiesta');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('unknown');
    expect(bob.events.some((e) => e.type === 'notice' && /livello di fiducia ad Amico per entrambi/.test(e.text))).toBe(true);
    await quiet(250);
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('unknown');

    await bob.m.respondLevel(alice.m.fingerprint, true);
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('friend');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('friend');
    expect(bob.m.getContact(alice.m.fingerprint)!.pendingLevel).toBeNull();
    await waitUntil(
      () =>
        alice.m.getContact(bob.m.fingerprint)!.levelIGive === 'friend' &&
        alice.m.getContact(bob.m.fingerprint)!.levelTheyGive === 'friend' &&
        alice.m.getContact(bob.m.fingerprint)!.pendingLevel === null,
      'Alice riceve l\'accettazione',
    );
    expect(alice.events.some((e) => e.type === 'notice' && /ha accettato: il livello di fiducia è ora Amico per entrambi/.test(e.text))).toBe(true);
    await expect(bob.m.respondLevel(alice.m.fingerprint, true)).rejects.toBeInstanceOf(UserError);
  });

  it('un rifiuto lascia il livello com\'era e avvisa chi ha chiesto', async () => {
    const { alice, bob } = await pair();
    await agreeLevel(alice, bob, 'friend');
    await alice.m.setLevel(bob.m.fingerprint, 'unknown');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.levelIGive === 'unknown', 'Bob torna a Sconosciuto');

    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Bob riceve la richiesta');
    await bob.m.respondLevel(alice.m.fingerprint, false);
    expect(bob.m.getContact(alice.m.fingerprint)!.pendingLevel).toBeNull();
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.pendingLevel === null, 'Alice riceve il rifiuto');
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(alice.m.getContact(bob.m.fingerprint)!.levelTheyGive).toBe('unknown');
    expect(alice.events.some((e) => e.type === 'notice' && /ha rifiutato la richiesta/.test(e.text))).toBe(true);

    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'seconda richiesta');
    expect(bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.level).toBe('friend');
  });

  it('abbassare il livello è immediato, vale per entrambi e annulla la richiesta in attesa', async () => {
    const { alice, bob } = await pair();
    await agreeLevel(alice, bob, 'friend');
    await alice.m.setVerified(bob.m.fingerprint, true);
    await alice.m.setLevel(bob.m.fingerprint, 'trusted');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.level === 'trusted', 'Bob riceve la richiesta di Amico Fidato');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('friend');

    await bob.m.setLevel(alice.m.fingerprint, 'unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.pendingLevel).toBeNull();
    await waitUntil(
      () =>
        alice.m.getContact(bob.m.fingerprint)!.levelIGive === 'unknown' &&
        alice.m.getContact(bob.m.fingerprint)!.levelTheyGive === 'unknown' &&
        alice.m.getContact(bob.m.fingerprint)!.pendingLevel === null,
      'Alice vede il livello sceso e la richiesta annullata',
    );
    await quiet(150);
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    await expect(bob.m.respondLevel(alice.m.fingerprint, true)).rejects.toBeInstanceOf(UserError);
  });

  it('chi ha inviato la richiesta può annullarla; chi la riceve no', async () => {
    const { alice, bob } = await pair();
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Bob riceve la richiesta');
    await expect(bob.m.cancelLevelRequest(alice.m.fingerprint)).rejects.toBeInstanceOf(UserError);

    await alice.m.cancelLevelRequest(bob.m.fingerprint);
    expect(alice.m.getContact(bob.m.fingerprint)!.pendingLevel).toBeNull();
    expect(alice.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('unknown');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel === null, 'Bob vede la richiesta annullata');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelTheyGive).toBe('unknown');
    await expect(alice.m.cancelLevelRequest(bob.m.fingerprint)).rejects.toBeInstanceOf(UserError);

    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.level === 'friend', 'nuova richiesta dopo l\'annullamento');
  });

  it('una richiesta in arrivo mentre ne ho una mia in attesa viene declinata', async () => {
    const { alice, bob } = await pair();
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Bob riceve la richiesta');
    await expect(bob.m.setLevel(alice.m.fingerprint, 'friend')).rejects.toThrow(/richiesta di livello da confermare/);

    await forgeSend(bob, alice.m.fingerprint, { k: 'lvlreq', level: 'friend' });
    await waitUntil(() => alice.m.pendingOutbox === 0, 'la richiesta di Bob è stata consumata');
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    await waitUntil(
      () =>
        bob.m.getContact(alice.m.fingerprint)!.pendingLevel === null &&
        alice.m.getContact(bob.m.fingerprint)!.pendingLevel?.initiator === 'me' &&
        alice.m.getContact(bob.m.fingerprint)!.levelIGive === 'unknown',
      'Bob riceve il rifiuto della sua richiesta',
    );
    await alice.m.cancelLevelRequest(bob.m.fingerprint);
    await quiet(150);
    expect(bob.m.getContact(alice.m.fingerprint)!.levelIGive).toBe('unknown');
    expect(bob.m.getContact(alice.m.fingerprint)!.pendingLevel).toBeNull();
  });
});

describe('persistenza del motore (stesso storage, riavvio)', () => {
  it('dopo un riavvio i contatti, la sessione e le conversazioni continuano', async () => {
    const { alice, bob } = await pair();
    await alice.m.sendText(bob.m.fingerprint, 'prima del riavvio');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'consegnato');
    await alice.m.setLevel(bob.m.fingerprint, 'friend');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingLevel?.initiator === 'them', 'Bob riceve la richiesta');

    const alice2 = await restartPeer(server, alice);
    peers.push(alice2);
    expect(alice2.m.getContact(bob.m.fingerprint)!.pendingLevel).toMatchObject({ level: 'friend', initiator: 'me' });
    await bob.m.respondLevel(alice2.m.fingerprint, true);
    await waitUntil(
      () => alice2.m.getContact(bob.m.fingerprint)!.levelIGive === 'friend' && bob.m.getContact(alice2.m.fingerprint)!.levelTheyGive === 'friend',
      'la richiesta sopravvive al riavvio',
    );

    const alice3 = await restartPeer(server, alice2);
    peers.push(alice3);
    expect(alice3.m.getContact(bob.m.fingerprint)!.levelIGive).toBe('friend');
    expect(alice3.m.getContact(bob.m.fingerprint)!.pendingLevel).toBeNull();
    await alice3.m.sendText(bob.m.fingerprint, 'dopo il riavvio');
    await bob.m.sendText(alice3.m.fingerprint, 'ricevuto');
    await waitUntil(async () => (await textsIn(bob, alice3.m.fingerprint)).includes('dopo il riavvio'), 'dopo il riavvio');
    await waitUntil(async () => (await textsIn(alice3, bob.m.fingerprint)).includes('ricevuto'), 'risposta');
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
