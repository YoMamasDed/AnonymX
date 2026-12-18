import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { b64u, utf8 } from '../src/core/bytes';
import { MemoryStorage } from '../src/core/storage';
import { sha256 } from '@noble/hashes/sha2.js';
import { BlobWriter, CHUNK_BYTES, metaTable } from '../src/domain/blobs';
import { UserError } from '../src/domain/engine';
import { MEDIA_LIMITS, type StoredMessage } from '../src/domain/types';
import { newId16, type AppMessage } from '../src/domain/wire';
import { Clock, advanceUntil, befriend, forgeSend, makePeer, quiet, restartPeer, type Peer, type PeerOptions } from './support/peers';
import { FakeNet } from './support/rtc';
import { startRealServer, waitUntil, type RunningServer } from './support/server';

const TURN = {
  ANONYMX_TURN_SECRET: 't'.repeat(48),
  ANONYMX_TURN_URIS: 'turn:127.0.0.1:3478?transport=udp,turns:127.0.0.1:5349?transport=tcp',
  ANONYMX_TURN_TTL_SEC: '3600',
};

let server: RunningServer;
let net: FakeNet;
const peers: Peer[] = [];

beforeEach(async () => {
  server = await startRealServer(TURN);
  net = new FakeNet();
});

afterEach(async () => {
  for (const p of peers.splice(0)) p.m.stop();
  await server.stop();
});

const mk = async (name: string, options: PeerOptions = {}): Promise<Peer> => {
  const p = await makePeer(server, name, { rtc: net.factory(), ...options });
  peers.push(p);
  return p;
};

/**
 * Una promessa lasciata in sospeso da un test fallito diventerebbe un «unhandled rejection», e il
 * modulo asm di Curve25519 trasforma ogni rifiuto non gestito in un abort del processo: si perde il
 * vero messaggio d'errore del test. Qui si segna la promessa come "vista" senza cambiarne l'esito.
 */
const guard = <T>(p: Promise<T>): Promise<T> => {
  p.catch(() => undefined);
  return p;
};

const sha = (b: Uint8Array) => b64u(sha256(b));
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

function pseudo(n: number, seed = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

/** Contenuti con la "firma" giusta del formato, ma corpo arbitrario. */
const png = (n: number, seed = 1) => {
  const b = pseudo(n, seed);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return b;
};
const jpeg = (n: number, seed = 1) => {
  const b = pseudo(n, seed);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  return b;
};
const webm = (n: number, seed = 1) => {
  const b = pseudo(n, seed);
  b.set([0x1a, 0x45, 0xdf, 0xa3]);
  return b;
};

/** Due utenti che si concedono a vicenda `level` (e lo sanno). */
async function pair(level: 'unknown' | 'friend' | 'trusted', a: PeerOptions = {}, b: PeerOptions = {}): Promise<{ alice: Peer; bob: Peer }> {
  const alice = await mk('Alice', a);
  const bob = await mk('Bob', b);
  await befriend(alice, bob);
  if (level !== 'unknown') {
    if (level === 'trusted') {
      await alice.m.setVerified(bob.m.fingerprint, true);
      await bob.m.setVerified(alice.m.fingerprint, true);
    }
    await alice.m.setLevel(bob.m.fingerprint, level);
    await bob.m.setLevel(alice.m.fingerprint, level);
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.levelTheyGive === level && bob.m.getContact(alice.m.fingerprint)!.levelTheyGive === level, 'livelli noti a entrambi');
  }
  return { alice, bob };
}

const messages = (p: Peer, withFp: string) => p.m.getMessages(withFp, { limit: 100 });
const mediaIn = async (p: Peer, withFp: string): Promise<StoredMessage[]> => (await messages(p, withFp)).filter((m) => m.kind === 'media' && m.dir === 'in');
const mediaOut = async (p: Peer, withFp: string): Promise<StoredMessage[]> => (await messages(p, withFp)).filter((m) => m.kind === 'media' && m.dir === 'out');

async function waitMedia(p: Peer, withFp: string, state: 'ready' | 'failed' | 'offered', what = 'allegato', index = 0): Promise<StoredMessage> {
  let found: StoredMessage | undefined;
  await waitUntil(async () => {
    found = (await mediaIn(p, withFp))[index];
    return found?.media?.state === state;
  }, `${what} in stato ${state}`, 8000);
  return found!;
}

