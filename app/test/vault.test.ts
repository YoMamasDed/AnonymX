import { afterEach, describe, expect, it, vi } from 'vitest';

import { utf8 } from '../src/core/bytes';
import { DAY_MS, destroyExpiredVaults } from '../src/core/expiry';
import { Vault, VaultAuthError, VaultBusyError, VaultCorruptError, VaultExistsError, dbNameFor } from '../src/core/vault';

const FAST = { argon2: { m: 8, t: 1, p: 1 } };
let counter = 0;
const uname = () => `utente-${Date.now()}-${counter++}`;

async function rawRows(username: string): Promise<{ keys: string[]; rows: Array<{ tag: string; iv: Uint8Array; ct: Uint8Array }> }> {
  const db: IDBDatabase = await new Promise((res, rej) => {
    const r = indexedDB.open(dbNameFor(username));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const store = db.transaction('rows').objectStore('rows');
  const keys: string[] = await new Promise((res) => {
    const r = store.getAllKeys();
    r.onsuccess = () => res(r.result as string[]);
  });
  const rows: any[] = await new Promise((res) => {
    const r = store.getAll();
    r.onsuccess = () => res(r.result);
  });
  db.close();
  return { keys, rows };
}

async function rawPut(username: string, key: string, row: unknown): Promise<void> {
  const db: IDBDatabase = await new Promise((res, rej) => {
    const r = indexedDB.open(dbNameFor(username));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = db.transaction('rows', 'readwrite');
  tx.objectStore('rows').put(row, key);
  await new Promise<void>((res) => (tx.oncomplete = () => res()));
  db.close();
}

describe('vault: ciclo di vita', () => {
  it('crea, scrive, rilegge, e dopo il blocco si sblocca con la stessa password', async () => {
    const u = uname();
    const v = await Vault.create(u, 'password giusta', FAST);
    await v.put('contacts', 'a', { name: 'Alice', key: Uint8Array.of(1, 2, 3), n: 5 });
    expect(await v.get('contacts', 'a')).toEqual({ name: 'Alice', key: Uint8Array.of(1, 2, 3), n: 5 });
    expect(await v.get('contacts', 'assente')).toBeUndefined();
    v.lock();
    expect(v.isLocked).toBe(true);
    await expect(v.get('contacts', 'a')).rejects.toThrow();

    const again = await Vault.unlock(u, 'password giusta', FAST);
    expect(await again.get('contacts', 'a')).toEqual({ name: 'Alice', key: Uint8Array.of(1, 2, 3), n: 5 });
    again.lock();
  });

  it('password sbagliata e utente inesistente sono lo stesso errore', async () => {
    const u = uname();
    (await Vault.create(u, 'giusta', FAST)).lock();
    await expect(Vault.unlock(u, 'sbagliata', FAST)).rejects.toBeInstanceOf(VaultAuthError);
    await expect(Vault.unlock(uname(), 'giusta', FAST)).rejects.toBeInstanceOf(VaultAuthError);
    // E non lascia un database vuoto per il nome inesistente.
    const ghost = uname();
    await expect(Vault.unlock(ghost, 'x', FAST)).rejects.toBeInstanceOf(VaultAuthError);
    expect(await Vault.exists(ghost)).toBe(false);
  });

  it('non permette di ricreare un account esistente', async () => {
    const u = uname();
    (await Vault.create(u, 'a', FAST)).lock();
    await expect(Vault.create(u, 'b', FAST)).rejects.toBeInstanceOf(VaultExistsError);
    expect(await Vault.exists(u)).toBe(true);
  });

  it('il nome utente è normalizzato (maiuscole, spazi, Unicode composto/scomposto)', async () => {
    const u = uname();
    (await Vault.create(`  ${u.toUpperCase()} `, 'pw', FAST)).lock();
    (await Vault.unlock(u, 'pw', FAST)).lock();
    expect(dbNameFor('é')).toBe(dbNameFor('é'));
  });

  it('destroy cancella tutto', async () => {
    const u = uname();
    (await Vault.create(u, 'pw', FAST)).lock();
    await Vault.destroy(u);
    expect(await Vault.exists(u)).toBe(false);
    await expect(Vault.unlock(u, 'pw', FAST)).rejects.toBeInstanceOf(VaultAuthError);
  });

  it('verifyPassword conferma o respinge senza effetti', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    expect(await v.verifyPassword('pw')).toBe(true);
    expect(await v.verifyPassword('no')).toBe(false);
    v.lock();
  });
});

describe('vault: cosa finisce su disco', () => {
  it('niente in chiaro: né valori, né nomi di tabella, né id, né nome utente', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    await v.put('contacts', 'id-molto-riconoscibile', { name: 'SEGRETISSIMO-NOME', note: 'testo riservato' });
    await v.putBlob('media', 'foto-1', utf8('CONTENUTO-BINARIO-RISERVATO'));
    v.lock();

    const { keys, rows } = await rawRows(u);
    expect(rows).toHaveLength(2);
    const dump = JSON.stringify({ keys, rows: rows.map((r) => ({ tag: r.tag, iv: [...r.iv], ct: [...r.ct] })) });
    const bytes = Buffer.concat(rows.map((r) => Buffer.from(r.ct)));
    for (const needle of ['SEGRETISSIMO', 'testo riservato', 'CONTENUTO-BINARIO', 'contacts', 'media', 'id-molto-riconoscibile', 'foto-1']) {
      expect(dump.includes(needle)).toBe(false);
      expect(bytes.includes(Buffer.from(needle))).toBe(false);
    }
    expect(dbNameFor(u)).not.toContain(u);
    expect(dbNameFor(u)).toMatch(/^ax1-[0-9a-f]{32}$/);
    // Gli id sono opachi e di lunghezza fissa (HMAC-SHA256 in base64url).
    for (const k of keys) expect(k).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('lo stesso valore scritto due volte produce ciphertext diversi', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    await v.put('t', 'x', { a: 1 });
    const first = (await rawRows(u)).rows[0]!;
    await v.put('t', 'x', { a: 1 });
    const second = (await rawRows(u)).rows[0]!;
    expect(Buffer.from(first.ct).equals(Buffer.from(second.ct))).toBe(false);
    v.lock();
  });
});

describe('vault: integrità', () => {
  it('un byte alterato nel ciphertext viene rilevato', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    await v.put('t', 'x', { a: 1 });
    const { keys, rows } = await rawRows(u);
    const bad = { ...rows[0]!, ct: rows[0]!.ct.slice() };
    bad.ct[3]! ^= 1;
    await rawPut(u, keys[0]!, bad);
    await expect(v.get('t', 'x')).rejects.toBeInstanceOf(VaultCorruptError);
    v.lock();
  });

  it('scambiare due righe di posto viene rilevato (AAD legata alla chiave)', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    await v.put('t', 'uno', { n: 1 });
    await v.put('t', 'due', { n: 2 });
    const { keys, rows } = await rawRows(u);
    await rawPut(u, keys[0]!, rows[1]!);
    await rawPut(u, keys[1]!, rows[0]!);
    await expect(v.get('t', 'uno')).rejects.toBeInstanceOf(VaultCorruptError);
    await expect(v.get('t', 'due')).rejects.toBeInstanceOf(VaultCorruptError);
    v.lock();
  });

  it('spostare una riga in un\'altra tabella viene rilevato', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    await v.put('a', 'x', { n: 1 });
    await v.put('b', 'x', { n: 2 });
    const { keys, rows } = await rawRows(u);
    // Il contenuto cifrato di una riga messo sotto la chiave e l'etichetta dell'altra tabella
    // (l'ordine delle righe dipende dalle chiavi opache, quindi non sappiamo quale sia quale).
    await rawPut(u, keys[1]!, { ...rows[0]!, tag: rows[1]!.tag });
    const results = await Promise.allSettled([v.get('a', 'x'), v.get('b', 'x')]);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(VaultCorruptError);
    v.lock();
  });

  it('modificare i parametri Argon2 nell\'header fa fallire lo sblocco', async () => {
    const u = uname();
    (await Vault.create(u, 'pw', FAST)).lock();
    const db: IDBDatabase = await new Promise((res) => {
      const r = indexedDB.open(dbNameFor(u));
      r.onsuccess = () => res(r.result);
    });
    const header: any = await new Promise((res) => {
      const r = db.transaction('meta').objectStore('meta').get('header');
      r.onsuccess = () => res(r.result);
    });
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ ...header, kdf: { ...header.kdf, t: 2 } }, 'header');
    await new Promise<void>((res) => (tx.oncomplete = () => res()));
    db.close();
    await expect(Vault.unlock(u, 'pw', FAST)).rejects.toBeInstanceOf(VaultAuthError);
  });

  it('un header con parametri assurdi viene rifiutato senza allocare memoria', async () => {
    const u = uname();
    (await Vault.create(u, 'pw', FAST)).lock();
    const db: IDBDatabase = await new Promise((res) => {
      const r = indexedDB.open(dbNameFor(u));
      r.onsuccess = () => res(r.result);
    });
    const header: any = await new Promise((res) => {
      const r = db.transaction('meta').objectStore('meta').get('header');
      r.onsuccess = () => res(r.result);
    });
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ ...header, kdf: { alg: 'argon2id', m: 1_000_000_000, t: 1, p: 1 } }, 'header');
    await new Promise<void>((res) => (tx.oncomplete = () => res()));
    db.close();
    await expect(Vault.unlock(u, 'pw', FAST)).rejects.toThrow(/Argon2/);
  });
});

