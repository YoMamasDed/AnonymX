import { sha256 } from '@noble/hashes/sha2.js';

import { b64, b64u, bs, concat, fromB64, hex, lp, randomBytes, readU16, utf8, type Bytes } from './bytes.js';
import { DB_PREFIX, DB_VERSION, STORE_CHUNKS, STORE_META, STORE_ROWS, type PolicyRecord } from './expiry.js';
import { ARGON2_DEFAULT, deriveKek, validateArgon2Params, type Argon2Params } from './kdf.js';

export type { PolicyRecord } from './expiry.js';

const IDX_TAG = 'tag';
const HEADER_AAD = utf8('ANONYMX-DEK-v1');

export class VaultAuthError extends Error {
  constructor() {
    super('Nome utente o password non validi');
    this.name = 'VaultAuthError';
  }
}

export class VaultExistsError extends Error {
  constructor() {
    super('Esiste già un account con questo nome utente su questo dispositivo');
    this.name = 'VaultExistsError';
  }
}

export class VaultBusyError extends Error {
  constructor() {
    super('Questo account è già aperto in un\'altra scheda o finestra');
    this.name = 'VaultBusyError';
  }
}

export class VaultCorruptError extends Error {
  constructor(what: string) {
    super(`Archivio danneggiato: ${what}`);
    this.name = 'VaultCorruptError';
  }
}

interface HeaderRecord {
  v: 1;
  kdf: { alg: 'argon2id' } & Argon2Params;
  salt: Bytes;
  wrapIv: Bytes;
  wrapped: Bytes;
  createdAt: number;
}

interface RowRecord {
  tag: string;
  iv: Bytes;
  ct: Bytes;
}

export interface VaultOptions {
  argon2?: Argon2Params;
  onProgress?: (fraction: number) => void;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('errore IndexedDB'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('transazione fallita'));
    tx.onabort = () => reject(tx.error ?? new Error('transazione annullata'));
  });
}

function openDb(name: string, create: boolean): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name, DB_VERSION);
    r.onupgradeneeded = (ev) => {
      const db = r.result;
      if (ev.oldVersion === 0) {
        if (!create) {
          r.transaction?.abort();
          return;
        }
        db.createObjectStore(STORE_META);
        const rows = db.createObjectStore(STORE_ROWS);
        rows.createIndex(IDX_TAG, 'tag', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) db.createObjectStore(STORE_CHUNKS);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('apertura IndexedDB fallita'));
    r.onblocked = () => reject(new Error("IndexedDB bloccato da un'altra scheda"));
  });
}

async function databaseExists(name: string): Promise<boolean> {
  if (typeof indexedDB.databases === 'function') {
    const list = await indexedDB.databases();
    return list.some((d) => d.name === name);
  }
  try {
    const db = await openDb(name, false);
    db.close();
    return true;
  } catch {
    return false;
  }
}

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error ?? new Error('cancellazione fallita'));
    r.onblocked = () => resolve();
  });
}

function encodeValue(value: unknown): Bytes {
  return utf8(JSON.stringify(value, (_k, v: unknown) => (v instanceof Uint8Array ? { $u8: b64(v) } : v)));
}

function decodeValue<T>(bytes: Uint8Array): T {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_k, v: unknown) => {
    if (typeof v === 'object' && v !== null && '$u8' in v && typeof (v as { $u8: unknown }).$u8 === 'string') {
      return fromB64((v as { $u8: string }).$u8);
    }
    return v;
  }) as T;
}

function frame(table: string, id: string, payload: Uint8Array): Bytes {
  return concat(lp(utf8(table)), lp(utf8(id)), payload);
}

function unframe(plain: Uint8Array): { table: string; id: string; payload: Bytes } {
  const dec = new TextDecoder('utf-8', { fatal: true });
  let off = 0;
  const tl = readU16(plain, off);
  off += 2;
  const table = dec.decode(plain.subarray(off, off + tl));
  off += tl;
  const il = readU16(plain, off);
  off += 2;
  const id = dec.decode(plain.subarray(off, off + il));
  off += il;
  return { table, id, payload: bs(plain.slice(off)) };
}

export function normalizeUsername(username: string): string {
  return username.normalize('NFKC').trim().toLowerCase();
}