function forgeOffer(over: Partial<Extract<AppMessage, { k: 'media' }>> = {}): Extract<AppMessage, { k: 'media' }> {
  return { k: 'media', tid: newId16().text, t: 'image', mime: 'image/png', size: 100, name: 'x.png', sha: sha(utf8('x')), ...over };
}

describe('allegati: foto e note vocali tra Amici', () => {
  it('una foto arriva direttamente in P2P, si scarica da sola, ed è identica (senza passare dal relay di default)', async () => {
    const { alice, bob } = await pair('friend');
    const data = png(700 * 1024, 3); // 3 blocchi
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([data]), mime: 'image/png', w: 640, h: 480 });

    const got = await waitMedia(bob, alice.m.fingerprint, 'ready');
    expect(got.media).toMatchObject({ type: 'image', mime: 'image/png', size: data.length, name: 'Foto', w: 640, h: 480, state: 'ready' });
    const fetched = (await bob.m.getMediaBlob(alice.m.fingerprint, got.seq))!;
    expect(same(new Uint8Array(await fetched.blob.arrayBuffer()), data)).toBe(true);

    // Chi ha inviato ha il suo originale, e il messaggio risulta consegnato.
    const out = (await mediaOut(alice, bob.m.fingerprint))[0]!;
    expect(out.media?.state).toBe('ready');
    await waitUntil(async () => (await mediaOut(alice, bob.m.fingerprint))[0]!.status === 'delivered', 'offerta consegnata');
    expect(same(new Uint8Array(await (await alice.m.getMediaBlob(bob.m.fingerprint, out.seq))!.blob.arrayBuffer()), data)).toBe(true);

    // Di default il collegamento è diretto tra i due dispositivi (nessun relay TURN).
    expect(net.created).toHaveLength(2);
    const roles = net.created.map((c) => c.role).sort();
    expect(roles).toEqual(['answerer', 'offerer']);
    for (const c of net.created) {
      expect(c.kind).toBe('data');
      expect(c.config.policy).toBe('all');
      expect(c.config.servers).toEqual([]);
    }
    // E non resta nulla di temporaneo: nessun trasferimento attivo, nessun blocco orfano.
    expect(bob.m.mediaTransfer(got.media!.blobId)).toBeUndefined();
  });

  it('una nota vocale (webm) e un video si trattano come media di livello Amico', async () => {
    const { alice, bob } = await pair('friend');
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'voice', blob: new Blob([webm(30_000, 5)]), mime: 'audio/webm;codecs=opus', durationMs: 4200 });
    const v = await waitMedia(bob, alice.m.fingerprint, 'ready');
    expect(v.media).toMatchObject({ type: 'voice', mime: 'audio/webm', name: 'Nota vocale', durationMs: 4200 });

    // Il video supera la soglia di scaricamento automatico solo se grande; qui è piccolo ma NON è foto/voce: serve un tocco.
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'video', blob: new Blob([webm(50_000, 6)]), mime: 'video/webm' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered', 'video offerto', 1);
    await quiet(250);
    expect((await mediaIn(bob, alice.m.fingerprint))[1]!.media!.state).toBe('offered');
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);
    await waitMedia(bob, alice.m.fingerprint, 'ready', 'video scaricato', 1);
  });

  it('con lo scaricamento automatico spento resta "offerto" finché non lo si chiede', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([jpeg(5000)]), mime: 'image/jpeg' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    await quiet(300);
    expect(net.created).toHaveLength(0);
    // Durante lo scaricamento l'interfaccia può leggere lo stato (rallento il canale per poterlo vedere).
    net.latencyMs = 30;
    const p = guard(bob.m.fetchMedia(alice.m.fingerprint, offered.seq));
    await waitUntil(() => bob.m.mediaTransfer(offered.media!.blobId) !== undefined, 'trasferimento avviato');
    expect(bob.m.mediaTransfer(offered.media!.blobId)).toMatchObject({ dir: 'in', total: 5000 });
    await p;
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('ready');
    expect(bob.m.mediaTransfer(offered.media!.blobId)).toBeUndefined();
    // Un secondo tocco su un allegato già pronto non fa nulla.
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);
    expect(net.created).toHaveLength(2);
  });
});

