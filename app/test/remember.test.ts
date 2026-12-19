import { afterEach, describe, expect, it } from 'vitest';

import {
  REMEMBER_DB_NAME,
  forgetRememberedCredentials,
  loadRememberedCredentials,
  saveRememberedCredentials,
} from '../src/core/remember';

afterEach(async () => {
  await forgetRememberedCredentials().catch(() => undefined);
});

async function rawStore(): Promise<unknown[]> {
  const db: IDBDatabase = await new Promise((resolve, reject) => {
    const request = indexedDB.open(REMEMBER_DB_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const store = db.transaction('remember').objectStore('remember');
    return await new Promise((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

describe('dispositivo ricordato', () => {
  it('salva, rilegge, sostituisce e dimentica le credenziali', async () => {
    expect(await loadRememberedCredentials()).toBeNull();
    await saveRememberedCredentials('Mario.Rossi', 'una password lunga 2026');
    expect(await loadRememberedCredentials()).toEqual({ username: 'Mario.Rossi', password: 'una password lunga 2026' });

    await saveRememberedCredentials('Giulia', 'altra password segreta');
    expect(await loadRememberedCredentials()).toEqual({ username: 'Giulia', password: 'altra password segreta' });

    await forgetRememberedCredentials();
    expect(await loadRememberedCredentials()).toBeNull();
    expect(await rawStore()).toEqual([]);
  });

  it('tiene la chiave non estraibile e non lascia nulla in chiaro nel database', async () => {
    const username = 'utente-segreto-42';
    const password = 'password-molto-riservata-2026';
    await saveRememberedCredentials(username, password);

    const values = await rawStore();
    expect(values).toHaveLength(2);
    const key = values.find((v) => typeof v === 'object' && v !== null && (v as CryptoKey).type === 'secret') as CryptoKey | undefined;
    expect(key).toBeDefined();
    expect(key!.extractable).toBe(false);
    expect(key!.usages.sort()).toEqual(['decrypt', 'encrypt']);
    await expect(crypto.subtle.exportKey('raw', key!)).rejects.toBeDefined();

    const dump = JSON.stringify(values, (_k, v: unknown) => (v instanceof Uint8Array ? [...v] : v));
    expect(dump).not.toContain(username);
    expect(dump).not.toContain(password);
    expect(dump).not.toContain('utente');
    expect(dump).not.toContain('riservata');
  });

  it('un ciphertext manomesso non viene accettato e il ricordo viene eliminato', async () => {
    await saveRememberedCredentials('Mario', 'password lunga abbastanza');
    const db: IDBDatabase = await new Promise((resolve, reject) => {
      const request = indexedDB.open(REMEMBER_DB_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const sealed = await new Promise<{ v: 1; iv: Uint8Array; ct: Uint8Array }>((resolve, reject) => {
      const request = db.transaction('remember').objectStore('remember').get('credentials');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    sealed.ct[0]! ^= 0x01;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('remember', 'readwrite');
      tx.objectStore('remember').put(sealed, 'credentials');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    expect(await loadRememberedCredentials()).toBeNull();
    expect(await loadRememberedCredentials()).toBeNull();
    const values = await rawStore();
    expect(values).toHaveLength(0);
  });

  it('dimenticare due volte non dà errore', async () => {
    await saveRememberedCredentials('Mario', 'password lunga abbastanza');
    await forgetRememberedCredentials();
    await expect(forgetRememberedCredentials()).resolves.toBeUndefined();
    expect(await loadRememberedCredentials()).toBeNull();
  });
});
