import { describe, expect, it } from 'vitest';

import { b64, b64u, concat, ctEqual, fromB64, fromB64u, fromHex, hex, lp, randomInt, u16be, u32be, u64be, utf8 } from '../src/core/bytes';
import {
  decodeUserId,
  encodeUserId,
  fingerprintOf,
  generateIdentity,
  identityFromSeed,
  safetyNumber,
  signMessage,
  verifySignature,
} from '../src/core/identity';
import {
  formatGuestToken,
  generateGuestToken,
  GUEST_TOKEN_LENGTH,
  guestMaterial,
  guestNameFromFingerprint,
  isGuestNameFor,
  normalizeGuestToken,
} from '../src/core/guest';
import { MAX_INNER_BYTES, open, pad, PAD_BLOCK, seal, unpad } from '../src/core/sealed';
import { normalizeAudience } from '../src/net/audience';

describe('bytes', () => {
  it('base64 e base64url sono reversibili, anche su buffer grandi', () => {
    const big = new Uint8Array(200_000).map((_, i) => (i * 31) & 0xff);
    expect(fromB64(b64(big))).toEqual(big);
    expect(fromB64u(b64u(big))).toEqual(big);
    expect(b64u(Uint8Array.of(0xfb, 0xff, 0xfe))).toBe('-__-');
    expect(() => fromB64u('ab+/')).toThrow();
  });

  it('hex, interi big-endian e prefisso di lunghezza', () => {
    expect(hex(Uint8Array.of(0, 15, 255))).toBe('000fff');
    expect(fromHex('000fff')).toEqual(Uint8Array.of(0, 15, 255));
    expect(() => fromHex('abc')).toThrow();
    expect(u16be(0x0102)).toEqual(Uint8Array.of(1, 2));
    expect(u32be(0x01020304)).toEqual(Uint8Array.of(1, 2, 3, 4));
    expect(u64be(2 ** 40)).toEqual(Uint8Array.of(0, 0, 1, 0, 0, 0, 0, 0));
    expect(() => u16be(70000)).toThrow();
    expect(lp(utf8('ab'))).toEqual(Uint8Array.of(0, 2, 97, 98));
    expect(concat(Uint8Array.of(1), Uint8Array.of(2, 3))).toEqual(Uint8Array.of(1, 2, 3));
  });

  it('ctEqual confronta contenuto e lunghezza', () => {
    expect(ctEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 2))).toBe(true);
    expect(ctEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 3))).toBe(false);
    expect(ctEqual(Uint8Array.of(1), Uint8Array.of(1, 2))).toBe(false);
  });

  it('randomInt è nell\'intervallo e copre tutti i valori', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const n = randomInt(7);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(7);
      seen.add(n);
    }
    expect(seen.size).toBe(7);
  });
});

describe('identità', () => {
  it('è deterministica dal seme e il fingerprint è SHA-256 in base64url (43 caratteri)', () => {
    const seed = new Uint8Array(32).fill(7);
    const a = identityFromSeed(seed);
    const b = identityFromSeed(seed);
    expect(a.publicKey).toEqual(b.publicKey);
    expect(a.fingerprint).toHaveLength(43);
    expect(a.fingerprint).toBe(fingerprintOf(a.publicKey));
    expect(generateIdentity().fingerprint).not.toBe(a.fingerprint);
  });

  it('firma e verifica; rifiuta messaggio, chiave o firma alterati; non lancia su input assurdi', () => {
    const id = generateIdentity();
    const msg = utf8('ciao');
    const sig = signMessage(id, msg);
    expect(sig).toHaveLength(64);
    expect(verifySignature(id.publicKey, msg, sig)).toBe(true);
    expect(verifySignature(id.publicKey, utf8('ciaO'), sig)).toBe(false);
    expect(verifySignature(generateIdentity().publicKey, msg, sig)).toBe(false);
    const bad = sig.slice();
    bad[10]! ^= 1;
    expect(verifySignature(id.publicKey, msg, bad)).toBe(false);
    expect(verifySignature(new Uint8Array(5), msg, sig)).toBe(false);
    expect(verifySignature(id.publicKey, msg, new Uint8Array(3))).toBe(false);
  });

  it('la firma prodotta dal client è accettata da OpenSSL (stessa verifica del server)', async () => {
    const { createPublicKey, verify } = await import('node:crypto');
    const id = generateIdentity();
    const msg = utf8('blob di autenticazione');
    const sig = signMessage(id, msg);
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(id.publicKey)]);
    const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    expect(verify(null, Buffer.from(msg), key, Buffer.from(sig))).toBe(true);
  });
});

