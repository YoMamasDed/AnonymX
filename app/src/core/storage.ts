import type { Bytes } from './bytes.js';
import type { VaultOp } from './vault.js';

export type { VaultOp } from './vault.js';

export interface Storage {
  get<T>(table: string, id: string): Promise<T | undefined>;
  put(table: string, id: string, value: unknown): Promise<void>;
  delete(table: string, id: string): Promise<void>;
  list<T>(table: string): Promise<T[]>;
  count(table: string): Promise<number>;
  clearTable(table: string): Promise<number>;
  batch(ops: VaultOp[]): Promise<void>;
  getBlob(table: string, id: string): Promise<Bytes | undefined>;
  putBlob(table: string, id: string, data: Uint8Array): Promise<void>;
  putChunk(id: string, data: Uint8Array): Promise<void>;
  getChunk(id: string): Promise<Bytes | undefined>;
  deleteChunks(ids: string[]): Promise<void>;
  rekey(): Promise<void>;
}

type Row = { kind: 'json'; value: unknown } | { kind: 'blob'; value: Bytes };

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class MemoryStorage implements Storage {
  private readonly tables = new Map<string, Map<string, Row>>();
  private readonly chunks = new Map<string, Bytes>();

  private table(name: string): Map<string, Row> {
    let t = this.tables.get(name);
    if (!t) {
      t = new Map();
      this.tables.set(name, t);
    }
    return t;
  }

  async get<T>(table: string, id: string): Promise<T | undefined> {
    const row = this.tables.get(table)?.get(id);
    if (!row) return undefined;
    if (row.kind !== 'json') throw new Error('la riga è un blob');
    return clone(row.value) as T;
  }

  async put(table: string, id: string, value: unknown): Promise<void> {
    this.table(table).set(id, { kind: 'json', value: clone(value) });
  }

  async delete(table: string, id: string): Promise<void> {
    this.tables.get(table)?.delete(id);
  }

  async list<T>(table: string): Promise<T[]> {
    const t = this.tables.get(table);
    if (!t) return [];
    return [...t.values()].map((r) => {
      if (r.kind !== 'json') throw new Error('la riga è un blob');
      return clone(r.value) as T;
    });
  }

  async count(table: string): Promise<number> {
    return this.tables.get(table)?.size ?? 0;
  }

  async clearTable(table: string): Promise<number> {
    const n = this.tables.get(table)?.size ?? 0;
    this.tables.delete(table);
    return n;
  }

  async batch(ops: VaultOp[]): Promise<void> {
    for (const op of ops) if (!('delete' in op)) clone(op.value);
    for (const op of ops) {
      if ('delete' in op) this.tables.get(op.table)?.delete(op.id);
      else this.table(op.table).set(op.id, { kind: 'json', value: clone(op.value) });
    }
  }

  async getBlob(table: string, id: string): Promise<Bytes | undefined> {
    const row = this.tables.get(table)?.get(id);
    if (!row) return undefined;
    if (row.kind !== 'blob') throw new Error('la riga non è un blob');
    return clone(row.value);
  }

  async putBlob(table: string, id: string, data: Uint8Array): Promise<void> {
    this.table(table).set(id, { kind: 'blob', value: new Uint8Array(data) });
  }

  async putChunk(id: string, data: Uint8Array): Promise<void> {
    this.chunks.set(id, new Uint8Array(data));
  }

  async getChunk(id: string): Promise<Bytes | undefined> {
    const v = this.chunks.get(id);
    return v === undefined ? undefined : new Uint8Array(v);
  }

  async deleteChunks(ids: string[]): Promise<void> {
    for (const id of ids) this.chunks.delete(id);
  }

  get chunkCount(): number {
    return this.chunks.size;
  }

  async rekey(): Promise<void> {
  }
}
