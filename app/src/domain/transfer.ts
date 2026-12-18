/**
 * Trasferimento di un allegato su un canale dati P2P.
 *
 * È il DESTINATARIO a chiedere ("pull"): il mittente non spinge mai nulla a chi non l'ha
 * voluto, e chi riceve decide quando spendere banda e disco.
 *
 * Fotogrammi (un messaggio del canale = un fotogramma, ≤ 16 KiB, così funzionano in tutti i browser):
 *
 *   destinatario → mittente   GET  = 0x01 ‖ tid(utf8)
 *   mittente → destinatario   DATA = 0x02 ‖ byte…      (ripetuto)
 *                             END  = 0x03              (tutto inviato)
 *                             ERR  = 0x04 ‖ codice(utf8)
 *   destinatario → mittente   DONE = 0x05              (ricevuto e verificato)
 *
 * Integrità: dimensione e SHA-256 sono annunciati nell'offerta, che viaggia nel canale E2EE di
 * Signal; chi riceve verifica entrambi a fine corsa (BlobWriter.finish). Il canale stesso è
 * già autenticato e cifrato da DTLS, la cui impronta è nell'SDP scambiato in E2EE.
 */

import { fromUtf8, utf8 } from '../core/bytes.js';
import type { DataLink } from './rtc.js';

const GET = 1;
const DATA = 2;
const END = 3;
const ERR = 4;
const DONE = 5;

/** Byte utili per fotogramma (più il byte di tipo = 16 KiB). */
export const FRAME_PAYLOAD = 16 * 1024 - 1;

export type ServeError = 'notfound' | 'denied' | 'busy' | 'failed';

export class TransferError extends Error {
  constructor(
    message: string,
    readonly code: 'closed' | 'timeout' | 'remote' | 'protocol' | 'aborted' | 'integrity',
  ) {
    super(message);
    this.name = 'TransferError';
  }
}

export interface BlobSource {
  readonly size: number;
  readonly chunks: number;
  chunk(n: number): Promise<Uint8Array>;
}

export interface BlobSink {
  write(data: Uint8Array): Promise<void>;
  /** Verifica finale (dimensione, hash…). Lancia se non va bene. */
  finish(): Promise<void>;
}

export interface TransferOptions {
  onProgress?: (bytes: number) => void;
  /** Millisecondi senza alcun fotogramma dopo i quali ci si arrende. */
  idleMs?: number;
  signal?: AbortSignal;
}

/**
 * Coda di fotogrammi con attesa: trasforma il callback del canale in qualcosa che si può `await`.
 * Ha un TETTO di byte in attesa: un'altra parte che inonda il canale (fuori dal protocollo) non deve poter
 * far crescere la memoria della scheda; oltre il tetto la coda si svuota e chi la legge riceve un errore.
 */
class FrameQueue {
  private items: Uint8Array[] = [];
  private queuedBytes = 0;
  private overflowed = false;
  private waiter: (() => void) | null = null;
  private closedFlag = false;

  constructor(private readonly maxBytes: number) {}

  push(frame: Uint8Array): void {
    if (this.overflowed) return;
    this.queuedBytes += frame.length;
    if (this.queuedBytes > this.maxBytes) {
      this.overflowed = true;
      this.items = [];
      this.queuedBytes = 0;
      this.wake();
      return;
    }
    this.items.push(frame);
    this.wake();
  }

  close(): void {
    this.closedFlag = true;
    this.wake();
  }

  private wake(): void {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  async next(idleMs: number, signal?: AbortSignal): Promise<Uint8Array> {
    for (;;) {
      if (signal?.aborted) throw new TransferError('annullato', 'aborted');
      if (this.overflowed) throw new TransferError('l\'altra parte ha inviato più dati del previsto', 'protocol');
      const item = this.items.shift();
      if (item) {
        this.queuedBytes -= item.length;
        return item;
      }
      if (this.closedFlag) throw new TransferError('il collegamento si è chiuso', 'closed');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiter = null;
          reject(new TransferError('nessuna risposta', 'timeout'));
        }, idleMs);
        const onAbort = () => {
          clearTimeout(timer);
          this.waiter = null;
          reject(new TransferError('annullato', 'aborted'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        this.waiter = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
      });
    }
  }
}

function frame(type: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(1 + body.length);
  out[0] = type;
  out.set(body, 1);
  return out;
}

/** Byte che il mittente si aspetta di ricevere mentre serve: solo richiesta e conferma, pochi byte. */
const SERVE_QUEUE_BYTES = 64 * 1024;
/** Margine oltre la dimensione annunciata (intestazioni dei fotogrammi, END): il resto è fuori protocollo. */
const PULL_QUEUE_SLACK = 256 * 1024;

function listen(link: DataLink, maxBytes: number): FrameQueue {
  const q = new FrameQueue(maxBytes);
  link.onMessage((d) => q.push(d));
  link.onClose(() => q.close());
  return q;
}