export function dbNameFor(username: string): string {
  return DB_PREFIX + hex(sha256(utf8(`ANONYMX-DB\0${normalizeUsername(username)}`))).slice(0, 32);
}

class RwGate {
  private active = 0;
  private exclusive: Promise<void> | null = null;
  private waiters: Array<() => void> = [];

  async shared<T>(fn: () => Promise<T>): Promise<T> {
    while (this.exclusive) await this.exclusive;
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      if (this.active === 0) for (const w of this.waiters.splice(0)) w();
    }
  }

  async exclusiveRun<T>(fn: () => Promise<T>): Promise<T> {
    while (this.exclusive) await this.exclusive;
    let release!: () => void;
    this.exclusive = new Promise<void>((r) => (release = r));
    try {
      if (this.active > 0) await new Promise<void>((r) => this.waiters.push(r));
      return await fn();
    } finally {
      this.exclusive = null;
      release();
    }
  }
}

async function importKek(raw: Bytes): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function headerAad(kdf: Argon2Params, salt: Uint8Array): Bytes {
  return concat(HEADER_AAD, utf8(`|${kdf.m}|${kdf.t}|${kdf.p}|`), salt);
}

async function wrapDek(kek: CryptoKey, dek: Bytes, iv: Bytes, kdf: Argon2Params, salt: Uint8Array): Promise<Bytes> {
  return bs(
    new Uint8Array(
      await globalThis.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: headerAad(kdf, salt), tagLength: 128 },
        kek,
        dek,
      ),
    ),
  );
}

async function unwrapDek(kek: CryptoKey, header: HeaderRecord): Promise<Bytes> {
  const kdf: Argon2Params = { m: header.kdf.m, t: header.kdf.t, p: header.kdf.p };
  return bs(
    new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: header.wrapIv, additionalData: headerAad(kdf, header.salt), tagLength: 128 },
        kek,
        header.wrapped,
      ),
    ),
  );
}

interface SubKeys {
  rowKey: CryptoKey;
  idKey: CryptoKey;
}

async function deriveSubKeys(dek: Bytes): Promise<SubKeys> {
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey('raw', dek, 'HKDF', false, ['deriveKey']);
  const salt = utf8('ANONYMX-VAULT-v1');
  const rowKey = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8('rows') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  const idKey = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8('ids') },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign'],
  );
  return { rowKey, idKey };
}

async function readHeader(db: IDBDatabase): Promise<HeaderRecord | undefined> {
  if (!db.objectStoreNames.contains(STORE_META)) return undefined;
  return (await req(db.transaction(STORE_META).objectStore(STORE_META).get('header'))) as HeaderRecord | undefined;
}

function checkHeader(header: HeaderRecord): Argon2Params {
  if (header.v !== 1 || header.kdf?.alg !== 'argon2id') throw new VaultCorruptError('versione sconosciuta');
  const kdf: Argon2Params = { m: header.kdf.m, t: header.kdf.t, p: header.kdf.p };
  validateArgon2Params(kdf);
  return kdf;
}

interface LockManagerLike {
  request(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<void> | void): Promise<unknown>;
}

