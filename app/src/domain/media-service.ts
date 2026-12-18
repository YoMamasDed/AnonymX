/**
 * Allegati ricevuti e serviti su canale dati P2P.
 *
 * Il mittente annuncia un allegato con un messaggio `media` (nella chat, cifrato E2EE come
 * ogni altro). Il contenuto viaggia a parte, direttamente tra i due dispositivi:
 *
 *   destinatario                                       mittente
 *   ────────────                                       ────────
 *   fetch():  crea la sessione, raccoglie i candidati
 *             rtc{xfer, offer, sdp, ref=tid}  ───────▶ serve(): controlla che l'allegato esista,
 *                                                       che sia suo e che il livello lo consenta
 *             ◀────────────  rtc{xfer, answer, sdp}
 *             canale dati aperto
 *             GET tid  ──────────────────────────────▶ invia i blocchi
 *             ◀──────────────────  DATA… END
 *             verifica dimensione + SHA-256
 *             DONE  ─────────────────────────────────▶
 *
 * Chi RICEVE decide: il livello di relazione si controlla in ricezione, la politica ICE
 * (relay-only per chi non è un Amico Fidato) la sceglie ciascun lato per l'altro.
 */

import type { Storage } from '../core/storage.js';
import { AbortedError, TimeoutError, deferred, withTimeout, type Deferred } from './async.js';
import { BlobReader, BlobWriter, deleteBlob, metaTable, type BlobMeta } from './blobs.js';
import { UserError } from './errors.js';
import { capabilityOf, contentMatches } from './media.js';
import { allowed } from './permissions.js';
import type { DataSession } from './rtc.js';
import type { RtcHost } from './rtc-host.js';
import { checkLocalSdp, checkRemoteSdp } from './sdp.js';
import { msgTable, pad10 } from './tables.js';
import { TransferError, pullOverLink, serveOverLink, type BlobSink, type BlobSource } from './transfer.js';
import { MEDIA_LIMITS, type Contact, type MediaRef, type StoredMessage } from './types.js';
import { newId16, type RtcMessage, type RtcReason } from './wire.js';

export interface MediaHost extends RtcHost {
  readonly storage: Storage;
  autoDownload(): boolean;
  /** Esegue `fn` nella coda delle operazioni del motore (scritture serializzate). */
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
}

export interface TransferInfo {
  blobId: string;
  contactId: string;
  dir: 'in' | 'out';
  phase: 'connecting' | 'transferring';
  loaded: number;
  total: number;
}

const OFFER_TTL_MS = 60_000;
const ANSWER_MS = 30_000;
const LINK_MS = 25_000;
const MAX_PULLS = 4;
const MAX_SERVES = 3;
const AUTO_CONCURRENCY = 2;
const OFFERS_PER_MINUTE = 12;
const PROGRESS_EVERY_MS = 150;

/** Il mittente ha chiuso la sessione con un motivo (rtc `end`). */
class RemoteEnd extends Error {
  constructor(readonly reason: RtcReason | 'unreachable') {
    super(`terminata dall'altro lato: ${reason}`);
    this.name = 'RemoteEnd';
  }
}

interface Entry {
  kind: 'pull' | 'serve';
  contactId: string;
  blobId: string;
  session: DataSession;
  abort: AbortController;
  /** Solo per `pull`: la risposta SDP del mittente. */
  answer: Deferred<string>;
  /** Se il contatto ha chiuso la sessione di sua iniziativa: il motivo (distingue "annullato da noi"). */
  remoteEnd: RemoteEnd | null;
}

export class MediaService {
  private readonly infos = new Map<string, TransferInfo>();
  private readonly errors = new Map<string, string>();
  private readonly sessions = new Map<string, Entry>();
  /** Scaricamenti in corso, per allegato: permettono di annullare anche prima che la sessione esista. */
  private readonly pending = new Map<string, { contactId: string; abort: AbortController }>();
  private readonly offerTimes = new Map<string, number[]>();
  private readonly lastEmit = new Map<string, number>();
  private readonly autoQueue: Array<{ contactId: string; seq: number }> = [];
  private autoRunning = 0;
  private pulls = 0;
  private serves = 0;
  private closed = false;

  constructor(private readonly host: MediaHost) {}