describe('allegati: i livelli si applicano in ricezione', () => {
  it('tra Sconosciuti non si invia nulla; un client modificato che ci prova viene scartato da chi riceve', async () => {
    const { alice, bob } = await pair('unknown');
    await expect(alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(100)]), mime: 'image/png' })).rejects.toThrow(UserError);
    await expect(alice.m.sendMedia(bob.m.fingerprint, { type: 'voice', blob: new Blob([webm(100)]), mime: 'audio/webm' })).rejects.toThrow(/Amico/);

    await forgeSend(alice, bob.m.fingerprint, forgeOffer());
    await quiet(500);
    expect(await mediaIn(bob, alice.m.fingerprint)).toHaveLength(0);
    expect(net.created).toHaveLength(0);
    // Un'offerta scartata non lascia nemmeno una riga.
    expect((await messages(bob, alice.m.fingerprint)).filter((m) => m.kind === 'media')).toHaveLength(0);
  });

  it('un Amico può inviare foto ma non file; l\'Amico Fidato anche i file', async () => {
    const { alice, bob } = await pair('friend');
    await expect(alice.m.sendMedia(bob.m.fingerprint, { type: 'file', blob: new Blob([utf8('contenuto')]), mime: 'application/pdf', name: 'a.pdf' })).rejects.toThrow(/Amico Fidato/);
    // Forzato: Bob lo scarta.
    await forgeSend(alice, bob.m.fingerprint, forgeOffer({ t: 'file', mime: 'application/pdf', name: 'a.pdf' }));
    await quiet(400);
    expect(await mediaIn(bob, alice.m.fingerprint)).toHaveLength(0);

    // Bob passa ad «Amico Fidato» (dopo aver verificato): ora i file passano.
    await bob.m.setVerified(alice.m.fingerprint, true);
    await bob.m.setLevel(alice.m.fingerprint, 'trusted');
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.levelTheyGive === 'trusted', 'Alice sa del nuovo livello');
    const doc = pseudo(40_000, 9);
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'file', blob: new Blob([doc]), mime: 'application/pdf', name: '../../relazione‮gpj.exe' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    // Il nome è ripulito (niente percorsi né bidi) e il file NON si scarica da solo.
    expect(offered.media!.name).toBe('relazionegpj.exe');
    await quiet(250);
    expect(net.created).toHaveLength(0);
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);
    const done = await waitMedia(bob, alice.m.fingerprint, 'ready');
    const got = (await bob.m.getMediaBlob(alice.m.fingerprint, done.seq))!;
    expect(got.blob.type).toBe('application/octet-stream'); // mai un tipo "apribile"
    expect(same(new Uint8Array(await got.blob.arrayBuffer()), doc)).toBe(true);
  });

  it('le offerte fuori regola vengono scartate: tipo, dimensione, forma', async () => {
    const { alice, bob } = await pair('trusted');
    const bad: AppMessage[] = [
      forgeOffer({ mime: 'image/svg+xml' }),
      forgeOffer({ mime: 'text/html' }),
      forgeOffer({ size: MEDIA_LIMITS.imageBytes + 1 }),
      forgeOffer({ t: 'voice', mime: 'audio/mpeg' }),
      forgeOffer({ t: 'voice', mime: 'audio/webm', ms: MEDIA_LIMITS.voiceMs + 5000 }),
      forgeOffer({ t: 'video', mime: 'video/x-flv' }),
    ];
    for (const m of bad) await forgeSend(alice, bob.m.fingerprint, m);
    await quiet(700);
    expect(await mediaIn(bob, alice.m.fingerprint)).toHaveLength(0);
  });

  it('un ospite non invia né riceve allegati, qualunque livello gli si dia', async () => {
    const bob = await mk('Bob');
    const guest = await mk('Ospite', { kind: 'guest' });
    await befriend(guest, bob);
    await bob.m.setLevel(guest.m.fingerprint, 'unknown');
    await expect(bob.m.sendMedia(guest.m.fingerprint, { type: 'image', blob: new Blob([png(100)]), mime: 'image/png' })).rejects.toThrow(UserError);
    await expect(guest.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(100)]), mime: 'image/png' })).rejects.toThrow(UserError);
    await forgeSend(guest, bob.m.fingerprint, forgeOffer());
    await quiet(500);
    expect(await mediaIn(bob, guest.m.fingerprint)).toHaveLength(0);
  });

  it('validazioni in invio: dimensione, tipo, contenuto coerente col formato, durata, file vuoto', async () => {
    const { alice, bob } = await pair('trusted');
    const to = bob.m.fingerprint;
    await expect(alice.m.sendMedia(to, { type: 'image', blob: new Blob([]), mime: 'image/png' })).rejects.toThrow(/vuoto/);
    await expect(alice.m.sendMedia(to, { type: 'image', blob: new Blob([png(100)]), mime: 'image/gif' })).rejects.toThrow(/Formato/);
    await expect(alice.m.sendMedia(to, { type: 'image', blob: new Blob([jpeg(100)]), mime: 'image/png' })).rejects.toThrow(/non corrisponde/);
    await expect(alice.m.sendMedia(to, { type: 'image', blob: new Blob([utf8('<svg onload=alert(1)></svg>')]), mime: 'image/png' })).rejects.toThrow(/non corrisponde/);
    await expect(alice.m.sendMedia(to, { type: 'voice', blob: new Blob([webm(100)]), mime: 'audio/webm', durationMs: MEDIA_LIMITS.voiceMs + 1 })).rejects.toThrow(/troppo lunga/);
    const huge = { size: MEDIA_LIMITS.imageBytes + 1, slice: () => new Blob([png(100)]) } as unknown as Blob;
    await expect(alice.m.sendMedia(to, { type: 'image', blob: huge, mime: 'image/png' })).rejects.toThrow(/troppo grande/);
    expect(await mediaOut(alice, to)).toHaveLength(0);
  });
});