describe('vault: tabelle', () => {
  it('list restituisce solo le righe della tabella richiesta', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    await v.put('a', '1', { v: 'a1' });
    await v.put('a', '2', { v: 'a2' });
    await v.put('b', '1', { v: 'b1' });
    const a = await v.list<{ v: string }>('a');
    expect(a.map((x) => x.v).sort()).toEqual(['a1', 'a2']);
    expect(await v.count('a')).toBe(2);
    expect(await v.count('b')).toBe(1);
    expect(await v.count('vuota')).toBe(0);
    v.lock();
  });

  it('delete e clearTable', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    for (let i = 0; i < 5; i++) await v.put('m', String(i), { i });
    await v.put('altra', '0', { x: 1 });
    await v.delete('m', '2');
    expect(await v.count('m')).toBe(4);
    expect(await v.clearTable('m')).toBe(4);
    expect(await v.count('m')).toBe(0);
    expect(await v.get('altra', '0')).toEqual({ x: 1 });
    v.lock();
  });

  it('batch applica scritture e cancellazioni insieme', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    await v.put('t', 'vecchio', { n: 0 });
    await v.batch([
      { table: 't', id: 'nuovo1', value: { n: 1 } },
      { table: 't', id: 'nuovo2', value: { n: 2 } },
      { table: 't', id: 'vecchio', delete: true },
    ]);
    expect(await v.get('t', 'vecchio')).toBeUndefined();
    expect((await v.list<{ n: number }>('t')).map((x) => x.n).sort()).toEqual([1, 2]);
    v.lock();
  });

  it('i blob binari non passano da JSON', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    const blob = new Uint8Array(100_000).map((_, i) => (i * 7) & 0xff);
    await v.putBlob('media', 'x', blob);
    expect(await v.getBlob('media', 'x')).toEqual(blob);
    v.lock();
  });
});

