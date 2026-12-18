import { describe, expect, it } from 'vitest';

import { b64u, utf8 } from '../src/core/bytes';
import { MemoryStorage } from '../src/core/storage';
import { sha256 } from '@noble/hashes/sha2.js';
import { BlobError, BlobReader, BlobWriter, CHUNK_BYTES, chunkCount, deleteBlob, metaTable, purgeContactBlobs, purgeIncomplete, storeBlob } from '../src/domain/blobs';
import { acceptedMime, capabilityOf, checkOffer, cleanFileName, contentMatches, isRiskyFileName, limitFor, mediaLabel, sniffMime } from '../src/domain/media';
import { allowed } from '../src/domain/permissions';
import { candidateTypes, checkLocalSdp, checkRemoteSdp } from '../src/domain/sdp';
import { FRAME_PAYLOAD, TransferError, pullOverLink, serveOverLink, type BlobSink, type BlobSource } from '../src/domain/transfer';
import { MEDIA_LIMITS } from '../src/domain/types';
import { MAX_SDP_CHARS, encodeAppMessage, newId16, parseAppMessage, type AppMessage } from '../src/domain/wire';
import { fakeSdp, linkPair } from './support/rtc';

const rt = (m: AppMessage) => parseAppMessage(encodeAppMessage(m));
const sha = (bytes: Uint8Array) => b64u(sha256(bytes));
const id = () => newId16().text;

