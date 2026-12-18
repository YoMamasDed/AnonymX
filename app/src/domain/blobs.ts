import { sha256 } from '@noble/hashes/sha2.js';

import { b64, b64u, bs, concat, fromB64, randomBytes, utf8, type Bytes } from '../core/bytes.js';
import type { Storage } from '../core/storage.js';
import type { MediaType } from './types.js';

export const CHUNK_BYTES = 256 * 1024;

export const metaTable = (contactId: string): string => `bm:${contactId}`;
const chunkKey = (blobId: string, n: number): string => `${blobId}.${n}`;

export interface BlobMeta {
  id: string;
  dir: 'in' | 'out';
  type: MediaType;
  size: number;
  chunks: number;
  sha: string;
  key: string;
  complete: boolean;
  createdAt: number;
}

export class BlobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlobError';
  }
}

export const chunkCount = (size: number): number => Math.max(1, Math.ceil(size / CHUNK_BYTES));

function aad(id: string, n: number, chunks: number, size: number): Bytes {
  return utf8(`ANONYMX-BLOB-v1|${id}|${n}|${chunks}|${size}`);
}

async function importKey(raw: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey('raw', raw as Bytes, 'AES-GCM', false, usages);
}

async function sealChunk(key: CryptoKey, meta: Pick<BlobMeta, 'id' | 'chunks' | 'size'>, n: number, plain: Uint8Array): Promise<Bytes> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(meta.id, n, meta.chunks, meta.size), tagLength: 128 }, key, plain as Bytes),
  );
  return concat(iv, ct);
}

async function openChunk(key: CryptoKey, meta: Pick<BlobMeta, 'id' | 'chunks' | 'size'>, n: number, sealed: Bytes): Promise<Bytes> {
  if (sealed.length < 12 + 16) throw new BlobError('blocco troppo corto');
  try {
    return bs(
      new Uint8Array(
        await globalThis.crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: aad(meta.id, n, meta.chunks, meta.size), tagLength: 128 },
          key,
          sealed.subarray(12),
        ),
      ),
    );
  } catch {
    throw new BlobError('blocco non autenticato');
  }
}

export interface WriterInit {
  id: string;
  dir: 'in' | 'out';
  type: MediaType;
  size: number;
  sha?: string;
  now: number;
}

export class BlobWriter {
  private n = 0;
  private parts: Uint8Array[] = [];
  private buffered = 0;
  private received = 0;
  private readonly hash = sha256.create();
  private finished = false;
  private aborted = false;

  private constructor(
    private readonly storage: Storage,
    private readonly contactId: string,
    private readonly meta: BlobMeta,
    private readonly key: CryptoKey,
    private readonly expectedSha: string | undefined,
  ) {}

  static async create(storage: Storage, contactId: string, init: WriterInit): Promise<BlobWriter> {
    if (!Number.isSafeInteger(init.size) || init.size < 1) throw new BlobError('dimensione non valida');
    const rawKey = randomBytes(32);
    const meta: BlobMeta = {
      id: init.id,
      dir: init.dir,
      type: init.type,
      size: init.size,
      chunks: chunkCount(init.size),
      sha: init.sha ?? '',
      key: b64(rawKey),
      complete: false,
      createdAt: init.now,
    };
    const key = await importKey(rawKey, ['encrypt']);
    rawKey.fill(0);
    await storage.put(metaTable(contactId), init.id, meta);
    return new BlobWriter(storage, contactId, meta, key, init.sha);
  }