describe('ID utente', () => {
  it('round-trip, 58 caratteri in gruppi da 5', () => {
    const id = generateIdentity();
    const text = encodeUserId(id.publicKey);
    expect(text.replace(/-/g, '')).toHaveLength(58);
    expect(text.split('-').slice(0, -1).every((g) => g.length === 5)).toBe(true);
    const decoded = decodeUserId(text);
    expect(decoded?.publicKey).toEqual(id.publicKey);
    expect(decoded?.fingerprint).toBe(id.fingerprint);
  });

  it('tollera minuscole, spazi e a capo', () => {
    const id = generateIdentity();
    const text = encodeUserId(id.publicKey);
    const messy = ` ${text.toLowerCase().replace(/-/g, ' ')}\n`;
    expect(decodeUserId(messy)?.fingerprint).toBe(id.fingerprint);
  });

  it('rifiuta un solo carattere sbagliato, troncature e testo casuale', () => {
    const id = generateIdentity();
    const text = encodeUserId(id.publicKey);
    const flipped = text.slice(0, 7) + (text[7] === 'A' ? 'B' : 'A') + text.slice(8);
    expect(decodeUserId(flipped)).toBeNull();
    expect(decodeUserId(text.slice(0, -1))).toBeNull();
    expect(decodeUserId('ciao mondo')).toBeNull();
    expect(decodeUserId('')).toBeNull();
    // Caratteri fuori alfabeto (0, 1, 8, 9 non esistono in base32)
    expect(decodeUserId(text.replace(/[A-Z2-7]/, '1'))).toBeNull();
  });

  it('rifiuta una forma non canonica (bit residui diversi da zero)', () => {
    const id = generateIdentity();
    const raw = encodeUserId(id.publicKey).replace(/-/g, '');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const last = alphabet.indexOf(raw[57]!);
    const tampered = raw.slice(0, 57) + alphabet[last ^ 1];
    expect(decodeUserId(tampered)).toBeNull();
  });
});

describe('numero di sicurezza', () => {
  it('60 cifre, simmetrico, sensibile a ogni chiave', () => {
    const a = generateIdentity();
    const b = generateIdentity();
    const c = generateIdentity();
    const ab = safetyNumber(a.publicKey, b.publicKey);
    expect(ab).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(safetyNumber(b.publicKey, a.publicKey)).toBe(ab);
    expect(safetyNumber(a.publicKey, c.publicKey)).not.toBe(ab);
    expect(safetyNumber(c.publicKey, b.publicKey)).not.toBe(ab);
  });
});

describe('account ospite', () => {
  it('il token ha 75 caratteri alfanumerici e non si ripete', () => {
    const t1 = generateGuestToken();
    const t2 = generateGuestToken();
    expect(t1).toMatch(new RegExp(`^[A-Za-z0-9]{${GUEST_TOKEN_LENGTH}}$`));
    expect(t1).not.toBe(t2);
  });

  it('il token si normalizza da incolla formattato ma rifiuta lunghezze o caratteri errati', () => {
    const t = generateGuestToken();
    expect(normalizeGuestToken(formatGuestToken(t))).toBe(t);
    expect(normalizeGuestToken(` ${t}\n`)).toBe(t);
    expect(normalizeGuestToken(t.slice(1))).toBeNull();
    expect(normalizeGuestToken(t + 'a')).toBeNull();
    expect(normalizeGuestToken(t.slice(0, 74) + '!')).toBeNull();
  });

  it('identità e nome sono deterministici dal token e cambiano con esso', () => {
    const t = generateGuestToken();
    const a = guestMaterial(t);
    const b = guestMaterial(formatGuestToken(t));
    expect(a.identity.publicKey).toEqual(b.identity.publicKey);
    expect(a.signalPrivateKey).toEqual(b.signalPrivateKey);
    expect(a.name).toBe(b.name);
    expect(guestMaterial(generateGuestToken()).identity.fingerprint).not.toBe(a.identity.fingerprint);
  });

  it('il nome ha la forma AggettivoAnimale0000 e si ricalcola dal fingerprint', () => {
    const m = guestMaterial(generateGuestToken());
    expect(m.name).toMatch(/^[A-Z][a-z]+[A-Z][a-z]+\d{4}$/);
    expect(isGuestNameFor(m.name, m.identity.fingerprint)).toBe(true);
    expect(isGuestNameFor('SneakyMouse9338', m.identity.fingerprint)).toBe(false);
    expect(guestNameFromFingerprint(m.identity.fingerprint)).toBe(m.name);
  });

  it('lo scalare Signal è clampato come richiede X25519', () => {
    const { signalPrivateKey } = guestMaterial(generateGuestToken());
    expect(signalPrivateKey[0]! & 7).toBe(0);
    expect(signalPrivateKey[31]! & 0x80).toBe(0);
    expect(signalPrivateKey[31]! & 0x40).toBe(0x40);
  });

  it('un token non valido lancia', () => {
    expect(() => guestMaterial('troppo-corto')).toThrow();
  });
});