describe('allegati: guasti e attacchi durante il trasferimento', () => {
  it('se il mittente non è raggiungibile lo scaricamento resta in attesa (nessun segnale immediato), si annulla e si riprova', async () => {
    // Il server non dice se il mittente è online: lo scaricamento non fallisce «subito»,
    // resta in attesa della risposta finché non scade il timeout o l'utente annulla.
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(8000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    await waitUntil(async () => (await mediaOut(alice, bob.m.fingerprint))[0]!.status === 'delivered', 'consegnata');
    alice.m.stop();

    const pending = guard(bob.m.fetchMedia(alice.m.fingerprint, offered.seq));
    await waitUntil(() => bob.m.mediaTransfer(offered.media!.blobId)?.phase === 'connecting', 'scaricamento in attesa');
    await quiet(300);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('offered');
    bob.m.cancelMedia(offered.media!.blobId);
    await expect(pending).rejects.toThrow();
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('failed');

    // Alice riapre l'app (stessi dati): il tocco su "Riprova" funziona.
    const alice2 = await restartPeer(server, alice, { rtc: net.factory() });
    peers.push(alice2);
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint) !== undefined && alice2.m.status === 'online', 'Alice di nuovo online');
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('ready');
    expect(bob.m.mediaError(offered.media!.blobId)).toBeUndefined();
  });

  it('un bit capovolto lungo la strada: scartato, nessun residuo, stato "fallito"', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(60_000, 4)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    // Guasto sul canale del mittente: un fotogramma arriva alterato.
    const origCreate = net.links.push.bind(net.links);
    net.links.push = (...links) => {
      for (const l of links) l.corruptAt = 3;
      return origCreate(...links);
    };
    await expect(bob.m.fetchMedia(alice.m.fingerprint, offered.seq)).rejects.toThrow(/danneggiato/);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('failed');
    expect((bob.storage as MemoryStorage).chunkCount).toBe(0);
    expect(await bob.storage.list(metaTable(alice.m.fingerprint))).toHaveLength(0);
  });

  it('un\'offerta con hash sbagliato, tipo che non corrisponde o allegato inesistente non entra mai', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    const real = jpeg(20_000, 2);
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([real]), mime: 'image/jpeg' });
    const good = await waitMedia(bob, alice.m.fingerprint, 'offered');
    const tid = good.media!.tid!;

    // 1) stesso tid, hash annunciato diverso: il contenuto arriva ma la verifica fallisce
    await forgeSend(alice, bob.m.fingerprint, forgeOffer({ tid, t: 'image', mime: 'image/jpeg', size: real.length, sha: sha(utf8('altro')) }));
    // 2) stesso tid, tipo dichiarato PNG ma i byte sono JPEG
    await forgeSend(alice, bob.m.fingerprint, forgeOffer({ tid, t: 'image', mime: 'image/png', size: real.length, sha: sha(real) }));
    // 3) tid che Alice non ha mai avuto
    await forgeSend(alice, bob.m.fingerprint, forgeOffer({ size: 500 }));
    await waitUntil(async () => (await mediaIn(bob, alice.m.fingerprint)).length === 4, 'quattro offerte');
    const all = await mediaIn(bob, alice.m.fingerprint);

    await expect(bob.m.fetchMedia(alice.m.fingerprint, all[1]!.seq)).rejects.toThrow(/danneggiato|non corrisponde/);
    await expect(bob.m.fetchMedia(alice.m.fingerprint, all[2]!.seq)).rejects.toThrow(/danneggiato|non corrisponde/);
    await expect(bob.m.fetchMedia(alice.m.fingerprint, all[3]!.seq)).rejects.toThrow(/non ha più/);
    expect((bob.storage as MemoryStorage).chunkCount).toBe(0);
    // L'allegato vero, invece, si scarica regolarmente.
    await bob.m.fetchMedia(alice.m.fingerprint, all[0]!.seq);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('ready');
  });

  it('un contatto non può farsi servire gli allegati inviati a un altro', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    const carol = await mk('Carol');
    await befriend(alice, bob);
    await befriend(alice, carol);
    for (const p of [bob, carol]) {
      await alice.m.setLevel(p.m.fingerprint, 'friend');
      await p.m.setLevel(alice.m.fingerprint, 'friend');
    }
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.levelTheyGive === 'friend' && alice.m.getContact(carol.m.fingerprint)!.levelTheyGive === 'friend', 'livelli');
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(2000)]), mime: 'image/png' });
    const forBob = await waitMedia(bob, alice.m.fingerprint, 'ready');
    const created = net.created.length;

    // Carol conosce il tid (se lo fosse fatto dire da Bob) e prova a richiederlo come se fosse suo.
    const offerSdp = (await net.factory().data({ policy: 'relay', servers: [] }, 'offerer').createOffer());
    await forgeSend(carol, alice.m.fingerprint, { k: 'rtc', sid: newId16().text, p: 'xfer', op: 'offer', sdp: offerSdp, ref: forBob.media!.tid! });
    await quiet(500);
    // Alice non apre alcuna sessione di servizio per Carol (l'allegato non è in "tabella Carol").
    expect(net.created.slice(created).filter((c) => c.role === 'answerer')).toHaveLength(0);
  });

  it('una sessione non si pilota da un altro contatto, e un SDP non da canale dati viene ignorato', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(3000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    const tid = offered.media!.tid!;
    // Bob manda ad Alice un'offerta con un SDP AUDIO per un trasferimento: va scartata.
    net.nextMedia = 'm=audio 9 UDP/TLS/RTP/SAVPF 111';
    const audioSdp = await net.factory().data({ policy: 'relay', servers: [] }, 'offerer').createOffer();
    const before = net.created.length;
    await forgeSend(bob, alice.m.fingerprint, { k: 'rtc', sid: newId16().text, p: 'xfer', op: 'offer', sdp: audioSdp, ref: tid });
    await quiet(500);
    expect(net.created.slice(before).filter((c) => c.role === 'answerer')).toHaveLength(0);
  });

  it('con «Nascondi IP con relay» attivo, un browser che lascia passare candidati diretti blocca l\'invio', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await bob.m.setSettings({ useTurnRelay: true });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(3000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    net.leakHostCandidates = true;
    await expect(bob.m.fetchMedia(alice.m.fingerprint, offered.seq)).rejects.toThrow(/indirizzo IP/);
    // Nessuna offerta è mai partita verso Alice.
    expect(net.created.filter((c) => c.role === 'answerer')).toHaveLength(0);
  });

  it('con «Nascondi IP con relay» attivo e senza server TURN, lo dice chiaramente invece di collegarsi in diretto', async () => {
    await server.stop();
    server = await startRealServer(); // senza TURN
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await bob.m.setSettings({ useTurnRelay: true });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(3000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    await expect(bob.m.fetchMedia(alice.m.fingerprint, offered.seq)).rejects.toThrow(/TURN/);
    expect(net.created).toHaveLength(0);
  });

  it('di default anche senza TURN e con un semplice Amico scambia la foto in modo diretto', async () => {
    await server.stop();
    server = await startRealServer(); // senza TURN
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    expect(alice.m.getSettings().useTurnRelay).toBe(false);
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(3000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('ready');
    expect(net.created.length).toBeGreaterThan(0);
    expect(net.created.every((c) => c.config.policy === 'all' && c.config.servers.length === 0)).toBe(true);
  });

  it('tra Amici Fidati si collega in modo diretto (policy "all"), anche con relay attivo e senza server TURN', async () => {
    await server.stop();
    server = await startRealServer();
    const { alice, bob } = await pair('trusted');
    await alice.m.setSettings({ useTurnRelay: true });
    await bob.m.setSettings({ useTurnRelay: true });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([jpeg(3000)]), mime: 'image/jpeg' });
    await waitMedia(bob, alice.m.fingerprint, 'ready');
    expect(net.created.every((c) => c.config.policy === 'all' && c.config.servers.length === 0)).toBe(true);
  });

  it('con relay attivo e livelli diversi: ciascuno applica la policy in base a quanto si fida DELL\'ALTRO', async () => {
    const { alice, bob } = await pair('friend');
    await alice.m.setSettings({ useTurnRelay: true });
    await bob.m.setSettings({ useTurnRelay: true });
    // Alice si fida di Bob (fidato), Bob di Alice no (amico).
    await alice.m.setVerified(bob.m.fingerprint, true);
    await alice.m.setLevel(bob.m.fingerprint, 'trusted');
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)!.levelTheyGive === 'trusted', 'Bob sa che Alice lo considera fidato');
    // Bob invia a Alice: Alice è la destinataria e scarica; usa 'all' perché considera Bob fidato; Bob serve e usa 'relay'.
    await bob.m.sendMedia(alice.m.fingerprint, { type: 'image', blob: new Blob([png(4000)]), mime: 'image/png' });
    await waitMedia(alice, bob.m.fingerprint, 'ready');
    const aliceSession = net.created.find((c) => c.role === 'offerer')!;
    const bobSession = net.created.find((c) => c.role === 'answerer')!;
    expect(aliceSession.config.policy).toBe('all');
    expect(bobSession.config.policy).toBe('relay');
    expect(bobSession.config.servers).toHaveLength(1);
    expect(bobSession.config.servers[0]!.username).toMatch(/^\d+:/);
  });
});