  get bytesWritten(): number {
    return this.received;
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.finished || this.aborted) throw new BlobError('scrittura già chiusa');
    if (this.received + data.length > this.meta.size) throw new BlobError('più dati di quelli annunciati');
    this.received += data.length;
    this.hash.update(data);
    this.parts.push(data);
    this.buffered += data.length;
    while (this.buffered >= CHUNK_BYTES) await this.flushOne(CHUNK_BYTES);
  }

  private async flushOne(max: number): Promise<void> {
    const joined = this.parts.length === 1 ? this.parts[0]! : concat(...this.parts);
    const take = Math.min(max, joined.length);
    const chunk = joined.subarray(0, take);
    const rest = joined.subarray(take);
    this.parts = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
    const sealed = await sealChunk(this.key, this.meta, this.n, chunk);
    await this.storage.putChunk(chunkKey(this.meta.id, this.n), sealed);
    this.n++;
  }

  async finish(): Promise<BlobMeta> {
    if (this.finished || this.aborted) throw new BlobError('scrittura già chiusa');
    this.finished = true;
    try {
      if (this.buffered > 0) await this.flushOne(this.buffered);
      if (this.received !== this.meta.size) throw new BlobError('dimensione diversa da quella annunciata');
      const sha = b64u(this.hash.digest());
      if (this.expectedSha !== undefined && sha !== this.expectedSha) throw new BlobError("l'hash non corrisponde");
      if (this.n !== this.meta.chunks) throw new BlobError('numero di blocchi inatteso');
      return { ...this.meta, sha, complete: true };
    } catch (e) {
      await this.cleanup();
      throw e;
    }
  }

  async abort(): Promise<void> {
    if (this.aborted) return;
    this.aborted = true;
    await this.cleanup();
  }

  private async cleanup(): Promise<void> {
    this.aborted = true;
    const ids: string[] = [];
    for (let i = 0; i < this.meta.chunks; i++) ids.push(chunkKey(this.meta.id, i));
    try {
      await this.storage.deleteChunks(ids);
      await this.storage.delete(metaTable(this.contactId), this.meta.id);
    } catch {
    }
  }
}

export interface ByteSource {
  readonly size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

export async function storeBlob(
  storage: Storage,
  contactId: string,
  init: { id: string; type: MediaType; now: number },
  source: ByteSource,
): Promise<BlobMeta> {
  const writer = await BlobWriter.create(storage, contactId, { id: init.id, dir: 'out', type: init.type, size: source.size, now: init.now });
  try {
    for (let off = 0; off < source.size; off += CHUNK_BYTES) {
      const buf = new Uint8Array(await source.slice(off, Math.min(source.size, off + CHUNK_BYTES)).arrayBuffer());
      await writer.write(buf);
    }
    return await writer.finish();
  } catch (e) {
    await writer.abort();
    throw e;
  }
}

export class BlobReader {
  private constructor(
    private readonly storage: Storage,
    readonly meta: BlobMeta,
    private readonly key: CryptoKey,
  ) {}

  static async open(storage: Storage, contactId: string, blobId: string): Promise<BlobReader | undefined> {
    const meta = await storage.get<BlobMeta>(metaTable(contactId), blobId);
    if (!meta || !meta.complete || meta.id !== blobId) return undefined;
    const key = await importKey(fromB64(meta.key), ['decrypt']);
    return new BlobReader(storage, meta, key);
  }

  async chunk(n: number): Promise<Bytes> {
    if (!Number.isInteger(n) || n < 0 || n >= this.meta.chunks) throw new BlobError('blocco fuori intervallo');
    const sealed = await this.storage.getChunk(chunkKey(this.meta.id, n));
    if (!sealed) throw new BlobError('blocco mancante');
    return openChunk(this.key, this.meta, n, sealed);
  }

  async toBlob(mime: string): Promise<Blob> {
    const parts: Bytes[] = [];
    for (let n = 0; n < this.meta.chunks; n++) parts.push(await this.chunk(n));
    return new Blob(parts, { type: mime });
  }
}

function chunkIds(meta: Pick<BlobMeta, 'id' | 'chunks'>): string[] {
  const out: string[] = [];
  for (let i = 0; i < meta.chunks; i++) out.push(chunkKey(meta.id, i));
  return out;
}

export async function deleteBlob(storage: Storage, contactId: string, blobId: string): Promise<void> {
  const meta = await storage.get<BlobMeta>(metaTable(contactId), blobId);
  if (meta) await storage.deleteChunks(chunkIds(meta));
  await storage.delete(metaTable(contactId), blobId);
}

export async function purgeContactBlobs(storage: Storage, contactId: string): Promise<void> {
  const metas = await storage.list<BlobMeta>(metaTable(contactId));
  const ids: string[] = [];
  for (const m of metas) ids.push(...chunkIds(m));
  await storage.deleteChunks(ids);
  await storage.clearTable(metaTable(contactId));
}

export async function purgeIncomplete(storage: Storage, contactIds: Iterable<string>): Promise<number> {
  let removed = 0;
  for (const contactId of contactIds) {
    for (const m of await storage.list<BlobMeta>(metaTable(contactId))) {
      if (m.complete) continue;
      await storage.deleteChunks(chunkIds(m));
      await storage.delete(metaTable(contactId), m.id);
      removed++;
    }
  }
  return removed;
}
