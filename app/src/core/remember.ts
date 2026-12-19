export const REMEMBER_DB_NAME = 'anonymx.remember.v1';
const STORE = 'remember';
const KEY_ID = 'device-key';
const CRED_ID = 'credentials';
const AAD = new TextEncoder().encode('ANONYMX-REMEMBER-v1');

interface SealedCredentials {
  v: 1;
  iv: Uint8Array<ArrayBuffer>;
  ct: Uint8Array<ArrayBuffer>;
}

export interface RememberedCredentials {
  username: string;
  password: string;
}

function check<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('Errore di IndexedDB'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Transazione fallita'));
    tx.onabort = () => reject(tx.error ?? new Error('Transazione annullata'));
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB non disponibile'));
      return;
    }
    const request = indexedDB.open(REMEMBER_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Apertura di IndexedDB fallita'));
    request.onblocked = () => reject(new Error('IndexedDB bloccato da un\'altra scheda'));
  });
}

function isDeviceKey(value: unknown): value is CryptoKey {
  if (typeof value !== 'object' || value === null) return false;
  const key = value as CryptoKey;
  return (
    key.type === 'secret' &&
    key.extractable === false &&
    Array.isArray(key.usages) &&
    key.usages.includes('encrypt') &&
    key.usages.includes('decrypt')
  );
}

function isSealed(value: unknown): value is SealedCredentials {
  if (typeof value !== 'object' || value === null) return false;
  const sealed = value as SealedCredentials;
  return sealed.v === 1 && sealed.iv instanceof Uint8Array && sealed.iv.length === 12 && sealed.ct instanceof Uint8Array && sealed.ct.length > 16;
}

async function readKey(db: IDBDatabase): Promise<CryptoKey | null> {
  const value = await check(db.transaction(STORE).objectStore(STORE).get(KEY_ID));
  return isDeviceKey(value) ? value : null;
}

export async function saveRememberedCredentials(username: string, password: string): Promise<void> {
  const db = await openDb();
  try {
    let key = await readKey(db);
    if (!key) {
      key = await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    }
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify({ v: 1, username, password }));
    const ct = new Uint8Array(
      await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD, tagLength: 128 }, key, plain),
    );
    plain.fill(0);
    const sealed: SealedCredentials = { v: 1, iv, ct };
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(key, KEY_ID);
    tx.objectStore(STORE).put(sealed, CRED_ID);
    await done(tx);
  } finally {
    db.close();
  }
}

export async function loadRememberedCredentials(): Promise<RememberedCredentials | null> {
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch {
    return null;
  }
  try {
    const store = db.transaction(STORE).objectStore(STORE);
    const [keyValue, sealedValue] = await Promise.all([check(store.get(KEY_ID)), check(store.get(CRED_ID))]);
    if (!isDeviceKey(keyValue) || !isSealed(sealedValue)) return null;
    let plain: Uint8Array;
    try {
      plain = new Uint8Array(
        await globalThis.crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: sealedValue.iv, additionalData: AAD, tagLength: 128 },
          keyValue,
          sealedValue.ct,
        ),
      );
    } catch {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(KEY_ID);
      tx.objectStore(STORE).delete(CRED_ID);
      await done(tx).catch(() => undefined);
      return null;
    }
    try {
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)) as Record<string, unknown>;
      if (parsed.v !== 1 || typeof parsed.username !== 'string' || typeof parsed.password !== 'string') return null;
      return { username: parsed.username, password: parsed.password };
    } catch {
      return null;
    }
  } finally {
    db.close();
  }
}

export async function forgetRememberedCredentials(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    await done(tx);
  } finally {
    db.close();
  }
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(REMEMBER_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}