  // ───────────── stato per l'interfaccia ─────────────

  info(blobId: string): TransferInfo | undefined {
    const i = this.infos.get(blobId);
    return i ? { ...i } : undefined;
  }

  /** Perché è fallito l'ultimo tentativo su questo allegato (solo in memoria). */
  lastError(blobId: string): string | undefined {
    return this.errors.get(blobId);
  }

  private touch(info: TransferInfo, throttle = false): void {
    if (throttle) {
      const t = this.lastEmit.get(info.blobId) ?? 0;
      const now = Date.now();
      if (now - t < PROGRESS_EVERY_MS) return;
      this.lastEmit.set(info.blobId, now);
    }
    this.host.emit({ type: 'transfer', contactId: info.contactId, blobId: info.blobId });
  }

  // ───────────── scaricamento (destinatario) ─────────────

  /** Programma il download automatico di un allegato appena arrivato, se la politica lo consente. */
  maybeAutoFetch(contactId: string, seq: number): void {
    const h = this.host;
    if (this.closed || !h.rtc || !h.autoDownload()) return;
    void (async () => {
      const m = await h.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
      const media = m?.media;
      if (!m || m.dir !== 'in' || !media || media.state !== 'offered') return;
      if (media.once) return; // le foto «una sola volta» partono solo su richiesta esplicita
      if (media.type !== 'image' && media.type !== 'voice') return;
      if (media.size > MEDIA_LIMITS.autoBytes) return;
      if (this.autoQueue.filter((j) => j.contactId === contactId).length >= MEDIA_LIMITS.autoQueue) return;
      this.autoQueue.push({ contactId, seq });
      this.pumpAuto();
    })().catch(() => undefined);
  }

  private pumpAuto(): void {
    while (!this.closed && this.autoRunning < AUTO_CONCURRENCY && this.autoQueue.length > 0) {
      const job = this.autoQueue.shift()!;
      this.autoRunning++;
      this.fetch(job.contactId, job.seq, { auto: true })
        .catch(() => undefined)
        .finally(() => {
          this.autoRunning--;
          this.pumpAuto();
        });
    }
  }

  /**
   * Scarica un allegato annunciato. Con `auto` gli errori non arrivano al chiamante (restano
   * come stato "fallito" sul messaggio); da un tocco dell'utente invece sì, per mostrarli.
   */
  async fetch(contactId: string, seq: number, options: { auto?: boolean } = {}): Promise<void> {
    const h = this.host;
    const c = h.contact(contactId);
    if (!c || c.state !== 'active') throw new UserError('Contatto non disponibile.');
    const m = await h.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
    const media = m?.media;
    if (!m || m.dir !== 'in' || !media?.tid) throw new UserError('Allegato non trovato.');
    if (media.state === 'ready') return;
    if (this.closed || this.infos.has(media.blobId)) return;
    if (!allowed(capabilityOf(media.type), c.levelIGive, c.kind, h.selfKind)) {
      throw new UserError('Il livello di relazione con questo contatto non permette di ricevere questo tipo di allegato.');
    }
    if (!h.rtc) throw new UserError('Questo dispositivo non supporta le connessioni dirette.');
    if (this.pulls >= MAX_PULLS) throw new UserError('Ci sono già troppi scaricamenti in corso: riprova tra poco.');

    // Da qui al registro è tutto sincrono: due tocchi ravvicinati non avviano due trasferimenti.
    const info: TransferInfo = { blobId: media.blobId, contactId, dir: 'in', phase: 'connecting', loaded: 0, total: media.size };
    this.infos.set(media.blobId, info);
    this.errors.delete(media.blobId);
    this.pulls++;
    this.touch(info);
    const abort = new AbortController();
    this.pending.set(media.blobId, { contactId, abort });
    let failure: string | null = null;
    try {
      await this.runPull(c, seq, media, info, abort);
    } catch (e) {
      failure = this.describe(e);
      await this.markFailed(contactId, seq, media.blobId);
      this.errors.set(media.blobId, failure);
    } finally {
      this.pulls--;
      this.pending.delete(media.blobId);
      this.infos.delete(media.blobId);
      this.lastEmit.delete(media.blobId);
      h.emit({ type: 'transfer', contactId, blobId: media.blobId });
      h.emit({ type: 'messages', contactId });
    }
    if (failure !== null && !options.auto) throw new UserError(failure);
  }

