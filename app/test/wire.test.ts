import { describe, expect, it } from 'vitest';

import { b64, fromB64, utf8 } from '../src/core/bytes';
import { generateIdentity } from '../src/core/identity';
import { SignalCore, type WireBundle } from '../src/core/signal';
import { MemoryStorage } from '../src/core/storage';
import { cleanName, cleanText } from '../src/domain/sanitize';
import { allowed, canSetLevel, iceTransportPolicy, requiredLevel } from '../src/domain/permissions';
import {
  InnerType,
  buildAcceptBody,
  buildRequestBody,
  bundleFromJson,
  bundleToJson,
  decodeInner,
  decodeSigBody,
  encodeAppMessage,
  encodeInner,
  encodeSigBody,
  isFrameId,
  isMid,
  newId16,
  parseAcceptBody,
  parseAppMessage,
  parseRequestBody,
  type AppMessage,
  type RequestFields,
} from '../src/domain/wire';

async function makeBundle(): Promise<WireBundle> {
  const core = new SignalCore(new MemoryStorage());
  await core.init();
  return core.transaction(async (tx) => ({ result: (await tx.createBundle()).bundle }));
}

async function sampleFields(over: Partial<RequestFields> = {}): Promise<RequestFields> {
  return {
    reqId: newId16().text,
    ts: 1_700_000_000_000,
    kind: 'standard',
    name: 'Alice',
    text: 'ciao, sono Alice',
    resync: false,
    bundle: await makeBundle(),
    ...over,
  };
}

describe('busta interna', () => {
  it('round-trip e rifiuto dei troppo corti', () => {
    const sender = generateIdentity();
    const inner = encodeInner(InnerType.Signal, sender.publicKey, utf8('corpo'));
    const d = decodeInner(inner)!;
    expect(d.type).toBe(InnerType.Signal);
    expect(d.sender).toEqual(sender.publicKey);
    expect(d.body).toEqual(utf8('corpo'));
    expect(decodeInner(new Uint8Array(33))).toBeNull();
  });
});

describe('REQ firmata', () => {
  it('si verifica solo per il destinatario a cui è indirizzata', async () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const carol = generateIdentity();
    const fields = await sampleFields();
    const body = buildRequestBody(alice, bob.publicKey, fields);

    const ok = parseRequestBody(alice.publicKey, bob.publicKey, body);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.name).toBe('Alice');
      expect(ok.value.bundle.ik).toEqual(fields.bundle.ik);
    }
    const forwarded = parseRequestBody(alice.publicKey, carol.publicKey, body);
    expect(forwarded.ok).toBe(false);
  });

  it('non vale se il mittente dichiarato non è chi ha firmato', async () => {
    const alice = generateIdentity();
    const mallory = generateIdentity();
    const bob = generateIdentity();
    const body = buildRequestBody(alice, bob.publicKey, await sampleFields());
    expect(parseRequestBody(mallory.publicKey, bob.publicKey, body).ok).toBe(false);
  });

  it('ogni campo è coperto dalla firma', async () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const fields = await sampleFields();
    const original = JSON.parse(new TextDecoder().decode(buildRequestBody(alice, bob.publicKey, fields)));
    const tamper = (patch: Record<string, unknown>) =>
      parseRequestBody(alice.publicKey, bob.publicKey, utf8(JSON.stringify({ ...original, ...patch }))).ok;
    expect(tamper({})).toBe(true);
    expect(tamper({ name: 'Alicia' })).toBe(false);
    expect(tamper({ text: 'altro testo' })).toBe(false);
    expect(tamper({ ts: original.ts + 1 })).toBe(false);
    expect(tamper({ kind: 'guest' })).toBe(false);
    expect(tamper({ rs: true })).toBe(false);
    expect(tamper({ id: newId16().text })).toBe(false);
    const other = await makeBundle();
    expect(tamper({ b: bundleToJson(other) })).toBe(false);
    const swapped = { ...original.b, ik: bundleToJson(other).ik };
    expect(tamper({ b: swapped })).toBe(false);
  });

  it('rifiuta JSON malformato e campi fuori forma senza lanciare', async () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const good = JSON.parse(new TextDecoder().decode(buildRequestBody(alice, bob.publicKey, await sampleFields())));
    const run = (v: unknown) => parseRequestBody(alice.publicKey, bob.publicKey, utf8(typeof v === 'string' ? v : JSON.stringify(v))).ok;
    expect(run('non json')).toBe(false);
    expect(run('[]')).toBe(false);
    expect(run('null')).toBe(false);
    expect(run({ ...good, v: 2 })).toBe(false);
    expect(run({ ...good, id: 'corto' })).toBe(false);
    expect(run({ ...good, ts: -1 })).toBe(false);
    expect(run({ ...good, kind: 'admin' })).toBe(false);
    expect(run({ ...good, name: 'x'.repeat(201) })).toBe(false);
    expect(run({ ...good, rs: 'si' })).toBe(false);
    expect(run({ ...good, sig: 5 })).toBe(false);
    expect(run({ ...good, b: null })).toBe(false);
    expect(run({ ...good, b: { r: 1 } })).toBe(false);
    expect(parseRequestBody(alice.publicKey, bob.publicKey, new Uint8Array([0xff, 0xfe])).ok).toBe(false);
  });

  it('il bundle ricevuto passa per la verifica di forma', async () => {
    const b = await makeBundle();
    expect(bundleFromJson(bundleToJson(b))).not.toBeNull();
    const j = bundleToJson(b);
    expect(bundleFromJson({ ...j, ik: b64(fromB64(j.ik).slice(1)) })).toBeNull();
    expect(bundleFromJson('x')).toBeNull();
  });
});