describe('vault: rotazione delle chiavi', () => {
  it('rekey conserva i dati e cambia tutto ciò che sta su disco', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    for (let i = 0; i < 20; i++) await v.put('m', String(i), { i, testo: `messaggio ${i}` });
    await v.putBlob('media', 'b', utf8('binario'));
    const before = await rawRows(u);

    await v.rekey();

    const after = await rawRows(u);
    expect(after.keys).toHaveLength(before.keys.length);
    expect(after.keys.some((k) => before.keys.includes(k))).toBe(false); // id opachi ricalcolati
    expect(after.rows.some((r) => before.rows.some((o) => o.tag === r.tag))).toBe(false); // etichette idem
    for (let i = 0; i < 20; i++) expect(await v.get('m', String(i))).toEqual({ i, testo: `messaggio ${i}` });
    expect(await v.getBlob('media', 'b')).toEqual(utf8('binario'));
    expect((await v.list('m')).length).toBe(20);
    v.lock();

    // E dopo un nuovo sblocco i dati ci sono ancora: l'header nuovo è coerente.
    const again = await Vault.unlock(u, 'pw', FAST);
    expect(await again.get('m', '7')).toEqual({ i: 7, testo: 'messaggio 7' });
    again.lock();
  });

  it('un rekey con operazioni concorrenti non perde scritture', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    const writes: Promise<void>[] = [];
    for (let i = 0; i < 30; i++) writes.push(v.put('m', String(i), { i }));
    const rekey = v.rekey();
    for (let i = 30; i < 60; i++) writes.push(v.put('m', String(i), { i }));
    await Promise.all([...writes, rekey]);
    expect(await v.count('m')).toBe(60);
    for (let i = 0; i < 60; i += 7) expect(await v.get('m', String(i))).toEqual({ i });
    v.lock();
  });

  it('changePassword: la vecchia non funziona più, la nuova sì, i dati restano', async () => {
    const u = uname();
    const v = await Vault.create(u, 'vecchia', FAST);
    await v.put('t', 'x', { dato: 42 });
    await expect(v.changePassword('sbagliata', 'nuova', FAST)).rejects.toBeInstanceOf(VaultAuthError);
    await v.changePassword('vecchia', 'nuova', FAST);
    expect(await v.get('t', 'x')).toEqual({ dato: 42 });
    v.lock();

    await expect(Vault.unlock(u, 'vecchia', FAST)).rejects.toBeInstanceOf(VaultAuthError);
    const again = await Vault.unlock(u, 'nuova', FAST);
    expect(await again.get('t', 'x')).toEqual({ dato: 42 });
    again.lock();
  });
});