  private async runPull(c: Contact, seq: number, media: MediaRef, info: TransferInfo, abort: AbortController): Promise<void> {
    const h = this.host;
    const ice = await h.iceConfig(c.levelIGive);
    if (abort.signal.aborted) throw new UserError('Scaricamento annullato.');
    const sid = newId16().text;
    const session = h.rtc!.data(ice, 'offerer');
    const entry: Entry = { kind: 'pull', contactId: c.id, blobId: media.blobId, session, abort, answer: deferred<string>(), remoteEnd: null };
    this.sessions.set(sid, entry);
    let writer: BlobWriter | null = null;
    let offered = false;
    let done = false;
    try {
      const offer = await session.createOffer();
      if (abort.signal.aborted) throw new AbortedError();
      const bad = checkLocalSdp(offer, ice.policy);
      if (bad) throw new UserError(`Collegamento annullato: ${bad}.`);
      offered = true;
      await h.sendRtc(c.id, { k: 'rtc', sid, p: 'xfer', op: 'offer', sdp: offer, ref: media.tid! }, OFFER_TTL_MS, () => {
        entry.answer.reject(new RemoteEnd('unreachable'));
      });
      const answer = await withTimeout(entry.answer.promise, ANSWER_MS, 'risposta del contatto', abort.signal);
      const badRemote = checkRemoteSdp(answer, 'xfer');
      if (badRemote) throw new Error(`risposta non valida (${badRemote})`);
      await session.acceptAnswer(answer);
      const link = await withTimeout(session.link(LINK_MS), LINK_MS + 2000, 'apertura del canale', abort.signal);
      info.phase = 'transferring';
      this.touch(info);

      const w = await BlobWriter.create(h.storage, c.id, {
        id: media.blobId,
        dir: 'in',
        type: media.type,
        size: media.size,
        sha: media.sha,
        now: h.now(),
      });
      writer = w;
      let verified: BlobMeta | null = null;
      let first = true;
      const sink: BlobSink = {
        write: async (data) => {
          if (first) {
            first = false;
            // Il tipo dichiarato deve corrispondere ai primi byte: altrimenti non entra nulla.
            if (!contentMatches(media.type, media.mime, data)) throw new TransferError('il contenuto non corrisponde al tipo annunciato', 'integrity');
          }
          await w.write(data);
        },
        finish: async () => {
          verified = await w.finish();
        },
      };
      await pullOverLink(link, { tid: media.tid!, size: media.size }, sink, {
        signal: abort.signal,
        onProgress: (n) => {
          info.loaded = n;
          this.touch(info, true);
        },
      });
      if (!verified) throw new Error('verifica mancante');
      await link.close().catch(() => undefined);
      await this.commit(c.id, seq, media, verified);
      done = true;
    } catch (e) {
      await writer?.abort();
      if (e instanceof AbortedError || (e instanceof TransferError && e.code === 'aborted')) {
        // Se a chiudere è stato il contatto (es. "non ho più questo allegato") si dice il suo motivo;
        // altrimenti siamo stati noi (chat cancellata, app chiusa, livello abbassato).
        if (entry.remoteEnd) throw entry.remoteEnd;
        throw new UserError('Scaricamento annullato.');
      }
      throw e;
    } finally {
      this.sessions.delete(sid);
      if (offered && !done) {
        void h.sendRtc(c.id, { k: 'rtc', sid, p: 'xfer', op: 'end', why: 'failed' }, 15_000).catch(() => undefined);
      }
      session.close();
    }
  }

  /** Conferma l'allegato sul disco: metadati completi + stato del messaggio, in un unico batch. */
  private async commit(contactId: string, seq: number, media: MediaRef, meta: BlobMeta): Promise<void> {
    const h = this.host;
    await h.exclusive(async () => {
      const m = await h.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
      // Nel frattempo il messaggio (o la chat, o il contatto) può essere stato cancellato.
      if (!m?.media || m.media.blobId !== media.blobId || !h.contact(contactId)) {
        await deleteBlob(h.storage, contactId, media.blobId);
        return;
      }
      await h.storage.batch([
        { table: metaTable(contactId), id: media.blobId, value: meta },
        { table: msgTable(contactId), id: pad10(seq), value: { ...m, media: { ...m.media, state: 'ready' } } },
      ]);
    });
  }