describe('ACC firmata', () => {
  it('lega identità Signal, richiesta, destinatario e primo ciphertext', () => {
    const bob = generateIdentity();
    const alice = generateIdentity();
    const mallory = generateIdentity();
    const ik = new Uint8Array(33).fill(7);
    ik[0] = 5;
    const mid = newId16();
    const reqId = newId16().text;
    const ciphertext = utf8('ciphertext finto');
    const body = buildAcceptBody({ sender: bob, recipientEd: alice.publicKey, reqId, signalIdentity: ik, mid: mid.bytes, signalType: 3, ciphertext });

    const ok = parseAcceptBody(bob.publicKey, alice.publicKey, body);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.reqId).toBe(reqId);
      expect(ok.value.mid).toBe(mid.text);
      expect(ok.value.signalType).toBe(3);
      expect(ok.value.signalIdentity).toEqual(ik);
      expect(ok.value.ciphertext).toEqual(ciphertext);
    }
 expect(parseAcceptBody(mallory.publicKey, alice.publicKey, body).ok).toBe(false);
 expect(parseAcceptBody(bob.publicKey, mallory.publicKey, body).ok).toBe(false);

    const flip = (i: number) => {
      const b = body.slice();
      b[i]! ^= 1;
      return parseAcceptBody(bob.publicKey, alice.publicKey, b).ok;
    };
 expect(flip(3)).toBe(false);
 expect(flip(20)).toBe(false);
 expect(flip(60)).toBe(false);
 expect(flip(body.length - 1)).toBe(false);
    expect(parseAcceptBody(bob.publicKey, alice.publicKey, body.slice(0, 40)).ok).toBe(false);
  });
});

describe('SIG', () => {
  it('round-trip e mid fuori dal ciphertext', () => {
    const mid = newId16();
    const body = encodeSigBody(mid.bytes, 1, utf8('xyz'));
    const d = decodeSigBody(body)!;
    expect(d.mid).toBe(mid.text);
    expect(d.signalType).toBe(1);
    expect(d.ciphertext).toEqual(utf8('xyz'));
    expect(decodeSigBody(new Uint8Array(10))).toBeNull();
    expect(isMid(mid.text)).toBe(true);
    expect(isMid('troppo corto')).toBe(false);
  });
});

