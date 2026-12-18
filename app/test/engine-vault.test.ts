/**
 * Il motore sopra il Vault cifrato vero (IndexedDB simulato con fake-indexeddb):
 * quello che finisce su disco non contiene testo in chiaro, e tutto sopravvive
 * a chiusura e riapertura con la password.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { generateIdentity } from '../src/core/identity';
import { Vault, dbNameFor } from '../src/core/vault';
import { Clock, allMessages, befriend, makePeer, quiet, textsIn, type Peer, type PeerOptions } from './support/peers';
import { startRealServer, waitUntil, type RunningServer } from './support/server';

const FAST = { argon2: { m: 8, t: 1, p: 1 } };
const PASSWORD = 'una password lunga e unica 123';

let server: RunningServer;
const peers: Peer[] = [];
let n = 0;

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

/** Tutto ciò che è in IndexedDB per quell'account, come testo (per cercarvi stringhe in chiaro). */
async function rawDump(username: string): Promise<string> {
  const db: IDBDatabase = await new Promise((res, rej) => {
    const r = indexedDB.open(dbNameFor(username));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const dump = async (store: string): Promise<string> => {
    const rows = await new Promise<unknown[]>((res) => {
      const r = db.transaction(store).objectStore(store).getAll();
      r.onsuccess = () => res(r.result);
    });
    const keys = await new Promise<unknown[]>((res) => {
      const r = db.transaction(store).objectStore(store).getAllKeys();
      r.onsuccess = () => res(r.result);
    });
    // Un Uint8Array si serializza con le sue cifre: basta a trovare una sottostringa in chiaro solo se esiste davvero.
    const asText = (v: unknown): string =>
      JSON.stringify(v, (_k, x: unknown) => (x instanceof Uint8Array ? Buffer.from(x).toString('latin1') + '|' + Buffer.from(x).toString('base64') : x));
    return asText({ keys, rows });
  };
  const out = (await dump('meta')) + (await dump('rows'));
  db.close();
  return out;
}

describe('motore sopra il Vault cifrato', () => {
  it('niente in chiaro su disco; chiusura, riapertura con password e la conversazione continua', async () => {
    const username = `alice-vault-${Date.now()}-${n++}`;
    const vault = await Vault.create(username, PASSWORD, FAST);
    const identity = generateIdentity();
    const aClock = new Clock();
    const bClock = new Clock();
    const alice = await mk('Alice', { storage: vault, identity, clock: aClock });
    const bob = await mk('Bob', { clock: bClock });
    await befriend(alice, bob, 'Ciao Bob, sono Alice');

    await alice.m.sendText(bob.m.fingerprint, 'parola segretissima uno');
    await bob.m.sendText(alice.m.fingerprint, 'parola segretissima due');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'Bob riceve');
    await waitUntil(async () => (await textsIn(alice, bob.m.fingerprint)).length === 1, 'Alice riceve');
    await waitUntil(() => alice.m.pendingOutbox === 0 && bob.m.pendingOutbox === 0, 'code vuote');

    const dump = await rawDump(username);
    expect(dump).not.toContain('parola segretissima');
    expect(dump).not.toContain('Ciao Bob');
    expect(dump).not.toContain(alice.m.fingerprint);
    expect(dump).not.toContain(bob.m.fingerprint);

    // Chiusura dell'app: motore fermo, vault bloccato.
    alice.m.stop();
    vault.lock();
    await bob.m.sendText(alice.m.fingerprint, 'scritto mentre eri via');
    await quiet(300);

    // Riapertura: password sbagliata no, giusta sì.
    await expect(Vault.unlock(username, 'password sbagliata', FAST)).rejects.toThrow();
    const vault2 = await Vault.unlock(username, PASSWORD, FAST);
    const alice2 = await mk('Alice', { storage: vault2, identity, clock: aClock });
    expect(alice2.m.listContacts()).toHaveLength(1);
    expect(await textsIn(alice2, bob.m.fingerprint)).toEqual(['parola segretissima due']);

    // Il messaggio rimasto in coda da Bob arriva alla riapertura (l'attesa scade con l'orologio di prova).
    for (let i = 0; i < 40 && !(await textsIn(alice2, bob.m.fingerprint)).includes('scritto mentre eri via'); i++) {
      bClock.advance(70_000);
      await quiet(60);
    }
    expect(await textsIn(alice2, bob.m.fingerprint)).toContain('scritto mentre eri via');

    // E la sessione cifrata, salvata nel vault, regge ancora nei due sensi.
    await alice2.m.sendText(bob.m.fingerprint, 'dopo la riapertura');
    await waitUntil(async () => (await textsIn(bob, alice2.m.fingerprint)).includes('dopo la riapertura'), 'dopo la riapertura');
  });

  it('la cancellazione reciproca sul vault elimina i messaggi e ruota le chiavi', async () => {
    const username = `alice-wipe-${Date.now()}-${n++}`;
    const vault = await Vault.create(username, PASSWORD, FAST);
    const alice = await mk('Alice', { storage: vault, identity: generateIdentity() });
    const bob = await mk('Bob');
    await befriend(alice, bob);
    await alice.m.sendText(bob.m.fingerprint, 'da cancellare');
    await waitUntil(async () => (await textsIn(bob, alice.m.fingerprint)).length === 1, 'consegnato');
    await waitUntil(() => alice.m.pendingOutbox === 0, 'ack');

    // Copia dei record cifrati PRIMA della cancellazione, per verificare che poi non servano più a nulla.
    const headerBefore = await rawDump(username);

    await bob.m.requestWipe(alice.m.fingerprint);
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)?.pendingWipe?.initiator === 'them', 'richiesta ad Alice');
    await alice.m.respondWipe(bob.m.fingerprint, true);
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.pendingWipe === null, 'Bob riceve la conferma');

    const msgs = await allMessages(alice, bob.m.fingerprint);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.kind).toBe('system');
    // Le chiavi sono state ruotate: l'intestazione cifrata del vault è cambiata.
    const headerAfter = await rawDump(username);
    expect(headerAfter).not.toBe(headerBefore);

    // Il vault è ancora apribile con la stessa password e la chat è vuota.
    alice.m.stop();
    vault.lock();
    const again = await Vault.unlock(username, PASSWORD, FAST);
    const alice2 = await mk('Alice', { storage: again, identity: alice.identity });
    const after = await allMessages(alice2, bob.m.fingerprint);
    expect(after.filter((m) => m.kind === 'text')).toHaveLength(0);
  });
});
