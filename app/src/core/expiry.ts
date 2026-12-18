/**
 * Auto-distruzione per inattività.
 *
 * Questo modulo NON dipende dalla crittografia: legge soltanto la policy in
 * chiaro (`giorni` e `ultimo accesso`) e, se il tempo è scaduto, cancella il
 * database. Deve poter girare prima dello sblocco, e anche dentro il service
 * worker (Periodic Background Sync, dove il browser lo offre).
 *
 * LIMITE ONESTO: un'app web non è un demone. La distruzione avviene quando
 * l'app (o, su Chromium con PWA installata, il service worker) viene eseguita
 * dopo la scadenza, non allo scadere esatto del timer. Chi ha il dispositivo in
 * mano e non apre mai l'app non fa scattare nulla.
 */

export const DB_PREFIX = 'ax1-';
/**
 * v2: aggiunge lo store `chunks`, fuori dalla rotazione delle chiavi (vedi vault.ts):
 * i blocchi dei file grandi sono già cifrati con una chiave per file, e riscriverli a ogni
 * rotazione costerebbe memoria e tempo proporzionali a tutti gli allegati.
 */
export const DB_VERSION = 2;
export const STORE_META = 'meta';
export const STORE_ROWS = 'rows';
export const STORE_CHUNKS = 'chunks';
export const DAY_MS = 86_400_000;

export interface PolicyRecord {
  /** 0 = disattivata. */
  destructDays: number;
  lastActiveAt: number;
}

export const DESTRUCT_CHOICES = [0, 15, 30, 90] as const;

function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    // Senza numero di versione: si apre quella che c'è, qualunque sia, senza forzare un upgrade.
    const r = indexedDB.open(name);
    r.onupgradeneeded = () => {
      // Il database non esiste (o non è nostro): non vogliamo crearlo.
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

/** Cancella ogni account locale la cui inattività ha superato il limite. Ritorna quanti. */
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
