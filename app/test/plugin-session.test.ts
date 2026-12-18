import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AccountService, type Session } from '../src/app/session';
import { Vault, dbNameFor } from '../src/core/vault';
import { PluginHost } from '../src/plugins/host';
import { parsePluginFile } from '../src/plugins/manifest';
import { WorkerRunner } from '../src/plugins/runner';
import { PluginError } from '../src/plugins/types';
import { nodeWorkers, type NodeWorkers } from './support/plugin-runner';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = (name: string): string => fs.readFileSync(path.join(here, '..', '..', 'plugins', 'dist', `${name}.axplugin`), 'utf8');

const FAST = { m: 8, t: 1, p: 1 };
const PASSWORD = 'una password lunga 2026';
let workers: NodeWorkers;
const open: Session[] = [];
const hosts: PluginHost[] = [];
let counter = 0;
const uname = () => `plug.${Date.now()}.${counter++}`;

beforeAll(async () => {
  workers = await nodeWorkers();
});
afterEach(async () => {
  while (hosts.length) hosts.pop()!.dispose();
  for (const s of open.splice(0)) await s.close();
});
afterAll(() => undefined);

// Nessun collegamento al server: qui interessa solo l'archivio.
const service = (): AccountService => new AccountService({ serverUrl: 'ws://127.0.0.1:9/ws', argon2: FAST, autoStart: false });
const hostFor = (s: Session): PluginHost => {
  const host = new PluginHost({ store: s.pluginStore(), createRunner: () => new WorkerRunner(workers.factory) });
  hosts.push(host);
  return host;
};

async function rawDump(username: string): Promise<Uint8Array[]> {
  const db: IDBDatabase = await new Promise((res, rej) => {
    const r = indexedDB.open(dbNameFor(username));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const out: Uint8Array[] = [];
  for (const name of Array.from(db.objectStoreNames)) {
    const store = db.transaction(name).objectStore(name);
    const keys: IDBValidKey[] = await new Promise((res) => {
      const r = store.getAllKeys();
      r.onsuccess = () => res(r.result);
    });
    const values: unknown[] = await new Promise((res) => {
      const r = store.getAll();
      r.onsuccess = () => res(r.result);
    });
    out.push(new TextEncoder().encode(JSON.stringify(keys)));
    for (const v of values) {
      const row = v as { ct?: Uint8Array };
      if (row && row.ct) out.push(row.ct);
      out.push(new TextEncoder().encode(JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? Array.from(x) : x))));
    }
  }
  db.close();
  return out;
}

const contains = (haystack: Uint8Array, needle: Uint8Array): boolean => Buffer.from(haystack).includes(Buffer.from(needle));

describe('plugin e account', () => {
  it('un account standard li conserva nell\'archivio cifrato: dopo la riapertura ci sono ancora e funzionano', async () => {
    const svc = service();
    const username = uname();
    const s1 = await svc.createStandard({ username, password: PASSWORD, displayName: 'Prova' });
    open.push(s1);
    expect(s1.pluginStore()).not.toBeNull();
    const h1 = hostFor(s1);
    await h1.init();
    await h1.install(await parsePluginFile(dist('oscura-numeri')));
    await h1.install(await parsePluginFile(dist('tramonto')));
    await h1.setEnabled('oscura-numeri', false);
    await h1.setEnabled('oscura-numeri', true);
    await s1.close();

    const s2 = await svc.login({ username, password: PASSWORD });
    open.push(s2);
    const h2 = hostFor(s2);
    await h2.init();
    expect(h2.list().map((p) => `${p.id}:${p.kind}:${p.enabled}`)).toEqual(['oscura-numeri:filter:true', 'tramonto:theme:true']);
    expect(await h2.outgoing('scrivimi al 3331234567')).toBe('scrivimi al ••••••••••');
  });

  it('a riposo non si legge niente: né il nome del plugin né il modulo né il tema', async () => {
    const svc = service();
    const username = uname();
    const s = await svc.createStandard({ username, password: PASSWORD, displayName: 'Prova' });
    open.push(s);
    const host = hostFor(s);
    await host.init();
    const numeri = await parsePluginFile(dist('oscura-numeri'));
    await host.install(numeri);
    await host.install(await parsePluginFile(dist('tramonto')));
    await s.close();
    const dump = await rawDump(username);
    expect(dump.length).toBeGreaterThan(3);
    const needles = [
      new TextEncoder().encode('oscura-numeri'),
      new TextEncoder().encode('Oscura numeri lunghi'),
      new TextEncoder().encode('tramonto'),
      new TextEncoder().encode('#FF5E6C'),
      numeri.wasm!.subarray(0, 24), // l'inizio del modulo (intestazione + tipi)
      new TextEncoder().encode(Buffer.from(numeri.wasm!).toString('base64').slice(0, 24)),
    ];
    expect(contains(new TextEncoder().encode('xx oscura-numeri yy'), needles[0]!)).toBe(true); // controllo: la ricerca funziona
    for (const needle of needles) {
      for (const chunk of dump) expect(contains(chunk, needle), `trovato «${Buffer.from(needle).toString('latin1').slice(0, 24)}» in chiaro`).toBe(false);
    }
  });

  it('un ospite non ha un archivio dei plugin: non può installarne', async () => {
    const guest = await service().enterGuest();
    open.push(guest);
    expect(guest.isGuest).toBe(true);
    expect(guest.pluginStore()).toBeNull();
    const host = hostFor(guest);
    await host.init();
    expect(host.available).toBe(false);
    await expect(host.install(await parsePluginFile(dist('oscura-numeri')))).rejects.toBeInstanceOf(PluginError);
    expect(await host.outgoing('3331234567')).toBe('3331234567');
  });

  it('cancellare l\'account porta via anche i plugin', async () => {
    const svc = service();
    const username = uname();
    const s = await svc.createStandard({ username, password: PASSWORD, displayName: 'Prova' });
    const host = hostFor(s);
    await host.init();
    await host.install(await parsePluginFile(dist('oscura-numeri')));
    await s.deleteAccount(PASSWORD);
    expect(await Vault.exists(username)).toBe(false);
  });
});