async function acquireTabLock(dbName: string): Promise<(() => void) | 'busy' | undefined> {
  const locks = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator?.locks;
  if (!locks || typeof locks.request !== 'function') return undefined;
  return new Promise((resolve) => {
    locks
      .request(`anonymx-vault:${dbName}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve('busy');
          return undefined;
        }
        return new Promise<void>((release) => resolve(() => release()));
      })
      .catch(() => resolve(undefined));
  });
}

export type VaultOp =
  | { table: string; id: string; value: unknown }
  | { table: string; id: string; delete: true };

export class Vault {
  private db: IDBDatabase | null;
  private keys: SubKeys;
  private kek: CryptoKey;
  private kdf: Argon2Params;
  private salt: Bytes;
  private readonly gate = new RwGate();
  private readonly tagCache = new Map<string, string>();
  private releaseTab: (() => void) | null;

  private constructor(
    readonly username: string,
    db: IDBDatabase,
    keys: SubKeys,
    kek: CryptoKey,
    kdf: Argon2Params,
    salt: Bytes,
    releaseTab: (() => void) | null = null,
  ) {
    this.releaseTab = releaseTab;
    this.db = db;
    this.keys = keys;
    this.kek = kek;
    this.kdf = kdf;
    this.salt = salt;
  }

  static async exists(username: string): Promise<boolean> {
    return databaseExists(dbNameFor(username));
  }

  static async create(username: string, password: string, options: VaultOptions = {}): Promise<Vault> {
    const name = dbNameFor(username);
    if (await databaseExists(name)) {
      const probe = await openDb(name, false).catch(() => null);
      const header = probe ? await readHeader(probe) : undefined;
      probe?.close();
      if (header) throw new VaultExistsError();
      await deleteDb(name);
    }
    const kdf = options.argon2 ?? ARGON2_DEFAULT;
    validateArgon2Params(kdf);

    const salt = randomBytes(16);
    const kekRaw = await deriveKek(password, salt, kdf, options.onProgress);
    const kek = await importKek(kekRaw);
    kekRaw.fill(0);
    const dek = randomBytes(32);
    const wrapIv = randomBytes(12);
    const wrapped = await wrapDek(kek, dek, wrapIv, kdf, salt);
    const keys = await deriveSubKeys(dek);
    dek.fill(0);

    const db = await openDb(name, true);
    const header: HeaderRecord = { v: 1, kdf: { alg: 'argon2id', ...kdf }, salt, wrapIv, wrapped, createdAt: Date.now() };
    const policy: PolicyRecord = { destructDays: 0, lastActiveAt: Date.now() };
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(header, 'header');
    tx.objectStore(STORE_META).put(policy, 'policy');
    await txDone(tx);
    const held = await acquireTabLock(name);
    if (held === 'busy') {
      db.close();
      throw new VaultBusyError();
    }
    return new Vault(username, db, keys, kek, kdf, salt, held ?? null);
  }

  static async unlock(username: string, password: string, options: VaultOptions = {}): Promise<Vault> {
    const name = dbNameFor(username);
    let db: IDBDatabase | null = null;
    let header: HeaderRecord | undefined;
    if (await databaseExists(name)) {
      db = await openDb(name, false);
      header = await readHeader(db);
    }
    if (!db || !header) {
      db?.close();
      await deriveKek(password, new Uint8Array(16), options.argon2 ?? ARGON2_DEFAULT, options.onProgress);
      throw new VaultAuthError();
    }

    try {
      const kdf = checkHeader(header);
      const kekRaw = await deriveKek(password, header.salt, kdf, options.onProgress);
      const kek = await importKek(kekRaw);
      kekRaw.fill(0);
      let dek: Bytes;
      try {
        dek = await unwrapDek(kek, header);
      } catch {
        throw new VaultAuthError();
      }
      const keys = await deriveSubKeys(dek);
      dek.fill(0);
      const held = await acquireTabLock(name);
      if (held === 'busy') throw new VaultBusyError();
      return new Vault(username, db, keys, kek, kdf, bs(Uint8Array.from(header.salt)), held ?? null);
    } catch (e) {
      db.close();
      throw e;
    }
  }

  static async destroy(username: string): Promise<void> {
    await deleteDb(dbNameFor(username));
  }

  lock(): void {
    this.db?.close();
    this.db = null;
    this.tagCache.clear();
    const release = this.releaseTab;
    this.releaseTab = null;
    release?.();
  }

  get isLocked(): boolean {
    return this.db === null;
  }

  private get handle(): IDBDatabase {
    if (!this.db) throw new Error('archivio bloccato');
    return this.db;
  }

  async verifyPassword(password: string): Promise<boolean> {
    const header = await readHeader(this.handle);
    if (!header) return false;
    const kekRaw = await deriveKek(password, header.salt, checkHeader(header));
    const kek = await importKek(kekRaw);
    kekRaw.fill(0);
    try {
      (await unwrapDek(kek, header)).fill(0);
      return true;
    } catch {
      return false;
    }
  }

  private async hmac(label: string, data: Uint8Array, keys = this.keys): Promise<Bytes> {
    const sig = await globalThis.crypto.subtle.sign('HMAC', keys.idKey, concat(utf8(label), Uint8Array.of(0), data));
    return bs(new Uint8Array(sig));
  }

  private async keyFor(table: string, id: string, keys = this.keys): Promise<string> {
    return b64u(await this.hmac('row', utf8(`${table}\0${id}`), keys));
  }

  private async tagFor(table: string, keys = this.keys): Promise<string> {
    if (keys === this.keys) {
      const cached = this.tagCache.get(table);
      if (cached) return cached;
    }
    const tag = b64u((await this.hmac('tag', utf8(table), keys)).slice(0, 9));
    if (keys === this.keys) this.tagCache.set(table, tag);
    return tag;
  }

  private aad(tag: string, key: string): Bytes {
    return utf8(`${tag}|${key}`);
  }

  private async sealRow(
    table: string,
    id: string,
    payload: Uint8Array,
    keys = this.keys,
  ): Promise<{ key: string; row: RowRecord }> {
    const key = await this.keyFor(table, id, keys);
    const tag = await this.tagFor(table, keys);
    const iv = randomBytes(12);
    const ct = new Uint8Array(
      await globalThis.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: this.aad(tag, key), tagLength: 128 },
        keys.rowKey,
        frame(table, id, payload),
      ),
    );
    return { key, row: { tag, iv, ct } };
  }

  private async openRow(key: string, row: RowRecord): Promise<{ table: string; id: string; payload: Bytes }> {
    let plain: Bytes;
    try {
      plain = bs(
        new Uint8Array(
          await globalThis.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: row.iv, additionalData: this.aad(row.tag, key), tagLength: 128 },
            this.keys.rowKey,
            row.ct,
          ),
        ),
      );
    } catch {
      throw new VaultCorruptError('riga non autenticata');
    }
    try {
      return unframe(plain);
    } catch {
      throw new VaultCorruptError('riga malformata');
    }
  }

  async get<T>(table: string, id: string): Promise<T | undefined> {
    return this.gate.shared(async () => {
      const payload = await this.getRaw(table, id);
      return payload === undefined ? undefined : decodeValue<T>(payload);
    });
  }

  async getBlob(table: string, id: string): Promise<Bytes | undefined> {
    return this.gate.shared(() => this.getRaw(table, id));
  }

  private async getRaw(table: string, id: string): Promise<Bytes | undefined> {
    const key = await this.keyFor(table, id);
    const row = (await req(this.handle.transaction(STORE_ROWS).objectStore(STORE_ROWS).get(key))) as RowRecord | undefined;
    if (!row) return undefined;
    const opened = await this.openRow(key, row);
    if (opened.table !== table || opened.id !== id) throw new VaultCorruptError('riga fuori posto');
    return opened.payload;
  }

  async put(table: string, id: string, value: unknown): Promise<void> {
    return this.gate.shared(() => this.write([{ table, id, payload: encodeValue(value) }], []));
  }

  async putBlob(table: string, id: string, data: Uint8Array): Promise<void> {
    return this.gate.shared(() => this.write([{ table, id, payload: data }], []));
  }

  async delete(table: string, id: string): Promise<void> {
    return this.gate.shared(() => this.write([], [{ table, id }]));
  }

  async batch(ops: VaultOp[]): Promise<void> {
    return this.gate.shared(() => {
      const puts: Array<{ table: string; id: string; payload: Uint8Array }> = [];
      const dels: Array<{ table: string; id: string }> = [];
      for (const op of ops) {
        if ('delete' in op) dels.push({ table: op.table, id: op.id });
        else puts.push({ table: op.table, id: op.id, payload: encodeValue(op.value) });
      }
      return this.write(puts, dels);
    });
  }

  private async write(
    puts: Array<{ table: string; id: string; payload: Uint8Array }>,
    dels: Array<{ table: string; id: string }>,
  ): Promise<void> {
    const sealed: Array<{ key: string; row: RowRecord }> = [];
    for (const p of puts) sealed.push(await this.sealRow(p.table, p.id, p.payload));
    const delKeys: string[] = [];
    for (const d of dels) delKeys.push(await this.keyFor(d.table, d.id));

    const tx = this.handle.transaction(STORE_ROWS, 'readwrite');
    const store = tx.objectStore(STORE_ROWS);
    for (const k of delKeys) store.delete(k);
    for (const s of sealed) store.put(s.row, s.key);
    await txDone(tx);
  }

  async list<T>(table: string): Promise<T[]> {
    return this.gate.shared(async () => {
      const tag = await this.tagFor(table);
      const index = this.handle.transaction(STORE_ROWS).objectStore(STORE_ROWS).index(IDX_TAG);
      const range = IDBKeyRange.only(tag);
      const keys = (await req(index.getAllKeys(range))) as string[];
      const rows = (await req(index.getAll(range))) as RowRecord[];
      const out: T[] = [];
      for (let i = 0; i < keys.length; i++) {
        const opened = await this.openRow(keys[i]!, rows[i]!);
        if (opened.table !== table) throw new VaultCorruptError('riga fuori posto');
        out.push(decodeValue<T>(opened.payload));
      }
      return out;
    });
  }

  async count(table: string): Promise<number> {
    return this.gate.shared(async () => {
      const tag = await this.tagFor(table);
      const index = this.handle.transaction(STORE_ROWS).objectStore(STORE_ROWS).index(IDX_TAG);
      return req(index.count(IDBKeyRange.only(tag)));
    });
  }

  async clearTable(table: string): Promise<number> {
    return this.gate.shared(async () => {
      const tag = await this.tagFor(table);
      const tx = this.handle.transaction(STORE_ROWS, 'readwrite');
      const store = tx.objectStore(STORE_ROWS);
      let removed = 0;
      const cursorReq = store.index(IDX_TAG).openKeyCursor(IDBKeyRange.only(tag));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        store.delete(cursor.primaryKey);
        removed++;
        cursor.continue();
      };
      await txDone(tx);
      return removed;
    });
  }

  async dump(): Promise<Bytes> {
    return this.gate.exclusiveRun(async () => {
      const store = this.handle.transaction(STORE_ROWS).objectStore(STORE_ROWS);
      const keys = (await req(store.getAllKeys())) as string[];
      const rows = (await req(store.getAll())) as RowRecord[];
      const out: Array<{ t: string; i: string; v?: unknown; b?: string }> = [];
      for (let k = 0; k < keys.length; k++) {
        const opened = await this.openRow(keys[k]!, rows[k]!);
        const entry: { t: string; i: string; v?: unknown; b?: string } = { t: opened.table, i: opened.id };
        try {
          entry.v = decodeValue(opened.payload);
        } catch {
          entry.b = b64(opened.payload);
        }
        out.push(entry);
      }
      out.sort((a, b) => (a.t === b.t ? (a.i < b.i ? -1 : a.i > b.i ? 1 : 0) : a.t < b.t ? -1 : 1));
      return utf8(JSON.stringify({ v: 1, rows: out }, (_k, v: unknown) => (v instanceof Uint8Array ? { $u8: b64(v) } : v)));
    });
  }

  async replaceFromDump(bytes: Uint8Array): Promise<number> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_k, v: unknown) => {
        if (typeof v === 'object' && v !== null && '$u8' in v && typeof (v as { $u8: unknown }).$u8 === 'string') {
          return fromB64((v as { $u8: string }).$u8);
        }
        return v;
      });
    } catch {
      throw new VaultCorruptError('copia non leggibile');
    }
    if (typeof parsed !== 'object' || parsed === null || (parsed as { v?: unknown }).v !== 1) throw new VaultCorruptError('copia non riconosciuta');
    const rows = (parsed as { rows?: unknown }).rows;
    if (!Array.isArray(rows)) throw new VaultCorruptError('copia senza righe');
    const clean: Array<{ t: string; i: string; payload: Bytes }> = [];
    for (const r of rows) {
      if (typeof r !== 'object' || r === null) throw new VaultCorruptError('riga non valida');
      const { t, i, v, b } = r as { t?: unknown; i?: unknown; v?: unknown; b?: unknown };
      if (typeof t !== 'string' || typeof i !== 'string' || t.length === 0 || i.length === 0 || t.length > 512 || i.length > 512) {
        throw new VaultCorruptError('riga non valida');
      }
      let payload: Bytes;
      if (b !== undefined) {
        if (typeof b !== 'string') throw new VaultCorruptError('riga non valida');
        try {
          payload = fromB64(b);
        } catch {
          throw new VaultCorruptError('riga non valida');
        }
      } else {
        payload = encodeValue(v);
      }
      clean.push({ t, i, payload });
    }
    return this.gate.exclusiveRun(async () => {
      const sealed: Array<{ key: string; row: RowRecord }> = [];
      for (const r of clean) sealed.push(await this.sealRow(r.t, r.i, r.payload));
      const tx = this.handle.transaction(STORE_ROWS, 'readwrite');
      const store = tx.objectStore(STORE_ROWS);
      store.clear();
      for (const s of sealed) store.put(s.row, s.key);
      await txDone(tx);
      return sealed.length;
    });
  }

  async putChunk(id: string, data: Uint8Array): Promise<void> {
    return this.gate.shared(async () => {
      const tx = this.handle.transaction(STORE_CHUNKS, 'readwrite');
      tx.objectStore(STORE_CHUNKS).put(new Uint8Array(data), id);
      await txDone(tx);
    });
  }

  async getChunk(id: string): Promise<Bytes | undefined> {
    return this.gate.shared(async () => {
      const v = (await req(this.handle.transaction(STORE_CHUNKS).objectStore(STORE_CHUNKS).get(id))) as Uint8Array | undefined;
      return v === undefined ? undefined : bs(new Uint8Array(v));
    });
  }

  async deleteChunks(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    return this.gate.shared(async () => {
      const tx = this.handle.transaction(STORE_CHUNKS, 'readwrite');
      const store = tx.objectStore(STORE_CHUNKS);
      for (const id of ids) store.delete(id);
      await txDone(tx);
    });
  }

  async getPolicy(): Promise<PolicyRecord> {
    const p = (await req(this.handle.transaction(STORE_META).objectStore(STORE_META).get('policy'))) as PolicyRecord | undefined;
    return p ?? { destructDays: 0, lastActiveAt: Date.now() };
  }

  async setPolicy(patch: Partial<PolicyRecord>): Promise<PolicyRecord> {
    const next = { ...(await this.getPolicy()), ...patch };
    const tx = this.handle.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(next, 'policy');
    await txDone(tx);
    return next;
  }

  async touch(now = Date.now()): Promise<void> {
    await this.setPolicy({ lastActiveAt: now });
  }

  async rekey(): Promise<void> {
    return this.rotate(this.kek, this.kdf, this.salt);
  }

  async changePassword(oldPassword: string, newPassword: string, options: VaultOptions = {}): Promise<void> {
    if (!(await this.verifyPassword(oldPassword))) throw new VaultAuthError();
    const kdf = options.argon2 ?? this.kdf;
    validateArgon2Params(kdf);
    const salt = randomBytes(16);
    const kekRaw = await deriveKek(newPassword, salt, kdf, options.onProgress);
    const kek = await importKek(kekRaw);
    kekRaw.fill(0);
    return this.rotate(kek, kdf, salt);
  }

  private async rotate(kek: CryptoKey, kdf: Argon2Params, salt: Bytes): Promise<void> {
    return this.gate.exclusiveRun(async () => {
      const db = this.handle;
      const header = await readHeader(db);
      if (!header) throw new VaultCorruptError('header assente');

      const store = db.transaction(STORE_ROWS).objectStore(STORE_ROWS);
      const keys = (await req(store.getAllKeys())) as string[];
      const rows = (await req(store.getAll())) as RowRecord[];

      const dek = randomBytes(32);
      const next = await deriveSubKeys(dek);
      const wrapIv = randomBytes(12);
      const wrapped = await wrapDek(kek, dek, wrapIv, kdf, salt);
      dek.fill(0);

      const rebuilt: Array<{ key: string; row: RowRecord }> = [];
      for (let i = 0; i < keys.length; i++) {
        const opened = await this.openRow(keys[i]!, rows[i]!);
        rebuilt.push(await this.sealRow(opened.table, opened.id, opened.payload, next));
      }

      const nextHeader: HeaderRecord = { ...header, kdf: { alg: 'argon2id', ...kdf }, salt, wrapIv, wrapped };
      const tx = db.transaction([STORE_ROWS, STORE_META], 'readwrite');
      const out = tx.objectStore(STORE_ROWS);
      out.clear();
      for (const r of rebuilt) out.put(r.row, r.key);
      tx.objectStore(STORE_META).put(nextHeader, 'header');
      await txDone(tx);

      this.keys = next;
      this.kek = kek;
      this.kdf = kdf;
      this.salt = salt;
      this.tagCache.clear();
    });
  }
}