  private async markFailed(contactId: string, seq: number, blobId: string): Promise<void> {
    const h = this.host;
    try {
      await h.exclusive(async () => {
        const m = await h.storage.get<StoredMessage>(msgTable(contactId), pad10(seq));
        if (!m?.media || m.media.blobId !== blobId || m.media.state === 'ready') return;
        await h.storage.put(msgTable(contactId), pad10(seq), { ...m, media: { ...m.media, state: 'failed' } });
      });
    } catch {
      // Se non riusciamo a segnarlo, resta "offerto": si potrà riprovare lo stesso.
    }
  }

  private describe(e: unknown): string {
    if (e instanceof UserError) return e.message;
    if (e instanceof RemoteEnd) {
      switch (e.reason) {
        case 'unreachable':
          return 'Il contatto non è raggiungibile ora: deve avere AnonymX aperto. Riprova più tardi.';
        case 'notfound':
          return 'Il contatto non ha più questo allegato.';
        case 'denied':
          return 'Il contatto non permette questo scaricamento.';
        case 'busy':
          return 'Il contatto ha già troppi trasferimenti in corso: riprova tra poco.';
        default:
          return 'Il contatto non è riuscito ad avviare il collegamento. Riprova più tardi.';
      }
    }
    if (e instanceof TimeoutError) return 'Il contatto non risponde: deve avere AnonymX aperto. Riprova più tardi.';
    if (e instanceof TransferError) {
      switch (e.code) {
        case 'integrity':
          return 'Il file ricevuto è danneggiato o non corrisponde a quello annunciato: scartato.';
        case 'timeout':
          return 'Il trasferimento si è bloccato. Riprova.';
        case 'closed':
          return 'Il collegamento con il contatto si è interrotto. Riprova.';
        case 'remote':
          return e.message.includes('notfound') ? 'Il contatto non ha più questo allegato.' : 'Il contatto ha interrotto il trasferimento.';
        default:
          return 'Trasferimento non riuscito.';
      }
    }
    if (e instanceof Error && /quota/i.test(e.name + e.message)) return 'Spazio insufficiente sul dispositivo.';
    return 'Collegamento diretto non riuscito. Controlla la connessione e riprova.';
  }

  // ───────────── servizio (mittente) ─────────────

  /** Messaggi `rtc` di scopo `xfer` in arrivo da un contatto autenticato. */
  onRtc(contactId: string, msg: RtcMessage): void {
    if (this.closed) return;
    if (msg.op === 'offer') {
      void this.serve(contactId, msg).catch(() => undefined);
      return;
    }
    const entry = this.sessions.get(msg.sid);
    // Una sessione si può pilotare SOLO dal contatto con cui è stata aperta.
    if (!entry || entry.contactId !== contactId) return;
    if (msg.op === 'answer' && entry.kind === 'pull' && msg.sdp) {
      entry.answer.resolve(msg.sdp);
    } else if (msg.op === 'end') {
      entry.remoteEnd = new RemoteEnd(msg.why ?? 'failed');
      entry.answer.reject(entry.remoteEnd);
      entry.abort.abort();
    }
  }