describe('vault: blocchi di allegati', () => {
  it('scrive, rilegge e cancella blocchi opachi', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    const a = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
    await v.putChunk('b1.0', a);
    await v.putChunk('b1.1', Uint8Array.of(9, 9, 9));
    expect(await v.getChunk('b1.0')).toEqual(a);
    expect(await v.getChunk('inesistente')).toBeUndefined();
    await v.deleteChunks(['b1.0', 'b1.1', 'mai-esistito']);
    expect(await v.getChunk('b1.0')).toBeUndefined();
    await v.deleteChunks([]);
    v.lock();
  });

  it('rekey NON riscrive i blocchi (restano identici) ma le righe sì', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    const big = new Uint8Array(300 * 1024).map((_, i) => (i * 7) % 256);
    await v.putChunk('x.0', big);
    await v.put('bm:c', 'x', { chiave: 'segreta' });
    const readChunkRecord = async () => {
      const db: IDBDatabase = await new Promise((res, rej) => {
        const r = indexedDB.open(dbNameFor(u));
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const rec: Uint8Array = await new Promise((res) => {
        const r = db.transaction('chunks').objectStore('chunks').get('x.0');
        r.onsuccess = () => res(r.result);
      });
      db.close();
      return rec;
    };
    const before = await readChunkRecord();
    await v.rekey();
    const after = await readChunkRecord();
    expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
    expect(await v.getChunk('x.0')).toEqual(big);
    expect(await v.get('bm:c', 'x')).toEqual({ chiave: 'segreta' });
    v.lock();
    const again = await Vault.unlock(u, 'pw', FAST);
    expect(await again.getChunk('x.0')).toEqual(big);
    again.lock();
  });

  it('destroy toglie anche i blocchi, e la scadenza pure', async () => {
    const u = uname();
    const v = await Vault.create(u, 'pw', FAST);
    await v.putChunk('y.0', Uint8Array.of(1, 2, 3));
    await v.setPolicy({ destructDays: 15, lastActiveAt: Date.now() - 20 * DAY_MS });
    v.lock();
    expect(await destroyExpiredVaults()).toBeGreaterThanOrEqual(1);
    expect(await Vault.exists(u)).toBe(false);
    // Un account ricreato con lo stesso nome non vede i blocchi del precedente.
    const fresh = await Vault.create(u, 'pw', FAST);
    expect(await fresh.getChunk('y.0')).toBeUndefined();
    fresh.lock();
  });
});