describe('allegati: cancellazione e pulizia', () => {
  it('cancellare un messaggio toglie anche il contenuto; la chat cancellata per entrambi toglie tutto', async () => {
    const { alice, bob } = await pair('friend');
    const store = alice.storage as MemoryStorage;
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(CHUNK_BYTES + 100)]), mime: 'image/png' });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(CHUNK_BYTES + 200, 2)]), mime: 'image/png' });
    await waitMedia(bob, alice.m.fingerprint, 'ready', 'prima', 0);
    await waitMedia(bob, alice.m.fingerprint, 'ready', 'seconda', 1);
    expect(store.chunkCount).toBe(4);
    expect((bob.storage as MemoryStorage).chunkCount).toBe(4);

    const first = (await mediaOut(alice, bob.m.fingerprint))[0]!;
    await alice.m.deleteMessage(bob.m.fingerprint, first.seq);
    expect(store.chunkCount).toBe(2);
    expect(await alice.m.getMediaBlob(bob.m.fingerprint, first.seq)).toBeUndefined();

    // Cancellazione reciproca della chat: spariscono tutti gli allegati di entrambi.
    await alice.m.requestWipe(bob.m.fingerprint);
    await waitUntil(() => bob.m.getContact(alice.m.fingerprint)?.pendingWipe?.initiator === 'them', 'Bob vede la richiesta');
    await bob.m.respondWipe(alice.m.fingerprint, true);
    await waitUntil(() => store.chunkCount === 0 && (bob.storage as MemoryStorage).chunkCount === 0, 'allegati cancellati su entrambi i lati');
    expect(await alice.storage.list(metaTable(bob.m.fingerprint))).toHaveLength(0);
    expect(await bob.storage.list(metaTable(alice.m.fingerprint))).toHaveLength(0);
  });

  it('eliminare il contatto toglie gli allegati; bloccarlo ferma i trasferimenti', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(5000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    // Rallenta il canale per avere il tempo di bloccare a metà.
    net.latencyMs = 40;
    const fetching = bob.m.fetchMedia(alice.m.fingerprint, offered.seq).catch((e: unknown) => e);
    await waitUntil(() => bob.m.mediaTransfer(offered.media!.blobId) !== undefined, 'trasferimento avviato');
    await bob.m.blockContact(alice.m.fingerprint);
    const res = await fetching;
    expect(res).toBeInstanceOf(UserError);
    await waitUntil(() => (bob.storage as MemoryStorage).chunkCount === 0, 'nessun blocco orfano');

    await alice.m.deleteContact(bob.m.fingerprint);
    expect((alice.storage as MemoryStorage).chunkCount).toBe(0);
    expect(await alice.storage.list(metaTable(bob.m.fingerprint))).toHaveLength(0);
  });

  it('alla riapertura si tolgono gli allegati rimasti a metà', async () => {
    const { alice, bob } = await pair('friend');
    const store = bob.storage as MemoryStorage;
    // Simula un'app chiusa durante un trasferimento: metadati "incompleti" e due blocchi scritti.
    const w = await BlobWriter.create(store, alice.m.fingerprint, { id: 'orfano', dir: 'in', type: 'image', size: CHUNK_BYTES * 3, now: 1 });
    await w.write(pseudo(CHUNK_BYTES * 2 + 10));
    expect(store.chunkCount).toBe(2);
    const bob2 = await restartPeer(server, bob, { rtc: net.factory() });
    peers.push(bob2);
    expect(store.chunkCount).toBe(0);
    expect(await store.list(metaTable(alice.m.fingerprint))).toHaveLength(0);
  });

  it('«Annulla» ferma uno scaricamento in corso senza residui, e poi si può riprovare', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(5000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    const blobId = offered.media!.blobId;
    net.latencyMs = 60;
    const fetching = guard(bob.m.fetchMedia(alice.m.fingerprint, offered.seq).catch((e: unknown) => e));
    await waitUntil(() => bob.m.mediaTransfer(blobId) !== undefined, 'avviato');
    bob.m.cancelMedia(blobId);
    const res = await fetching;
    expect(res).toBeInstanceOf(UserError);
    expect((res as Error).message).toMatch(/annullato/);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('failed');
    await waitUntil(() => (bob.storage as MemoryStorage).chunkCount === 0 && bob.m.mediaTransfer(blobId) === undefined, 'nessun residuo');
    // Il mittente non resta con una sessione di servizio appesa: si può riprovare subito.
    net.latencyMs = 0;
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('ready');
    expect(bob.m.mediaError(blobId)).toBeUndefined();
  });

  it('abbassare il livello dell\'altro ferma gli scaricamenti in corso da lui', async () => {
    const { alice, bob } = await pair('friend', {}, { autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([png(5000)]), mime: 'image/png' });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    net.latencyMs = 60;
    const fetching = bob.m.fetchMedia(alice.m.fingerprint, offered.seq).catch((e: unknown) => e);
    await waitUntil(() => bob.m.mediaTransfer(offered.media!.blobId) !== undefined, 'avviato');
    await bob.m.setLevel(alice.m.fingerprint, 'unknown');
    expect(await fetching).toBeInstanceOf(UserError);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('failed');
  });
});