function randomData(n: number, seed = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const goodOffer = () => ({ k: 'media' as const, tid: id(), t: 'image' as const, mime: 'image/webp', size: 1234, name: 'x.webp', sha: sha(utf8('x')), w: 800, h: 600 });

describe('messaggio media: forma sul filo', () => {
  it('round-trip di un’offerta valida', () => {
    const m = goodOffer();
    expect(rt(m)).toEqual(m);
  });

  it('rifiuta campi fuori forma o fuori limite', () => {
    const base = goodOffer();
    const bad: unknown[] = [
      { ...base, tid: 'corto' },
      { ...base, sha: 'x'.repeat(43) + '=' },
      { ...base, t: 'script' },
      { ...base, mime: '' },
      { ...base, mime: 'a'.repeat(101) },
      { ...base, size: 0 },
      { ...base, size: -5 },
      { ...base, size: 1.5 },
      { ...base, size: MEDIA_LIMITS.fileBytes + 1 },
      { ...base, name: 'n'.repeat(MEDIA_LIMITS.nameChars * 4 + 1) },
      { ...base, w: 0 },
      { ...base, w: MEDIA_LIMITS.maxDimension + 1 },
      { ...base, h: 'alto' },
      { ...base, ms: -1 },
    ];
    for (const b of bad) expect(parseAppMessage(utf8(JSON.stringify(b)))).toBeNull();
  });
});

describe('messaggio rtc: forma sul filo', () => {
  const sdp = fakeSdp('data', 't1', 'relay');

  it('accetta le combinazioni sensate', () => {
    const ok: AppMessage[] = [
      { k: 'rtc', sid: id(), p: 'xfer', op: 'offer', sdp, ref: id() },
      { k: 'rtc', sid: id(), p: 'xfer', op: 'answer', sdp },
      { k: 'rtc', sid: id(), p: 'call', op: 'offer', sdp },
      { k: 'rtc', sid: id(), p: 'call', op: 'ring' },
      { k: 'rtc', sid: id(), p: 'call', op: 'answer', sdp },
      { k: 'rtc', sid: id(), p: 'call', op: 'end', why: 'hangup' },
      { k: 'rtc', sid: id(), p: 'xfer', op: 'end' },
    ];
    for (const m of ok) expect(rt(m)).toEqual(m);
  });

  it('rifiuta le combinazioni incoerenti', () => {
    const s = id();
    const bad: unknown[] = [
      { k: 'rtc', sid: s, p: 'xfer', op: 'offer', sdp }, // manca ref
      { k: 'rtc', sid: s, p: 'call', op: 'offer', sdp, ref: id() }, // ref solo per xfer
      { k: 'rtc', sid: s, p: 'xfer', op: 'answer', sdp, ref: id() },
      { k: 'rtc', sid: s, p: 'call', op: 'offer' }, // manca sdp
      { k: 'rtc', sid: s, p: 'call', op: 'ring', sdp }, // sdp dove non serve
      { k: 'rtc', sid: s, p: 'xfer', op: 'ring' }, // ring solo per le chiamate
      { k: 'rtc', sid: s, p: 'call', op: 'end', why: 'boh' },
      { k: 'rtc', sid: s, p: 'call', op: 'ring', why: 'hangup' }, // why solo con end
      { k: 'rtc', sid: 'x', p: 'call', op: 'end' },
      { k: 'rtc', sid: s, p: 'altro', op: 'end' },
      { k: 'rtc', sid: s, p: 'call', op: 'cambia', sdp },
      { k: 'rtc', sid: s, p: 'call', op: 'offer', sdp: 'v=0' }, // troppo corto
      { k: 'rtc', sid: s, p: 'call', op: 'offer', sdp: 'v'.repeat(MAX_SDP_CHARS + 1) },
    ];
    for (const b of bad) expect(parseAppMessage(utf8(JSON.stringify(b)))).toBeNull();
  });
});

describe('controlli sugli SDP', () => {
  it('un trasferimento ammette solo un canale dati', () => {
    expect(checkRemoteSdp(fakeSdp('data', 'a', 'relay'), 'xfer')).toBeNull();
    expect(checkRemoteSdp(fakeSdp('audio', 'a', 'relay'), 'xfer')).not.toBeNull();
    expect(checkRemoteSdp(fakeSdp('data', 'a', 'relay'), 'call')).not.toBeNull();
    expect(checkRemoteSdp(fakeSdp('audio', 'a', 'relay'), 'call')).toBeNull();
  });

  it('rifiuta più sezioni media (niente video di nascosto) e SDP malformati', () => {
    const two = fakeSdp('audio', 'a', 'relay') + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendrecv\r\n';
    expect(checkRemoteSdp(two, 'call')).toMatch(/una sola sezione/);
    expect(checkRemoteSdp('hello world, this is not sdp', 'call')).toMatch(/v=0/);
    expect(checkRemoteSdp(fakeSdp('audio', 'a', 'relay') + 'a=x:\u0001\r\n', 'call')).toMatch(/caratteri/);
    expect(checkRemoteSdp(fakeSdp('audio', 'a', 'relay') + 'a=' + 'x'.repeat(1100) + '\r\n', 'call')).toMatch(/lunga/);
    expect(checkRemoteSdp(fakeSdp('audio', 'a', 'relay').replace('a=fingerprint', 'a=finger'), 'call')).toMatch(/DTLS/);
    const flood = fakeSdp('audio', 'a', 'relay', { candidates: Array.from({ length: 41 }, (_, i) => `a=candidate:${i} 1 udp 1 203.0.113.${i} 5000 typ relay`) });
    expect(checkRemoteSdp(flood, 'call')).toMatch(/troppi candidati/);
  });

  it('con policy relay ogni candidato locale deve essere un relay', () => {
    expect(checkLocalSdp(fakeSdp('data', 'a', 'relay'), 'relay')).toBeNull();
    expect(checkLocalSdp(fakeSdp('data', 'a', 'all'), 'relay')).toMatch(/non-relay/);
    expect(checkLocalSdp(fakeSdp('data', 'a', 'all'), 'all')).toBeNull();
    expect(checkLocalSdp(fakeSdp('data', 'a', 'relay', { candidates: [] }), 'relay')).toMatch(/nessun candidato relay/);
    expect(checkLocalSdp(fakeSdp('data', 'a', 'relay', { candidates: ['a=candidate:1 1 udp 1 1.2.3.4 5 typ srflx raddr 0.0.0.0 rport 0'] }), 'relay')).toMatch(/non-relay/);
    expect(candidateTypes(fakeSdp('data', 'a', 'all'))).toEqual(['host', 'relay']);
  });
});

describe('regole sugli allegati', () => {
  it('i tipi MIME ammessi dipendono dal tipo di allegato', () => {
    expect(acceptedMime('image', 'image/jpeg')).toBe('image/jpeg');
    expect(acceptedMime('image', 'IMAGE/PNG')).toBe('image/png');
    expect(acceptedMime('image', 'image/svg+xml')).toBeNull();
    expect(acceptedMime('image', 'image/gif')).toBeNull();
    expect(acceptedMime('image', 'text/html')).toBeNull();
    expect(acceptedMime('voice', 'audio/webm;codecs=opus')).toBe('audio/webm');
    expect(acceptedMime('voice', 'audio/mpeg')).toBeNull();
    expect(acceptedMime('video', 'video/mp4')).toBe('video/mp4');
    expect(acceptedMime('video', 'video/x-matroska')).toBeNull();
    expect(acceptedMime('file', 'application/pdf')).toBe('application/pdf');
    expect(acceptedMime('file', '<script>')).toBe('application/octet-stream');
  });

  it('capacità richiesta e limiti per tipo', () => {
    expect(capabilityOf('image')).toBe('media');
    expect(capabilityOf('voice')).toBe('media');
    expect(capabilityOf('video')).toBe('media');
    expect(capabilityOf('file')).toBe('files');
    expect(limitFor('image')).toBe(MEDIA_LIMITS.imageBytes);
    expect(limitFor('file')).toBe(MEDIA_LIMITS.fileBytes);
    // Livelli: un Amico non riceve file, un Amico Fidato sì, un ospite mai nulla.
    expect(allowed(capabilityOf('file'), 'friend', 'standard', 'standard')).toBe(false);
    expect(allowed(capabilityOf('file'), 'trusted', 'standard', 'standard')).toBe(true);
    expect(allowed(capabilityOf('image'), 'friend', 'standard', 'standard')).toBe(true);
    expect(allowed(capabilityOf('image'), 'trusted', 'guest', 'standard')).toBe(false);
  });

  it('riconosce i formati dai primi byte e li confronta col dichiarato', () => {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0);
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0);
    const webp = utf8('RIFF\0\0\0\0WEBPVP8 ');
    const webm = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x9f);
    const ogg = utf8('OggS\0');
    const mp4 = utf8('\0\0\0\x18ftypmp42');
    expect(sniffMime(jpeg)).toBe('image/jpeg');
    expect(sniffMime(png)).toBe('image/png');
    expect(sniffMime(webp)).toBe('image/webp');
    expect(sniffMime(webm)).toBe('webm');
    expect(sniffMime(ogg)).toBe('audio/ogg');
    expect(sniffMime(mp4)).toBe('mp4');
    expect(sniffMime(utf8('<svg xmlns='))).toBeNull();

    expect(contentMatches('image', 'image/jpeg', jpeg)).toBe(true);
    expect(contentMatches('image', 'image/png', jpeg)).toBe(false); // dichiara PNG, è JPEG
    expect(contentMatches('image', 'image/png', utf8('<svg onload=alert(1)>'))).toBe(false);
    expect(contentMatches('voice', 'audio/webm', webm)).toBe(true);
    expect(contentMatches('voice', 'audio/webm', mp4)).toBe(false);
    expect(contentMatches('video', 'video/mp4', mp4)).toBe(true);
    expect(contentMatches('video', 'video/mp4', jpeg)).toBe(false);
    expect(contentMatches('file', 'application/zip', utf8('qualsiasi cosa'))).toBe(true);
  });

  it('ripulisce i nomi di file', () => {
    expect(cleanFileName('../../etc/passwd', 'File')).toBe('etc passwd');
    expect(cleanFileName('C:\\Windows\\sistema.dll', 'File')).toBe('C Windows sistema.dll');
    expect(cleanFileName('relazione\u202Egpj.exe', 'File')).toBe('relazionegpj.exe'); // il controllo bidi sparisce
    expect(cleanFileName('   ', 'File')).toBe('File');
    expect(cleanFileName('...nascosto', 'File')).toBe('nascosto');
    expect(cleanFileName('a\u0000b\nc.txt', 'File')).toBe('ab c.txt');
    expect(cleanFileName('con.txt', 'File')).toBe('_con.txt');
    const long = cleanFileName('x'.repeat(300) + '.pdf', 'File');
    expect([...long].length).toBeLessThanOrEqual(MEDIA_LIMITS.nameChars);
    expect(long.endsWith('.pdf')).toBe(true);
    expect(isRiskyFileName('setup.EXE')).toBe(true);
    expect(isRiskyFileName('gioco.apk')).toBe(true);
    expect(isRiskyFileName('foto.jpg')).toBe(false);
    expect(isRiskyFileName('senza-estensione')).toBe(false);
  });

  it('checkOffer applica tipo, dimensione e nomi', () => {
    const ok = checkOffer({ ...goodOffer() });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.name).toBe('Foto'); // il nome di una foto è sempre generico
    expect(checkOffer({ ...goodOffer(), mime: 'image/svg+xml' }).ok).toBe(false);
    expect(checkOffer({ ...goodOffer(), size: MEDIA_LIMITS.imageBytes + 1 }).ok).toBe(false);
    const file = checkOffer({ ...goodOffer(), t: 'file', mime: 'application/pdf', name: 'doc\u202E.pdf', w: undefined, h: undefined } as never);
    expect(file.ok && file.name).toBe('doc.pdf');
    const longVoice = checkOffer({ ...goodOffer(), t: 'voice', mime: 'audio/webm', ms: MEDIA_LIMITS.voiceMs + 1 } as never);
    expect(longVoice.ok).toBe(false);
    expect(mediaLabel('file', 'a.pdf')).toBe('File: a.pdf');
  });
});