/**
 * Lato del mittente: aspetta la richiesta, risolve il `tid` in un contenuto e lo invia.
 * `lookup` può rifiutare (non trovato, non permesso…): in quel caso il destinatario riceve ERR.
 */
export async function serveOverLink(
  link: DataLink,
  lookup: (tid: string) => Promise<BlobSource | ServeError>,
  options: TransferOptions = {},
): Promise<void> {
  const idleMs = options.idleMs ?? 20_000;
  const q = listen(link, SERVE_QUEUE_BYTES);
  const first = await q.next(idleMs, options.signal);
  if (first[0] !== GET || first.length < 2 || first.length > 64) throw new TransferError('richiesta non valida', 'protocol');
  let tid: string;
  try {
    tid = fromUtf8(first.subarray(1));
  } catch {
    throw new TransferError('richiesta non valida', 'protocol');
  }
  const found = await lookup(tid);
  if (typeof found === 'string') {
    await link.send(frame(ERR, utf8(found)));
    throw new TransferError(`richiesta respinta: ${found}`, 'remote');
  }
  let sent = 0;
  for (let n = 0; n < found.chunks; n++) {
    if (options.signal?.aborted) throw new TransferError('annullato', 'aborted');
    const buf = await found.chunk(n);
    for (let off = 0; off < buf.length; off += FRAME_PAYLOAD) {
      const part = buf.subarray(off, Math.min(buf.length, off + FRAME_PAYLOAD));
      await link.send(frame(DATA, part));
      sent += part.length;
      options.onProgress?.(sent);
    }
  }
  if (sent !== found.size) throw new TransferError('dimensione dell\'allegato incoerente', 'protocol');
  await link.send(frame(END));
  // Il destinatario conferma dopo aver verificato l'hash. Se il canale cade prima, pazienza.
  const done = await q.next(idleMs, options.signal);
  if (done[0] === ERR) throw new TransferError('il destinatario ha respinto il contenuto', 'remote');
  if (done[0] !== DONE) throw new TransferError('conferma inattesa', 'protocol');
}

/**
 * Lato del destinatario: chiede il contenuto e lo versa in `sink`. Ritorna a verifica avvenuta.
 * Non si fida del mittente: scarta qualsiasi byte oltre la dimensione annunciata.
 */
export async function pullOverLink(
  link: DataLink,
  request: { tid: string; size: number },
  sink: BlobSink,
  options: TransferOptions = {},
): Promise<void> {
  try {
    await pull(link, request, sink, options);
  } catch (e) {
    // Avvisa il mittente: così non resta ad aspettare fino alla scadenza. (Se il canale è già
    // caduto, o l'errore viene da lui, non c'è nessuno da avvisare: l'invio fallisce in silenzio.)
    const fromRemote = e instanceof TransferError && (e.code === 'remote' || e.code === 'closed');
    if (!fromRemote) await link.send(frame(ERR, utf8('failed'))).catch(() => undefined);
    throw e;
  }
}

async function pull(
  link: DataLink,
  request: { tid: string; size: number },
  sink: BlobSink,
  options: TransferOptions,
): Promise<void> {
  const idleMs = options.idleMs ?? 20_000;
  const q = listen(link, request.size + PULL_QUEUE_SLACK + Math.ceil(request.size / 1024) * 2);
  await link.send(frame(GET, utf8(request.tid)));
  let received = 0;
  // Le scritture sull'archivio sono più lente della rete: si accodano e restano in ordine.
  let writes: Promise<void> = Promise.resolve();
  let failure: unknown = null;
  for (;;) {
    const f = await q.next(idleMs, options.signal);
    if (failure) break;
    const type = f[0];
    if (type === DATA) {
      const part = f.subarray(1);
      received += part.length;
      if (received > request.size) throw new TransferError('il mittente invia più dati di quelli annunciati', 'protocol');
      writes = writes.then(async () => {
        if (failure) return;
        try {
          await sink.write(part);
        } catch (e) {
          failure = e;
        }
      });
      options.onProgress?.(received);
      continue;
    }
    if (type === END) break;
    if (type === ERR) {
      let code = 'failed';
      try {
        code = fromUtf8(f.subarray(1)).slice(0, 20);
      } catch {
        // codice illeggibile
      }
      throw new TransferError(`il mittente ha risposto: ${code}`, 'remote');
    }
    throw new TransferError('fotogramma inatteso', 'protocol');
  }
  await writes;
  if (failure) throw failure;
  if (received !== request.size) throw new TransferError('trasferimento incompleto', 'integrity');
  try {
    await sink.finish();
  } catch (e) {
    throw new TransferError(e instanceof Error ? e.message : 'verifica fallita', 'integrity');
  }
  await link.send(frame(DONE));
}
