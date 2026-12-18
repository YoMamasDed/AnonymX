export const DB_PREFIX = 'ax1-';
export const DB_VERSION = 2;
export const STORE_META = 'meta';
export const STORE_ROWS = 'rows';
export const STORE_CHUNKS = 'chunks';
export const DAY_MS = 86_400_000;

export interface PolicyRecord {
  destructDays: number;
  lastActiveAt: number;
}

export const DESTRUCT_CHOICES = [0, 15, 30, 90] as const;

function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    const r = indexedDB.open(name);
    r.onupgradeneeded = () => {
      r.transaction?.abort();
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  });
}

function readPolicy(db: IDBDatabase): Promise<PolicyRecord | undefined> {
  return new Promise((resolve) => {
    if (!db.objectStoreNames.contains(STORE_META)) return resolve(undefined);
    const r = db.transaction(STORE_META).objectStore(STORE_META).get('policy');
    r.onsuccess = () => resolve(r.result as PolicyRecord | undefined);
    r.onerror = () => resolve(undefined);
  });
}

function removeDb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => resolve();
    r.onblocked = () => resolve();
  });
}

export function isExpired(policy: PolicyRecord | undefined, now: number): boolean {
  if (!policy) return false;
  if (!Number.isFinite(policy.destructDays) || policy.destructDays <= 0) return false;
  if (!Number.isFinite(policy.lastActiveAt)) return false;
  return now - policy.lastActiveAt > policy.destructDays * DAY_MS;
}

export async function destroyExpiredVaults(now = Date.now()): Promise<number> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return 0;
  let destroyed = 0;
  const all = await indexedDB.databases();
  for (const info of all) {
    const name = info.name;
    if (!name || !name.startsWith(DB_PREFIX)) continue;
    const db = await openExisting(name);
    if (!db) continue;
    const policy = await readPolicy(db);
    db.close();
    if (isExpired(policy, now)) {
      await removeDb(name);
      destroyed++;
    }
  }
  return destroyed;
}