describe('archivio a blocchi', () => {
  const contact = 'contatto-1';

  it('scrive, rilegge e verifica un allegato su più blocchi', async () => {
    const storage = new MemoryStorage();
    const data = randomData(CHUNK_BYTES * 2 + 12345);
    const meta = await storeBlob(storage, contact, { id: id(), type: 'file', now: 1 }, new Blob([data]));
    expect(meta.chunks).toBe(3);
    expect(meta.sha).toBe(sha(data));
    expect(meta.complete).toBe(true);
    // Il chiamante conferma scrivendo i metadati completi.
    await storage.put(metaTable(contact), meta.id, meta);

    const reader = (await BlobReader.open(storage, contact, meta.id))!;
    const back = new Uint8Array(await (await reader.toBlob('application/octet-stream')).arrayBuffer());
    expect(back.length).toBe(data.length);
    expect(sha(back)).toBe(sha(data));
  });

  it('un allegato incompleto non si legge, e i blocchi non sono in chiaro', async () => {
    const storage = new MemoryStorage();
    const data = randomData(1000);
    const meta = await storeBlob(storage, contact, { id: id(), type: 'image', now: 1 }, new Blob([data]));
    // Senza la conferma ("complete") il lettore lo ignora.
    expect(await BlobReader.open(storage, contact, meta.id)).toBeUndefined();
    await storage.put(metaTable(contact), meta.id, meta);
    const sealed = (await storage.getChunk(`${meta.id}.0`))!;
    expect(sealed.length).toBe(data.length + 12 + 16);
    // Nessun frammento del contenuto in chiaro dentro il blocco.
    expect(Buffer.from(sealed).includes(Buffer.from(data.subarray(100, 140)))).toBe(false);
  });

  it('rileva blocchi manomessi, riordinati o spostati in un altro allegato', async () => {
    const storage = new MemoryStorage();
    const a = await storeBlob(storage, contact, { id: id(), type: 'file', now: 1 }, new Blob([randomData(CHUNK_BYTES * 2)]));
    const b = await storeBlob(storage, contact, { id: id(), type: 'file', now: 1 }, new Blob([randomData(CHUNK_BYTES * 2, 7)]));
    await storage.put(metaTable(contact), a.id, a);
    await storage.put(metaTable(contact), b.id, b);
    const ra = (await BlobReader.open(storage, contact, a.id))!;
    await expect(ra.chunk(0)).resolves.toBeDefined();

    // 1) un bit capovolto
    const c0 = (await storage.getChunk(`${a.id}.0`))!;
    const tampered = new Uint8Array(c0);
    tampered[40] = tampered[40]! ^ 1;
    await storage.putChunk(`${a.id}.0`, tampered);
    await expect(ra.chunk(0)).rejects.toThrow(BlobError);
    await storage.putChunk(`${a.id}.0`, c0);

    // 2) blocchi scambiati di posto
    const c1 = (await storage.getChunk(`${a.id}.1`))!;
    await storage.putChunk(`${a.id}.0`, c1);
    await storage.putChunk(`${a.id}.1`, c0);
    await expect(ra.chunk(0)).rejects.toThrow(BlobError);
    await storage.putChunk(`${a.id}.0`, c0);
    await storage.putChunk(`${a.id}.1`, c1);

    // 3) un blocco dell'altro allegato (stessa chiave? no: chiave diversa)
    await storage.putChunk(`${a.id}.0`, (await storage.getChunk(`${b.id}.0`))!);
    await expect(ra.chunk(0)).rejects.toThrow(BlobError);

    // 4) mancante, e fuori intervallo
    await storage.deleteChunks([`${a.id}.1`]);
    await expect(ra.chunk(1)).rejects.toThrow(/mancante/);
    await expect(ra.chunk(9)).rejects.toThrow(/fuori intervallo/);
  });

  it('il writer verifica hash e dimensione, e pulisce se qualcosa non torna', async () => {
    const storage = new MemoryStorage();
    const data = randomData(CHUNK_BYTES + 500);

    // hash sbagliato
    let w = await BlobWriter.create(storage, contact, { id: 'bad-hash', dir: 'in', type: 'file', size: data.length, sha: sha(utf8('altro')), now: 1 });
    await w.write(data);
    await expect(w.finish()).rejects.toThrow(/hash/);
    expect(storage.chunkCount).toBe(0);
    expect(await storage.get(metaTable(contact), 'bad-hash')).toBeUndefined();

    // più dati di quelli annunciati
    w = await BlobWriter.create(storage, contact, { id: 'too-much', dir: 'in', type: 'file', size: 100, now: 1 });
    await expect(w.write(new Uint8Array(101))).rejects.toThrow(/più dati/);
    await w.abort();

    // meno dati
    w = await BlobWriter.create(storage, contact, { id: 'short', dir: 'in', type: 'file', size: 1000, now: 1 });
    await w.write(new Uint8Array(999));
    await expect(w.finish()).rejects.toThrow(/dimensione/);
    expect(storage.chunkCount).toBe(0);

    // tutto giusto, scritto a pezzettini da 16 KB come arriverebbe dal canale
    const good = await BlobWriter.create(storage, contact, { id: 'good', dir: 'in', type: 'file', size: data.length, sha: sha(data), now: 1 });
    for (let o = 0; o < data.length; o += FRAME_PAYLOAD) await good.write(data.subarray(o, o + FRAME_PAYLOAD));
    const meta = await good.finish();
    expect(meta.complete).toBe(true);
    expect(meta.chunks).toBe(chunkCount(data.length));
  });

  it('cancella un allegato, tutti quelli di un contatto, e gli incompleti all’avvio', async () => {
    const storage = new MemoryStorage();
    const mk = async (cid: string, complete: boolean) => {
      const m = await storeBlob(storage, cid, { id: id(), type: 'file', now: 1 }, new Blob([randomData(CHUNK_BYTES + 10)]));
      await storage.put(metaTable(cid), m.id, { ...m, complete });
      return m;
    };
    const a1 = await mk('a', true);
    await mk('a', true);
    await mk('b', true);
    await mk('b', false); // rimasto a metà
    expect(storage.chunkCount).toBe(8);

    await deleteBlob(storage, 'a', a1.id);
    expect(storage.chunkCount).toBe(6);
    expect(await BlobReader.open(storage, 'a', a1.id)).toBeUndefined();

    expect(await purgeIncomplete(storage, ['a', 'b'])).toBe(1);
    expect(storage.chunkCount).toBe(4);

    await purgeContactBlobs(storage, 'a');
    expect(storage.chunkCount).toBe(2);
    expect(await storage.count(metaTable('a'))).toBe(0);
    expect(await storage.count(metaTable('b'))).toBe(1);
  });
});

