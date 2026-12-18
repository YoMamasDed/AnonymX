import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { b64u } from '../src/core/bytes';
import { MemoryStorage } from '../src/core/storage';
import { Messenger, UserError } from '../src/domain/engine';
import { generateGuestToken, guestMaterial } from '../src/core/guest';
import { Clock, advanceUntil, befriend, fakePng, makePeer, quiet, settled, texts, type Peer, type PeerOptions } from './support/peers';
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

describe('richieste di contatto in modalità cieca', () => {
  it('arriva solo nome e testo; accettata, crea il contatto su entrambi i lati', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    await alice.m.setOwnImage('pfp', fakePng(), 'image/png');
    await alice.m.setProfile({ bio: 'La mia biografia privata' });

    await alice.m.requestContact(bob.m.userId, 'Ciao Bob, sono Alice');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta ricevuta');

    const req = bob.m.listIncoming()[0]!;
    expect(req.id).toBe(alice.m.fingerprint);
    expect(req.name).toBe('Alice');
    expect(req.kind).toBe('standard');
    expect(req.text).toBe('Ciao Bob, sono Alice');
    // Modalità cieca: né biografia né immagini hanno viaggiato.
    expect(JSON.stringify(req)).not.toContain('biografia');
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    expect(bob.m.listContacts()).toHaveLength(0);
    expect(alice.m.listOutgoing()).toHaveLength(1);

    await bob.m.acceptRequest(alice.m.fingerprint);
    await settled(alice, bob);

    const cA = alice.m.getContact(bob.m.fingerprint)!;
    const cB = bob.m.getContact(alice.m.fingerprint)!;
    expect(cA.name).toBe('Bob');
    expect(cB.name).toBe('Alice');
    expect(cA.levelIGive).toBe('unknown');
    expect(cB.levelIGive).toBe('unknown');
    expect(cA.levelTheyGive).toBe('unknown');
    expect(cB.levelTheyGive).toBe('unknown');
    expect(alice.m.listOutgoing()).toHaveLength(0);
    expect(bob.m.listIncoming()).toHaveLength(0);
    // Livello Sconosciuto: ancora nessuna immagine, anche dopo l'accettazione.
    expect(await bob.m.getContactImage(alice.m.fingerprint, 'pfp')).toBeUndefined();
    // Il numero di sicurezza è lo stesso sui due lati.
    const sn = alice.m.safetyNumberFor(bob.m.fingerprint)!;
    expect(sn).toMatch(/^\d{5}( \d{5}){11}$/);
    expect(bob.m.safetyNumberFor(alice.m.fingerprint)).toBe(sn);
  });

  it('rifiuta ID malformati, il proprio ID, richieste doppie e contatti già presenti', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');

    await expect(alice.m.requestContact('non è un id', 'x')).rejects.toBeInstanceOf(UserError);
    // Un solo carattere sbagliato: il checksum lo coglie.
    const id = bob.m.userId;
    const flipped = id.slice(0, 7) + (id[7] === 'A' ? 'B' : 'A') + id.slice(8);
    await expect(alice.m.requestContact(flipped, 'x')).rejects.toBeInstanceOf(UserError);
    await expect(alice.m.requestContact(alice.m.userId, 'x')).rejects.toThrow(/tuo ID/);

    await alice.m.requestContact(bob.m.userId, 'prima');
    await expect(alice.m.requestContact(bob.m.userId, 'seconda')).rejects.toThrow(/già inviato/);

    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta');
    await bob.m.acceptRequest(alice.m.fingerprint);
    await settled(alice, bob);
    await expect(alice.m.requestContact(bob.m.userId, 'terza')).rejects.toThrow(/già nella tua rubrica/);
    // Bob non può "richiedere" chi gli ha già scritto: deve accettare.
    const carol = await mk('Carol');
    await carol.m.requestContact(bob.m.userId, 'ciao');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta di Carol');
    await expect(bob.m.requestContact(carol.m.userId, 'ciao')).rejects.toThrow(/già inviato una richiesta/);
  });

  it('il testo della richiesta viene ripulito e accorciato', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    const nasty = 'Ciao‮​\u0007 sono io' + 'x'.repeat(500);
    await alice.m.requestContact(bob.m.userId, nasty);
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta');
    const text = bob.m.listIncoming()[0]!.text;
    expect([...text].length).toBeLessThanOrEqual(200);
    expect(text).toMatch(/^Ciao sono io/);
    // Nessun carattere di direzione, di larghezza zero o di controllo.
    expect(text).not.toMatch(/[‪-‮⁦-⁩​-‏\u0000-\u001F]/);
  });

  it('ignorare è silenzioso: la stessa richiesta rimandata non riappare', async () => {
    const clock = new Clock();
    const alice = await mk('Alice', { clock });
    const bob = await mk('Bob');
    const client = (alice.m as unknown as { client: { send: (...a: unknown[]) => boolean } }).client;
    const original = client.send.bind(client);
    let sends = 0;
    client.send = (...a: unknown[]) => {
      sends++;
      return original(...a);
    };

    await alice.m.requestContact(bob.m.userId, 'ciao');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta');
    await bob.m.ignoreRequest(alice.m.fingerprint);
    expect(bob.m.listIncoming()).toHaveLength(0);

    // Alice non vede alcun rifiuto: la richiesta resta "in attesa" e, scaduta l'attesa, viene rimandata.
    const before = sends;
    clock.advance(11 * 60_000);
    await waitUntil(() => sends > before, 'secondo invio della richiesta');
    await quiet(300);
    expect(bob.m.listIncoming()).toHaveLength(0);
    expect(alice.m.listOutgoing()).toHaveLength(1);
  });

  it('bloccare una richiesta scarta anche le successive, senza avvisare; sbloccando tornano', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    await alice.m.requestContact(bob.m.userId, 'ciao');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta');
    await bob.m.blockRequest(alice.m.fingerprint);
    expect(bob.m.listBlocked()).toEqual([alice.m.fingerprint]);

    const first = alice.m.listOutgoing()[0]!;
    await alice.m.cancelRequest(first.reqId);
    await alice.m.requestContact(bob.m.userId, 'ancora io');
    await quiet(400);
    expect(bob.m.listIncoming()).toHaveLength(0);

    await bob.m.unblockFingerprint(alice.m.fingerprint);
    expect(bob.m.listBlocked()).toEqual([]);
    const second = alice.m.listOutgoing()[0]!;
    await alice.m.cancelRequest(second.reqId);
    await alice.m.requestContact(bob.m.userId, 'e adesso?');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta dopo lo sblocco');
    expect(bob.m.listIncoming()[0]!.text).toBe('e adesso?');
  });

  it('con "accetta richieste" spento, le richieste sono scartate in silenzio', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob', { acceptRequests: false });
    await alice.m.requestContact(bob.m.userId, 'ciao');
    await quiet(400);
    expect(bob.m.listIncoming()).toHaveLength(0);
    expect(alice.m.listOutgoing()).toHaveLength(1);
  });

  it('annullare una richiesta la toglie dalla coda: chi torna online non la riceve', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    bob.m.stop();
    await alice.m.requestContact(bob.m.userId, 'ciao');
    const reqId = alice.m.listOutgoing()[0]!.reqId;
    await alice.m.cancelRequest(reqId);
    expect(alice.m.listOutgoing()).toHaveLength(0);
    expect(alice.m.pendingOutbox).toBe(0);
    const bob2 = await mk('Bob', { storage: bob.storage, identity: bob.identity });
    await quiet(400);
    expect(bob2.m.listIncoming()).toHaveLength(0);
  });

  it('richieste incrociate: nasce un solo contatto e la conversazione funziona', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    await Promise.all([alice.m.requestContact(bob.m.userId, 'da Alice'), bob.m.requestContact(alice.m.userId, 'da Bob')]);
    await settled(alice, bob);
    expect(alice.m.listContacts()).toHaveLength(1);
    expect(bob.m.listContacts()).toHaveLength(1);
    expect(alice.m.listIncoming()).toHaveLength(0);
    expect(bob.m.listIncoming()).toHaveLength(0);
    expect(alice.m.listOutgoing()).toHaveLength(0);
    expect(bob.m.listOutgoing()).toHaveLength(0);

    await alice.m.sendText(bob.m.fingerprint, 'funziona?');
    await bob.m.sendText(alice.m.fingerprint, 'sì');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).includes('funziona?'), 'messaggio a Bob');
    await waitUntil(async () => (await texts(alice, bob.m.fingerprint)).includes('sì'), 'messaggio ad Alice');
  });

  it('una richiesta vecchia di oltre 30 giorni viene scartata', async () => {
    const clock = new Clock(Date.now() - 31 * 86_400_000);
    const alice = await mk('Alice', { clock });
    const bob = await mk('Bob');
    await alice.m.requestContact(bob.m.userId, 'vecchia');
    await quiet(400);
    expect(bob.m.listIncoming()).toHaveLength(0);
  });
});