describe('messaggi applicativi', () => {
  const roundtrip = (m: Parameters<typeof encodeAppMessage>[0]) => parseAppMessage(encodeAppMessage(m));
  const mid = newId16().text;

  it('round-trip di ogni tipo', () => {
    const msgs: AppMessage[] = [
      { k: 'hi', name: 'Bob', kind: 'standard', level: 'unknown' },
      { k: 'txt', text: 'ciao', ts: 123 },
      { k: 'ack', mids: [mid] },
      { k: 'rcpt', mids: [mid] },
      { k: 'lvl', level: 'friend' },
      { k: 'prof', name: 'Bob', bio: 'ciao', rev: 2 },
      { k: 'img', slot: 'pfp', mime: 'image/webp', data: 'QUJD', rev: 1 },
      { k: 'frame', id: 'f-01', rev: 3 },
      { k: 'frame', id: '', rev: 4 },
      { k: 'img', slot: 'banner', mime: 'image/gif', data: 'QUJD', rev: 5, part: 0, parts: 2 },
      { k: 'wipe', op: 'req', wid: 'abc_123' },
      { k: 'viewed', tid: mid },
      { k: 'media', tid: mid, t: 'image', mime: 'image/png', size: 100, name: 'Foto', sha: 'A'.repeat(43), w: 10, h: 20, once: true },
    ];
    for (const m of msgs) expect(roundtrip(m)).toEqual(m);
  });

  it('la visualizzazione singola vale solo per le foto ed è un booleano', () => {
    const p = (v: unknown) => parseAppMessage(utf8(JSON.stringify(v)));
    const base = { k: 'media', tid: mid, mime: 'video/mp4', size: 100, name: 'Video', sha: 'A'.repeat(43) };
    expect(p({ ...base, t: 'video', once: true })).toEqual({ ...base, t: 'video' });
    expect(p({ ...base, t: 'image', mime: 'image/png', name: 'Foto', once: 'sì' })).toBeNull();
    expect(p({ ...base, t: 'image', mime: 'image/png', name: 'Foto', once: true })).toMatchObject({ once: true });
    expect(p({ k: 'viewed', tid: 'non-valido' })).toBeNull();
  });

  it('rifiuta campi fuori forma, tipi sconosciuti e input non-JSON', () => {
    const p = (v: unknown) => parseAppMessage(utf8(typeof v === 'string' ? v : JSON.stringify(v)));
    expect(p('non json')).toBeNull();
    expect(p('[]')).toBeNull();
    expect(p({ k: 'evil' })).toBeNull();
    expect(p({ k: 'hi', name: 'x', kind: 'admin', level: 'unknown' })).toBeNull();
    expect(p({ k: 'hi', name: 'x', kind: 'guest', level: 'dio' })).toBeNull();
    expect(p({ k: 'txt', text: '', ts: 1 })).toBeNull();
    expect(p({ k: 'txt', text: 'x', ts: 'ieri' })).toBeNull();
    expect(p({ k: 'txt', text: 'x'.repeat(8001), ts: 1 })).toBeNull();
    expect(p({ k: 'ack', mids: [] })).toBeNull();
    expect(p({ k: 'ack', mids: ['non-un-mid'] })).toBeNull();
    expect(p({ k: 'ack', mids: Array(101).fill(mid) })).toBeNull();
    expect(p({ k: 'rcpt', mids: [] })).toBeNull();
    expect(p({ k: 'rcpt', mids: ['non-un-mid'] })).toBeNull();
    expect(p({ k: 'rcpt', mids: Array(65).fill(mid) })).toBeNull();
    expect(p({ k: 'lvl', level: 'god' })).toBeNull();
    expect(p({ k: 'prof', name: 'x', bio: 'y', rev: -1 })).toBeNull();
    expect(p({ k: 'img', slot: 'cover', mime: 'image/png', data: 'QUJD', rev: 0 })).toBeNull();
 expect(p({ k: 'img', slot: 'pfp', mime: 'image/svg+xml', data: 'QUJD', rev: 0 })).toBeNull();
    expect(p({ k: 'img', slot: 'pfp', mime: 'image/png', data: 'A'.repeat(50_000), rev: 0 })).toBeNull();
    expect(p({ k: 'wipe', op: 'drop', wid: 'x' })).toBeNull();
    expect(p({ k: 'wipe', op: 'req', wid: 'ha spazi' })).toBeNull();
    expect(parseAppMessage(new Uint8Array([0xff, 0xfe, 0xfd]))).toBeNull();
  });

  it('valida il messaggio cornice', () => {
    const p = (v: unknown) => parseAppMessage(utf8(JSON.stringify(v)));
    expect(p({ k: 'frame', id: '', rev: 0 })).toEqual({ k: 'frame', id: '', rev: 0 });
    expect(p({ k: 'frame', id: 'a-50', rev: 12 })).toEqual({ k: 'frame', id: 'a-50', rev: 12 });
    expect(p({ k: 'frame', id: 'F-01', rev: 1 })).toBeNull();
    expect(p({ k: 'frame', id: '-f-01', rev: 1 })).toBeNull();
    expect(p({ k: 'frame', id: 'f-01 x', rev: 1 })).toBeNull();
    expect(p({ k: 'frame', id: 'f-01', rev: -1 })).toBeNull();
    expect(p({ k: 'frame', id: 'f-01', rev: 1.5 })).toBeNull();
    expect(p({ k: 'frame', id: 'f-01' })).toBeNull();
    expect(p({ k: 'frame', id: 'f'.repeat(33), rev: 1 })).toBeNull();
    expect(p({ k: 'frame', id: 'a-01', rev: 1, extra: true })).toEqual({ k: 'frame', id: 'a-01', rev: 1 });
    expect(isFrameId('f-01')).toBe(true);
    expect(isFrameId('')).toBe(false);
    expect(isFrameId(42)).toBe(false);
  });

  it('accetta immagini animate a blocchi solo con tipo GIF e indici coerenti', () => {
    const p = (v: unknown) => parseAppMessage(utf8(JSON.stringify(v)));
    const base = { k: 'img', slot: 'pfp', mime: 'image/gif', data: 'QUJD', rev: 2 };
    expect(p({ ...base, part: 1, parts: 12 })).toEqual({ ...base, part: 1, parts: 12 });
    expect(p({ ...base, part: 0, parts: 1 })).toEqual({ ...base, part: 0, parts: 1 });
    expect(p({ ...base, data: 'A'.repeat(35508), part: 0, parts: 2 })).toBeNull();
    expect(p({ ...base, part: 0, parts: 13 })).toBeNull();
    expect(p({ ...base, part: 0, parts: 0 })).toBeNull();
    expect(p({ ...base, part: 2, parts: 2 })).toBeNull();
    expect(p({ ...base, part: -1, parts: 2 })).toBeNull();
    expect(p({ ...base, part: 0 })).toBeNull();
    expect(p({ ...base, parts: 2 })).toBeNull();
    expect(p({ ...base, part: 0.5, parts: 2 })).toBeNull();
    expect(p({ ...base, mime: 'image/png', part: 0, parts: 2 })).toBeNull();
    expect(p({ ...base, mime: 'image/webp', part: 0, parts: 2 })).toBeNull();
    expect(p({ k: 'img', slot: 'banner', mime: 'image/gif', data: 'QUJD', rev: 0 })).toEqual({ k: 'img', slot: 'banner', mime: 'image/gif', data: 'QUJD', rev: 0 });
    expect(p({ k: 'img', slot: 'banner', mime: 'image/gif', data: 'A'.repeat(50_000), rev: 0 })).toBeNull();
  });
});