  private offerAllowed(contactId: string): boolean {
    const now = Date.now();
    const recent = (this.offerTimes.get(contactId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= OFFERS_PER_MINUTE) {
      this.offerTimes.set(contactId, recent);
      return false;
    }
    recent.push(now);
    this.offerTimes.set(contactId, recent);
    return true;
  }

  private async serve(contactId: string, msg: RtcMessage): Promise<void> {
    const h = this.host;
    const c = h.contact(contactId);
    if (!c || c.state !== 'active' || !msg.sdp || !msg.ref) return;
    if (this.sessions.has(msg.sid)) return;
    const end = (why: RtcReason) => h.sendRtc(contactId, { k: 'rtc', sid: msg.sid, p: 'xfer', op: 'end', why }, 15_000).catch(() => undefined);
    if (!this.offerAllowed(contactId)) return; // troppe richieste: silenzio
    if (checkRemoteSdp(msg.sdp, 'xfer') !== null) return; // non è ciò che dovrebbe essere: scartata
    if (!h.rtc) return void (await end('failed'));
    if (this.serves >= MAX_SERVES) return void (await end('busy'));

    const reader = await BlobReader.open(h.storage, contactId, msg.ref);
    // Si serve SOLO ciò che abbiamo inviato noi, a QUESTO contatto (la tabella dei metadati è per contatto).
    if (!reader || reader.meta.dir !== 'out') return void (await end('notfound'));
    const type = reader.meta.type;
    if (!allowed(capabilityOf(type), c.levelTheyGive, c.kind, h.selfKind)) return void (await end('denied'));

    let ice;
    try {
      ice = await h.iceConfig(c.levelIGive);
    } catch {
      return void (await end('failed'));
    }
    if (this.closed || this.sessions.has(msg.sid)) return;

    const blobId = reader.meta.id;
    const session = h.rtc.data(ice, 'answerer');
    const abort = new AbortController();
    this.sessions.set(msg.sid, { kind: 'serve', contactId, blobId, session, abort, answer: deferred<string>(), remoteEnd: null });
    this.serves++;
    const info: TransferInfo = { blobId, contactId, dir: 'out', phase: 'connecting', loaded: 0, total: reader.meta.size };
    const previous = this.infos.get(blobId);
    if (!previous) this.infos.set(blobId, info);
    let ok = false;
    try {
      const answer = await session.acceptOffer(msg.sdp);
      if (abort.signal.aborted) throw new AbortedError();
      const bad = checkLocalSdp(answer, ice.policy);
      if (bad) throw new UserError(bad);
      await h.sendRtc(contactId, { k: 'rtc', sid: msg.sid, p: 'xfer', op: 'answer', sdp: answer }, OFFER_TTL_MS);
      const link = await withTimeout(session.link(LINK_MS), LINK_MS + 2000, 'apertura del canale', abort.signal);
      info.phase = 'transferring';
      this.touch(info);
      const source: BlobSource = { size: reader.meta.size, chunks: reader.meta.chunks, chunk: (n) => reader.chunk(n) };
      await serveOverLink(link, async (tid) => (tid === msg.ref ? source : 'notfound'), {
        signal: abort.signal,
        onProgress: (n) => {
          info.loaded = n;
          this.touch(info, true);
        },
      });
      await link.close().catch(() => undefined);
      ok = true;
    } catch {
      // Un trasferimento che non va a buon fine non è un errore per chi serve: il destinatario riproverà.
    } finally {
      this.sessions.delete(msg.sid);
      this.serves--;
      if (!ok && !abort.signal.aborted) void end('failed');
      session.close();
      if (this.infos.get(blobId) === info) this.infos.delete(blobId);
      this.lastEmit.delete(blobId);
      h.emit({ type: 'transfer', contactId, blobId });
    }
  }

  // ───────────── annullamenti ─────────────

  /** La chat o il contatto non esistono più: ferma ogni trasferimento che li riguarda. */
  abortContact(contactId: string): void {
    for (const p of this.pending.values()) if (p.contactId === contactId) p.abort.abort();
    for (const e of this.sessions.values()) {
      if (e.contactId === contactId) {
        e.answer.reject(new AbortedError());
        e.abort.abort();
      }
    }
    for (let i = this.autoQueue.length - 1; i >= 0; i--) if (this.autoQueue[i]!.contactId === contactId) this.autoQueue.splice(i, 1);
  }

  /** Ferma i trasferimenti di un singolo allegato (messaggio cancellato, o «Annulla» dell'utente). */
  abortBlob(blobId: string): void {
    this.pending.get(blobId)?.abort.abort();
    for (const e of this.sessions.values()) {
      if (e.blobId === blobId) {
        e.answer.reject(new AbortedError());
        e.abort.abort();
      }
    }
  }

  shutdown(): void {
    this.closed = true;
    for (const p of this.pending.values()) p.abort.abort();
    for (const e of this.sessions.values()) {
      e.answer.reject(new AbortedError());
      e.abort.abort();
      e.session.close();
    }
    this.sessions.clear();
    this.autoQueue.length = 0;
  }
}
