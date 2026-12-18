/**
 * I vettori di `normalizeAudience` sono gli STESSI dei test del client
 * (app/test/audience.test.ts): se le due implementazioni divergono,
 * l'autenticazione fallisce, e questi test lo fanno emergere prima.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildAuthBlob } from '../src/crypto.js';
import { normalizeAudience, parseClientFrame } from '../src/protocol.js';

export const AUDIENCE_VECTORS: Array<[string, string | null]> = [
  ['wss://signal.example.com/ws', 'wss://signal.example.com'],
  ['WSS://Signal.Example.COM:443/x?y#z', 'wss://signal.example.com'],
  ['ws://127.0.0.1:8443', 'ws://127.0.0.1:8443'],
  ['ws://localhost', 'ws://localhost'],
  ['ws://localhost:80/', 'ws://localhost'],
  ['wss://[::1]:9000/ws', 'wss://[::1]:9000'],
  ['https://example.com', null],
  ['wss://user:pw@example.com', null],
  ['non un url', null],
  ['', null],
];

describe('normalizeAudience', () => {
  for (const [input, expected] of AUDIENCE_VECTORS) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(expected)}`, () => {
      assert.equal(normalizeAudience(input), expected);
    });
  }
});

describe('blob di autenticazione', () => {
  const base = {
    publicKeyRaw: Buffer.alloc(32, 1),
    challenge: Buffer.alloc(32, 2),
    kind: 'standard' as const,
    acceptsGuests: true,
    audience: 'wss://a.example',
  };

  it('cambia se cambia anche un solo campo', () => {
    const ref = buildAuthBlob(base).toString('hex');
    assert.notEqual(buildAuthBlob({ ...base, audience: 'wss://b.example' }).toString('hex'), ref);
    assert.notEqual(buildAuthBlob({ ...base, kind: 'guest' }).toString('hex'), ref);
    assert.notEqual(buildAuthBlob({ ...base, acceptsGuests: false }).toString('hex'), ref);
    assert.notEqual(buildAuthBlob({ ...base, challenge: Buffer.alloc(32, 3) }).toString('hex'), ref);
    assert.notEqual(buildAuthBlob({ ...base, publicKeyRaw: Buffer.alloc(32, 9) }).toString('hex'), ref);
  });

  it('non è ambiguo tra audience di lunghezza diversa (prefisso di lunghezza)', () => {
    const one = buildAuthBlob({ ...base, audience: 'wss://a' });
    const two = buildAuthBlob({ ...base, audience: 'wss://a.example' });
    assert.notEqual(one.toString('hex'), two.toString('hex'));
  });

  it('ha un vettore stabile (se cambia, il client va aggiornato)', () => {
    // Stesso vettore nel test del client. Layout documentato in crypto.ts.
    const hex = buildAuthBlob(base).toString('hex');
    assert.equal(
      hex,
      Buffer.concat([
        Buffer.from('ANONYMX-AUTH-v2'),
        Buffer.from([0x00, 0x01, 0x01]),
        Buffer.alloc(32, 1),
        Buffer.alloc(32, 2),
        Buffer.from([0x00, 0x0f]),
        Buffer.from('wss://a.example'),
      ]).toString('hex'),
    );
  });
});

describe('parseClientFrame', () => {
  const fp = 'A'.repeat(43);
  const sig = 'B'.repeat(86);
  const goodAuth = { t: 'AUTH', fp, pub: fp, sig, kind: 'standard', acceptsGuests: true, aud: 'wss://a.example' };

  it('accetta un AUTH ben formato', () => {
    const r = parseClientFrame(JSON.stringify(goodAuth), 1000);
    assert.equal(r.ok, true);
  });

  it('rifiuta AUTH con campi mancanti o fuori forma', () => {
    const bad = (patch: Record<string, unknown>) =>
      parseClientFrame(JSON.stringify({ ...goodAuth, ...patch }), 1000).ok;
    assert.equal(bad({ aud: undefined }), false);
    assert.equal(bad({ aud: '' }), false);
    assert.equal(bad({ aud: 'x'.repeat(201) }), false);
    assert.equal(bad({ sig: 'B'.repeat(85) }), false);
    assert.equal(bad({ fp: 'A'.repeat(42) }), false);
    assert.equal(bad({ kind: 'admin' }), false);
    assert.equal(bad({ acceptsGuests: 'yes' }), false);
  });

  it('valida RELAY e stima la dimensione senza decodificare', () => {
    const ok = parseClientFrame(JSON.stringify({ t: 'RELAY', to: fp, payload: 'QUJD' }), 1000);
    assert.equal(ok.ok, true);
    const tooBig = parseClientFrame(
      JSON.stringify({ t: 'RELAY', to: fp, payload: 'A'.repeat(2000) }),
      1000,
    );
    assert.equal(tooBig.ok, false);
    const notB64 = parseClientFrame(JSON.stringify({ t: 'RELAY', to: fp, payload: 'a b!' }), 1000);
    assert.equal(notB64.ok, false);
  });

  it('accetta un cid ben formato nel RELAY e lo riporta', () => {
    const ok = parseClientFrame(JSON.stringify({ t: 'RELAY', to: fp, payload: 'QUJD', cid: 'abc_-123' }), 1000);
    assert.equal(ok.ok, true);
    if (ok.ok && ok.frame.t === 'RELAY') assert.equal(ok.frame.cid, 'abc_-123');
    const without = parseClientFrame(JSON.stringify({ t: 'RELAY', to: fp, payload: 'QUJD' }), 1000);
    assert.equal(without.ok, true);
    if (without.ok) assert.ok(!('cid' in without.frame));
  });

  it('rifiuta un cid fuori forma', () => {
    const bad = (cid: unknown) =>
      parseClientFrame(JSON.stringify({ t: 'RELAY', to: fp, payload: 'QUJD', cid }), 1000).ok;
    assert.equal(bad(''), false);
    assert.equal(bad('x'.repeat(25)), false);
    assert.equal(bad('con spazio'), false);
    assert.equal(bad(42), false);
    assert.equal(bad(null), false);
  });

  it('rifiuta tipi sconosciuti, JSON non oggetto e array', () => {
    assert.equal(parseClientFrame('{"t":"EVIL"}', 10).ok, false);
    assert.equal(parseClientFrame('42', 10).ok, false);
    assert.equal(parseClientFrame('[]', 10).ok, false);
    assert.equal(parseClientFrame('{}', 10).ok, false);
    assert.equal(parseClientFrame('null', 10).ok, false);
  });
});