describe('ospiti e filtro anti-guest', () => {
  it('un ospite scrive a un utente standard con il nome derivato dalla sua chiave', async () => {
    const bob = await mk('Bob');
    const gus = await mk('Gus', { kind: 'guest' });
    expect(gus.m.getProfile().name).toMatch(/^[A-Z][a-z]+[A-Z][a-z]+\d{4}$/);
    await gus.m.requestContact(bob.m.userId, 'ciao, sono un ospite');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta da ospite');
    const req = bob.m.listIncoming()[0]!;
    expect(req.kind).toBe('guest');
    expect(req.name).toBe(gus.m.getProfile().name);
    await bob.m.acceptRequest(gus.m.fingerprint);
    await settled(gus, bob);
    expect(bob.m.getContact(gus.m.fingerprint)!.kind).toBe('guest');
    expect(gus.m.getContact(bob.m.fingerprint)!.kind).toBe('standard');
  });

  it('un ospite che si spaccia con un nome non derivato dalla sua chiave viene ignorato', async () => {
    const bob = await mk('Bob');
    const token = generateGuestToken();
    const real = guestMaterial(token).name;
    const fake = real === 'FinteVolpe0001' ? 'FinteVolpe0002' : 'FinteVolpe0001';
    const liar = await mk('Liar', { kind: 'guest', token, displayName: fake });
    await liar.m.requestContact(bob.m.userId, 'sono il capo');
    await quiet(500);
    expect(bob.m.listIncoming()).toHaveLength(0);
  });

  it('il filtro anti-guest impedisce che la richiesta arrivi; spento il filtro, arriva', async () => {
    const clock = new Clock();
    const bob = await mk('Bob', { acceptsGuests: false });
    const gus = await mk('Gus', { kind: 'guest', clock });
    await gus.m.requestContact(bob.m.userId, 'ciao');
    await quiet(500);
    expect(bob.m.listIncoming()).toHaveLength(0);
    // Dal lato dell'ospite nulla distingue "offline" da "rifiuta gli ospiti".
    expect(gus.m.listOutgoing()).toHaveLength(1);

    await bob.m.setSettings({ acceptsGuests: true });
    await advanceUntil(clock, 10 * 60_000, () => bob.m.listIncoming().length === 1, 'richiesta dopo la riapertura agli ospiti');
  });

  it('un utente standard non è bloccato dal filtro anti-guest di un altro standard', async () => {
    const bob = await mk('Bob', { acceptsGuests: false });
    const alice = await mk('Alice');
    await befriend(alice, bob);
    await alice.m.sendText(bob.m.fingerprint, 'passo lo stesso');
    await waitUntil(async () => (await texts(bob, alice.m.fingerprint)).length === 1, 'messaggio');
  });

  it('ospite con ospite: possono parlarsi', async () => {
    const g1 = await mk('G1', { kind: 'guest' });
    const g2 = await mk('G2', { kind: 'guest' });
    await befriend(g1, g2);
    await g1.m.sendText(g2.m.fingerprint, 'solo testo');
    await waitUntil(async () => (await texts(g2, g1.m.fingerprint)).includes('solo testo'), 'testo tra ospiti');
  });

  it('gli ospiti non hanno foto profilo né biografia', async () => {
    const gus = await mk('Gus', { kind: 'guest' });
    await expect(gus.m.setOwnImage('pfp', fakePng(), 'image/png')).rejects.toBeInstanceOf(UserError);
    const before = gus.m.getProfile();
    await gus.m.setProfile({ name: 'Altro', bio: 'bio' });
    const after = gus.m.getProfile();
    expect(after.name).toBe(before.name);
    expect(after.bio).toBe('');
  });
});

describe('apertura del motore', () => {
  it('lo stesso utente riaperto sugli stessi dati ritrova richieste e impostazioni', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    await alice.m.requestContact(bob.m.userId, 'ciao');
    await waitUntil(() => bob.m.listIncoming().length === 1, 'richiesta');
    await bob.m.setSettings({ acceptsGuests: false });
    bob.m.stop();

    const bob2 = await Messenger.open({
      storage: bob.storage,
      identity: bob.identity,
      kind: 'standard',
      displayName: 'Bob',
      serverUrl: server.url,
    });
    expect(bob2.listIncoming()).toHaveLength(1);
    expect(bob2.listIncoming()[0]!.id).toBe(alice.m.fingerprint);
    expect(bob2.getSettings().acceptsGuests).toBe(false);
    expect(b64u(bob.identity.publicKey)).toBe(b64u(bob2.identity.publicKey));
  });

  it('ogni utente ha un MemoryStorage separato', async () => {
    const a = await mk('A');
    const b = await mk('B');
    expect(a.storage).not.toBe(b.storage);
    expect(a.storage).toBeInstanceOf(MemoryStorage);
  });
});