describe('permessi', () => {
  it('il testo è sempre permesso; media e chiamate da Amico; file da Amico Fidato', () => {
    expect(allowed('text', 'unknown', 'standard', 'standard')).toBe(true);
    expect(allowed('media', 'unknown', 'standard', 'standard')).toBe(false);
    expect(allowed('media', 'friend', 'standard', 'standard')).toBe(true);
    expect(allowed('voiceCall', 'friend', 'standard', 'standard')).toBe(true);
    expect(allowed('files', 'friend', 'standard', 'standard')).toBe(false);
    expect(allowed('files', 'trusted', 'standard', 'standard')).toBe(true);
    expect(allowed('profileImages', 'unknown', 'standard', 'standard')).toBe(false);
    expect(allowed('profileImages', 'friend', 'standard', 'standard')).toBe(true);
  });

  it('gli ospiti sono solo testo, in entrambe le direzioni, qualunque livello', () => {
    for (const cap of ['media', 'voiceCall', 'files', 'profileImages'] as const) {
      expect(allowed(cap, 'trusted', 'guest', 'standard')).toBe(false);
      expect(allowed(cap, 'trusted', 'standard', 'guest')).toBe(false);
      expect(allowed(cap, 'trusted', 'guest', 'guest')).toBe(false);
    }
    expect(allowed('text', 'unknown', 'guest', 'guest')).toBe(true);
  });

  it('livello minimo e impostazione del livello', () => {
    expect(requiredLevel('files')).toBe('trusted');
    expect(canSetLevel('trusted', false, 'standard').ok).toBe(false);
    expect(canSetLevel('trusted', true, 'standard').ok).toBe(true);
    expect(canSetLevel('friend', false, 'standard').ok).toBe(true);
    expect(canSetLevel('friend', true, 'guest').ok).toBe(false);
    expect(canSetLevel('unknown', false, 'guest').ok).toBe(true);
  });

  it('policy ICE: relay-only tranne per gli Amici Fidati', () => {
    expect(iceTransportPolicy('unknown')).toBe('relay');
    expect(iceTransportPolicy('friend')).toBe('relay');
    expect(iceTransportPolicy('trusted')).toBe('all');
  });
});

describe('ripulitura del testo altrui', () => {
  it('toglie i controlli bidirezionali che falsificano ciò che si legge', () => {
    expect(cleanText('abc‮def', 50)).toBe('abcdef');
    expect(cleanText('a⁦b⁩c', 50)).toBe('abc');
    expect(cleanText('a​b﻿c', 50)).toBe('abc');
    expect(cleanText('a\u0000b\u0007c', 50)).toBe('abc');
    expect(cleanText('riga1\r\nriga2', 50)).toBe('riga1\nriga2');
  });

  it('conserva emoji composte e scritture che usano ZWJ/ZWNJ', () => {
    expect(cleanText('👨‍👩‍👧', 50)).toBe('👨‍👩‍👧');
    expect(cleanText('می‌خواهم', 50)).toContain('‌');
  });

  it('taglia per punti di codice, non per unità UTF-16', () => {
    expect(cleanText('😀😀😀😀', 2)).toBe('😀😀');
  });

  it('il nome è su una riga, ripulito, mai vuoto', () => {
    expect(cleanName('  Alice \n  Rossi  ', 'x')).toBe('Alice Rossi');
    expect(cleanName('‮​', 'Utente')).toBe('Utente');
    expect([...cleanName('x'.repeat(100), 'y')]).toHaveLength(40);
  });
});