describe('foto «una sola volta»', () => {
  it('non si scarica da sola; si apre una volta, sparisce da entrambi i dispositivi e non si riapre', async () => {
    const { alice, bob } = await pair('friend'); // Bob ha lo scaricamento automatico attivo
    const data = jpeg(9000, 7);
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([data]), mime: 'image/jpeg', once: true });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered', 'foto una sola volta');
    expect(offered.media).toMatchObject({ once: true, state: 'offered' });
    expect((await mediaOut(alice, bob.m.fingerprint))[0]!.media).toMatchObject({ once: true, state: 'ready' });

    // Nemmeno con lo scaricamento automatico attivo parte qualcosa: serve un tocco esplicito.
    await quiet(400);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('offered');
    expect(net.created).toHaveLength(0);

    // Scaricamento su richiesta: arriva, ma resta in locale finché non la si apre.
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media!.state).toBe('ready');
    expect(await bob.m.getMediaBlob(alice.m.fingerprint, offered.seq)).toBeDefined();
    expect((alice.storage as MemoryStorage).chunkCount).toBeGreaterThan(0);

    // Apertura e chiusura: Bob consuma la foto, Alice riceve la ricevuta e cancella la sua copia.
    await bob.m.consumeOnceMedia(alice.m.fingerprint, offered.seq);
    expect((await mediaIn(bob, alice.m.fingerprint))[0]!.media).toMatchObject({ once: true, viewed: true });
    expect(await bob.m.getMediaBlob(alice.m.fingerprint, offered.seq)).toBeUndefined();
    await waitUntil(async () => (await mediaOut(alice, bob.m.fingerprint))[0]!.media?.viewed === true, 'ricevuta di visualizzazione');
    const out = (await mediaOut(alice, bob.m.fingerprint))[0]!;
    expect(await alice.m.getMediaBlob(bob.m.fingerprint, out.seq)).toBeUndefined();
    await waitUntil(
      async () => (alice.storage as MemoryStorage).chunkCount === 0 && (bob.storage as MemoryStorage).chunkCount === 0,
      'contenuti eliminati da entrambi',
    );

    // Consumare di nuovo non fa nulla; la foto non si può riaprire.
    await bob.m.consumeOnceMedia(alice.m.fingerprint, offered.seq);
    expect(await bob.m.getMediaBlob(alice.m.fingerprint, offered.seq)).toBeUndefined();
  });

  it('la ricevuta di visualizzazione si ripete finché il mittente non torna online', async () => {
    const clock = new Clock(Date.now());
    const { alice, bob } = await pair('friend', { clock }, { clock, autoDownload: false });
    await alice.m.sendMedia(bob.m.fingerprint, { type: 'image', blob: new Blob([jpeg(9000, 8)]), mime: 'image/jpeg', once: true });
    const offered = await waitMedia(bob, alice.m.fingerprint, 'offered');
    await bob.m.fetchMedia(alice.m.fingerprint, offered.seq);

    // Alice è offline mentre Bob apre la foto: la ricevuta non arriva e resta in coda.
    alice.m.stop();
    await quiet(200);
    await bob.m.consumeOnceMedia(alice.m.fingerprint, offered.seq);
    await quiet(300);
    expect((alice.storage as MemoryStorage).chunkCount).toBeGreaterThan(0);

    // Alice riapre l'app: alla ritrasmissione successiva la ricevuta arriva e la copia sparisce.
    const alice2 = await restartPeer(server, alice, { clock, autoDownload: false });
    peers.push(alice2);
    await advanceUntil(
      clock,
      10_000,
      async () => (await mediaOut(alice2, bob.m.fingerprint))[0]?.media?.viewed === true,
      'ricevuta dopo il ritorno di Alice',
    );
    const out = (await mediaOut(alice2, bob.m.fingerprint))[0]!;
    expect(await alice2.m.getMediaBlob(bob.m.fingerprint, out.seq)).toBeUndefined();
    await waitUntil(async () => (alice2.storage as MemoryStorage).chunkCount === 0, 'contenuto eliminato anche da Alice');
  });

  it('la visualizzazione singola si può chiedere solo per le foto; per gli altri tipi il motore la rifiuta', async () => {
    const { alice, bob } = await pair('friend');
    await expect(
      alice.m.sendMedia(bob.m.fingerprint, { type: 'voice', blob: new Blob([webm(1000)]), mime: 'audio/webm', once: true }),
    ).rejects.toThrow(/foto/);
    expect(await mediaOut(alice, bob.m.fingerprint)).toHaveLength(0);
  });
});