describe('trasferimento su canale dati', () => {
  async function setup(data: Uint8Array<ArrayBuffer>, options: { latencyMs?: number; highWater?: number } = {}) {
    const senderStore = new MemoryStorage();
    const receiverStore = new MemoryStorage();
    const meta = await storeBlob(senderStore, 'r', { id: 'tid-1', type: 'file', now: 1 }, new Blob([data]));
    await senderStore.put(metaTable('r'), meta.id, meta);
    const reader = (await BlobReader.open(senderStore, 'r', meta.id))!;
    const source: BlobSource = { size: meta.size, chunks: meta.chunks, chunk: (n) => reader.chunk(n) };
    const writer = await BlobWriter.create(receiverStore, 's', { id: 'local-1', dir: 'in', type: 'file', size: meta.size, sha: meta.sha, now: 1 });
    const sink: BlobSink = { write: (d) => writer.write(d), finish: async () => void (await writer.finish()) };
    const [sendLink, recvLink] = linkPair(options);
    return { source, sink, sendLink, recvLink, meta, receiverStore, senderStore, writer };
  }

  it('trasferisce un file di più blocchi e lo verifica', async () => {
    const data = randomData(CHUNK_BYTES * 3 + 777, 5);
    const t = await setup(data, { highWater: 4 });
    const progress: number[] = [];
    const serve = serveOverLink(t.sendLink, async (tid) => (tid === 'tid-1' ? t.source : 'notfound'));
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: data.length }, t.sink, { onProgress: (n) => progress.push(n) });
    await Promise.all([serve, pull]);
    expect(progress.at(-1)).toBe(data.length);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    // Ogni fotogramma ≤ 16 KiB.
    expect(t.sendLink.sentBytes).toBeLessThan(data.length + 4 * (data.length / FRAME_PAYLOAD + 10));
    const meta = (await t.receiverStore.get<{ complete: boolean }>(metaTable('s'), 'local-1'))!;
    expect(meta.complete).toBe(false); // lo conferma il motore, non il trasferimento
    expect(t.writer.bytesWritten).toBe(data.length);
  });

  it('un contenuto sconosciuto o negato torna al destinatario come errore', async () => {
    const t = await setup(randomData(1000));
    const serve = serveOverLink(t.sendLink, async () => 'denied');
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: 1000 }, t.sink);
    const [s, p] = await Promise.allSettled([serve, pull]);
    expect(s.status).toBe('rejected');
    expect(p.status).toBe('rejected');
    expect((p as PromiseRejectedResult).reason).toBeInstanceOf(TransferError);
    expect(String((p as PromiseRejectedResult).reason.message)).toMatch(/denied/);
  });

  it('un bit capovolto lungo la strada fa fallire la verifica e non lascia nulla', async () => {
    const data = randomData(CHUNK_BYTES + 5000, 9);
    const t = await setup(data);
    t.sendLink.corruptAt = 3;
    const serve = serveOverLink(t.sendLink, async () => t.source);
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: data.length }, t.sink);
    const [s, p] = await Promise.allSettled([serve, pull]);
    expect(p.status).toBe('rejected');
    expect(String((p as PromiseRejectedResult).reason)).toMatch(/hash/);
    expect(s.status).toBe('rejected'); // il destinatario ha risposto ERR
    expect(t.receiverStore.chunkCount).toBe(0);
  });

  it('un mittente che invia più del dichiarato viene fermato', async () => {
    const data = randomData(2000);
    const t = await setup(data);
    // L'offerta dice 1000 byte, il mittente ne manda 2000.
    const serve = serveOverLink(t.sendLink, async () => t.source).catch(() => undefined);
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: 1000 }, t.sink);
    await expect(pull).rejects.toThrow(/più dati/);
    // Chi riceve avvisa subito il mittente (ERR): non lo lascia ad aspettare fino alla scadenza.
    await serve;
  });

  it('il collegamento che cade a metà dà errore a entrambi i lati', async () => {
    const data = randomData(CHUNK_BYTES * 2, 3);
    const t = await setup(data);
    t.sendLink.dieAfter = 5;
    const serve = serveOverLink(t.sendLink, async () => t.source);
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: data.length }, t.sink, { idleMs: 500 });
    const [s, p] = await Promise.allSettled([serve, pull]);
    expect(s.status).toBe('rejected');
    expect(p.status).toBe('rejected');
  });

  it('si può annullare con un segnale', async () => {
    const data = randomData(CHUNK_BYTES * 4, 3);
    const t = await setup(data, { latencyMs: 5 });
    const ctl = new AbortController();
    const serve = serveOverLink(t.sendLink, async () => t.source, { signal: ctl.signal }).catch((e: unknown) => e);
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: data.length }, t.sink, {
      signal: ctl.signal,
      onProgress: (n) => {
        if (n > 20_000) ctl.abort();
      },
    });
    await expect(pull).rejects.toThrow(/annullato/);
    expect(await serve).toBeInstanceOf(Error);
  });

  it('chi serve non accumula senza limite ciò che l\'altro manda fuori protocollo', async () => {
    const data = randomData(CHUNK_BYTES * 2, 7);
    const t = await setup(data);
    const serve = serveOverLink(t.sendLink, async () => t.source, { idleMs: 3000 }).catch((e: unknown) => e);
    // Un «destinatario» scorretto: dopo la richiesta inonda il canale di fotogrammi qualunque (oltre 64 KiB).
    await t.recvLink.send(new Uint8Array([1, ...new TextEncoder().encode('tid-1')]));
    for (let i = 0; i < 20; i++) await t.recvLink.send(new Uint8Array(16 * 1024).fill(9));
    const result = await serve;
    expect(result).toBeInstanceOf(TransferError);
    expect(String((result as Error).message)).toMatch(/più dati del previsto/);
  });

  it('chi riceve non accumula senza limite: un mittente che inonda oltre la dimensione annunciata viene fermato', async () => {
    const t = await setup(randomData(500));
    // Il «mittente» ignora le regole: manda subito molti fotogrammi DATA, ben oltre i 500 byte annunciati.
    const flood = (async () => {
      for (let i = 0; i < 60; i++) await t.sendLink.send(new Uint8Array([2, ...new Uint8Array(16 * 1024 - 1).fill(1)]));
    })().catch(() => undefined);
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: 500 }, t.sink, { idleMs: 3000 });
    await expect(pull).rejects.toThrow(/più dati/);
    await flood;
  });

  it('il mittente che tace oltre il tempo concesso fa scadere il destinatario', async () => {
    const t = await setup(randomData(100));
    const pull = pullOverLink(t.recvLink, { tid: 'tid-1', size: 100 }, t.sink, { idleMs: 50 });
    await expect(pull).rejects.toMatchObject({ code: 'timeout' });
  });
});
