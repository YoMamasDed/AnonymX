/**
 * Dove stanno i plugin installati: nello stesso archivio cifrato dell'account (la cassaforte),
 * quindi protetti a riposo dalla password come tutto il resto. Gli ospiti non hanno archivio: per
 * loro non esiste un `PluginStore` e i plugin sono semplicemente indisponibili.
 */

import type { Bytes } from '../core/bytes';
import type { Storage } from '../core/storage';
import type { Theme } from '../ui/theme';
import { PLUGIN_HOOKS, type PluginHook, type PluginKind } from './types';

export interface PluginRecord {
  v: 1;
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  kind: PluginKind;
  hooks: PluginHook[];
  enabled: boolean;
  installedAt: number;
  sha256: string;
  /** Dimensione del modulo in byte (0 per i temi). */
  size: number;
  theme?: Theme;
}

export interface PluginStore {
  list(): Promise<PluginRecord[]>;
  /** Salva (o sostituisce) un plugin: il record e, per i filtri, il modulo. */
  put(record: PluginRecord, wasm: Bytes | null): Promise<void>;
  getWasm(id: string): Promise<Bytes | undefined>;
  remove(id: string): Promise<void>;
}

const T_ROWS = 'plugins';
const T_WASM = 'plugin-wasm';

function isRecord(v: unknown): v is PluginRecord {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    r.v === 1 &&
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    typeof r.version === 'string' &&
    (r.kind === 'filter' || r.kind === 'theme') &&
    Array.isArray(r.hooks) &&
    r.hooks.every((h) => PLUGIN_HOOKS.includes(h as PluginHook)) &&
    typeof r.enabled === 'boolean' &&
    typeof r.installedAt === 'number' &&
    typeof r.sha256 === 'string'
  );
}

export class StoragePluginStore implements PluginStore {
  constructor(private readonly storage: Storage) {}

  async list(): Promise<PluginRecord[]> {
    const rows = await this.storage.list<unknown>(T_ROWS);
    return rows.filter(isRecord).sort((a, b) => a.installedAt - b.installedAt || a.id.localeCompare(b.id));
  }

  async put(record: PluginRecord, wasm: Bytes | null): Promise<void> {
    // Prima il modulo, poi il record: un'interruzione a metà lascia al più un modulo orfano, mai un record senza modulo.
    if (wasm) await this.storage.putBlob(T_WASM, record.id, wasm);
    await this.storage.put(T_ROWS, record.id, record);
  }

  getWasm(id: string): Promise<Bytes | undefined> {
    return this.storage.getBlob(T_WASM, id);
  }

  async remove(id: string): Promise<void> {
    await this.storage.delete(T_ROWS, id);
    await this.storage.delete(T_WASM, id);
  }
}