describe('vault: auto-distruzione', () => {
  it('la policy si legge e si aggiorna in chiaro', async () => {
    const v = await Vault.create(uname(), 'pw', FAST);
    expect((await v.getPolicy()).destructDays).toBe(0);
    await v.setPolicy({ destructDays: 30 });
    const t = Date.now() - 5 * DAY_MS;
    await v.touch(t);
    expect(await v.getPolicy()).toEqual({ destructDays: 30, lastActiveAt: t });
    v.lock();
  });

  it('cancella solo gli account scaduti', async () => {
    const scaduto = uname();
    const attivo = uname();
    const senzaTimer = uname();
    const a = await Vault.create(scaduto, 'pw', FAST);
    await a.setPolicy({ destructDays: 15, lastActiveAt: Date.now() - 16 * DAY_MS });
    a.lock();
    const b = await Vault.create(attivo, 'pw', FAST);
    await b.setPolicy({ destructDays: 15, lastActiveAt: Date.now() - 14 * DAY_MS });
    b.lock();
    const c = await Vault.create(senzaTimer, 'pw', FAST);
    await c.setPolicy({ destructDays: 0, lastActiveAt: Date.now() - 400 * DAY_MS });
    c.lock();

    const n = await destroyExpiredVaults();
    expect(n).toBe(1);
    expect(await Vault.exists(scaduto)).toBe(false);
    expect(await Vault.exists(attivo)).toBe(true);
    expect(await Vault.exists(senzaTimer)).toBe(true);
  });

  it('non crea database fantasma mentre ispeziona', async () => {
    const before = (await indexedDB.databases()).length;
    await destroyExpiredVaults();
    expect((await indexedDB.databases()).length).toBe(before);
  });
});

/** Un'implementazione minima dei Web Locks (esclusivi, `ifAvailable`), come quella dei browser. */
function fakeLocks() {
  const held = new Set<string>();
  return {
    held,
    request: async (name: string, _options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<void> | void) => {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

describe('un solo apritore per account (Web Locks)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('una seconda apertura dello stesso account è rifiutata finché la prima non si chiude', async () => {
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    const name = uname();
    const first = await Vault.create(name, 'password-lunga-1', FAST);
    expect(locks.held.size).toBe(1);
    await first.put('t', 'k', { a: 1 });

    // Password giusta, ma l'account è già aperto altrove.
    await expect(Vault.unlock(name, 'password-lunga-1', FAST)).rejects.toBeInstanceOf(VaultBusyError);
    // Il tentativo fallito non ha rilasciato né rubato il blocco della prima.
    expect(locks.held.size).toBe(1);
    expect(await first.get('t', 'k')).toEqual({ a: 1 });

    first.lock();
    await new Promise((r) => setTimeout(r, 0));
    expect(locks.held.size).toBe(0);
    const second = await Vault.unlock(name, 'password-lunga-1', FAST);
    expect(await second.get('t', 'k')).toEqual({ a: 1 });
    second.lock();
    await new Promise((r) => setTimeout(r, 0));
    expect(locks.held.size).toBe(0);
  });

  it('con la password sbagliata non si scopre se l\'account è aperto altrove (stesso errore di sempre)', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() });
    const name = uname();
    const open = await Vault.create(name, 'password-lunga-1', FAST);
    await expect(Vault.unlock(name, 'password sbagliata!!', FAST)).rejects.toBeInstanceOf(VaultAuthError);
    await expect(Vault.unlock(`${name}-inesistente`, 'qualunque-cosa-1', FAST)).rejects.toBeInstanceOf(VaultAuthError);
    open.lock();
  });

  it('account diversi non si bloccano a vicenda; un apritore che fallisce non lascia il blocco preso', async () => {
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    const a = await Vault.create(uname(), 'password-lunga-1', FAST);
    const b = await Vault.create(uname(), 'password-lunga-2', FAST);
    expect(locks.held.size).toBe(2);
    a.lock();
    b.lock();
    await new Promise((r) => setTimeout(r, 0));
    expect(locks.held.size).toBe(0);
    const failing = uname();
    await expect(Vault.unlock(failing, 'x'.repeat(12), FAST)).rejects.toBeInstanceOf(VaultAuthError);
    expect(locks.held.size).toBe(0);
  });

  it('senza l\'API dei Web Locks tutto funziona come prima (nessuna esclusione)', async () => {
    vi.stubGlobal('navigator', {});
    const name = uname();
    const first = await Vault.create(name, 'password-lunga-1', FAST);
    const second = await Vault.unlock(name, 'password-lunga-1', FAST);
    first.lock();
    second.lock();
  });
});