describe('padding', () => {
  it('porta a multipli di 256 e si inverte', () => {
    for (const n of [0, 1, 251, 252, 253, 1000]) {
      const data = new Uint8Array(n).fill(9);
      const padded = pad(data);
      expect(padded.length % PAD_BLOCK).toBe(0);
      expect(unpad(padded)).toEqual(data);
    }
    expect(pad(new Uint8Array(0))).toHaveLength(PAD_BLOCK);
    expect(pad(new Uint8Array(252))).toHaveLength(PAD_BLOCK);
    expect(pad(new Uint8Array(253))).toHaveLength(2 * PAD_BLOCK);
  });

  it('unpad rifiuta lunghezze incoerenti e riempimento non nullo', () => {
    const padded = pad(utf8('x'));
    const lie = padded.slice();
    lie[3] = 250; // dichiara 250 byte in un blocco da 256
    expect(unpad(lie.subarray(0, 250))).toBeNull();
    const dirty = padded.slice();
    dirty[200] = 1;
    expect(unpad(dirty)).toBeNull();
    expect(unpad(new Uint8Array(3))).toBeNull();
  });
});

describe('busta sealed-sender', () => {
  it('il destinatario apre ciò che gli è stato sigillato', async () => {
    const bob = generateIdentity();
    const msg = utf8('contenuto riservato');
    const payload = await seal(bob.publicKey, msg);
    expect(await open(bob.seed, payload)).toEqual(msg);
  });

  it('ogni busta è diversa anche per lo stesso messaggio, e la lunghezza è a blocchi', async () => {
    const bob = generateIdentity();
    const a = await seal(bob.publicKey, utf8('stesso testo'));
    const b = await seal(bob.publicKey, utf8('stesso testo'));
    expect(a).not.toEqual(b);
    expect(a.length).toBe(b.length);
    const short = await seal(bob.publicKey, utf8('a'));
    const medium = await seal(bob.publicKey, utf8('b'.repeat(200)));
    expect(short.length).toBe(medium.length);
    expect((short.length - 1 - 32 - 12 - 16) % PAD_BLOCK).toBe(0);
  });

  it('un terzo non può aprirla', async () => {
    const bob = generateIdentity();
    const eve = generateIdentity();
    const payload = await seal(bob.publicKey, utf8('segreto'));
    expect(await open(eve.seed, payload)).toBeNull();
  });

  it('qualunque alterazione la rende inapribile', async () => {
    const bob = generateIdentity();
    const payload = await seal(bob.publicKey, utf8('segreto'));
    for (const index of [0, 1, 20, 33, 40, 50, payload.length - 1]) {
      const bad = payload.slice();
      bad[index]! ^= 0x01;
      expect(await open(bob.seed, bad)).toBeNull();
    }
    expect(await open(bob.seed, payload.subarray(0, payload.length - 1))).toBeNull();
    expect(await open(bob.seed, new Uint8Array(10))).toBeNull();
  });

  it('rifiuta messaggi oltre il tetto', async () => {
    const bob = generateIdentity();
    await expect(seal(bob.publicKey, new Uint8Array(MAX_INNER_BYTES + 1))).rejects.toThrow();
    const ok = await seal(bob.publicKey, new Uint8Array(MAX_INNER_BYTES));
    // La busta in base64 deve stare nel limite del server (64 KiB di payload).
    expect(Math.ceil((ok.length * 4) / 3)).toBeLessThan(96 * 1024);
    expect((await open(bob.seed, ok))?.length).toBe(MAX_INNER_BYTES);
  });
});

describe('audience (vettori condivisi con il server)', () => {
  const VECTORS: Array<[string, string | null]> = [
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
  for (const [input, expected] of VECTORS) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(expected)}`, () => {
      expect(normalizeAudience(input)).toBe(expected);
    });
  }
});
