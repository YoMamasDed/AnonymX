import { describe, expect, it } from 'vitest';

import { utf8, fromUtf8, toArrayBuffer } from '../src/core/bytes';
import { clampScalar, generateGuestToken, guestMaterial } from '../src/core/guest';
import {
  SIGNAL_PREKEY,
  SIGNAL_WHISPER,
  SignalCore,
  isWellFormedBundle,
  serializeBundle,
  type WireBundle,
} from '../src/core/signal';
import { KeyHelper } from '../src/core/signal-lib';
import { MemoryStorage } from '../src/core/storage';
import { x25519 } from '@noble/curves/ed25519.js';

async function makeUser(name: string, opts?: { identityPrivateKey?: Uint8Array }) {
  const storage = new MemoryStorage();
  const core = new SignalCore(storage);
  await core.init(opts);
  return { name, storage, core };
}
type User = Awaited<ReturnType<typeof makeUser>>;

/** Alice pubblica un bundle; Bob (accettante) apre la sessione e manda il primo messaggio. */
async function handshake(alice: User, bob: User, firstMessage = 'richiesta accettata') {
  const { bundle, spkId, pkId } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
  const first = await bob.core.transaction(async (tx) => {
    await tx.startSession(alice.name, bundle);
    return { result: await tx.encrypt(alice.name, utf8(firstMessage)) };
  });
  // Alice conosce l'identità Signal di Bob (autenticata altrove) e decifra.
  const bobIdentity = bob.core.identityKey;
  const plain = await alice.core.transaction(async (tx) => {
    await tx.expectIdentity(bob.name, bobIdentity);
    const p = await tx.decrypt(bob.name, first.type, first.body);
    await tx.discardBundle(spkId, pkId);
    return { result: p };
  });
  return { bundle, first, plain: fromUtf8(plain), spkId, pkId };
}

describe('Signal: handshake e conversazione', () => {
  it('Bob (accettante) avvia la sessione, Alice decifra il PreKey message', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    const { first, plain } = await handshake(alice, bob);
    expect(first.type).toBe(SIGNAL_PREKEY);
    expect(plain).toBe('richiesta accettata');
    expect(await alice.core.hasSession('bob')).toBe(true);
    expect(await bob.core.hasSession('alice')).toBe(true);
  });

  it('scambio bidirezionale, in ordine e fuori ordine, con duplicati rifiutati', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    await handshake(alice, bob);

    const enc = (u: User, to: string, text: string) =>
      u.core.transaction(async (tx) => ({ result: await tx.encrypt(to, utf8(text)) }));
    const dec = (u: User, from: string, c: { type: number; body: Uint8Array }) =>
      u.core.transaction(async (tx) => ({ result: fromUtf8(await tx.decrypt(from, c.type, c.body)) }));

    const reply = await enc(alice, 'bob', 'grazie Bob');
    expect(await dec(bob, 'alice', reply)).toBe('grazie Bob');

    const batch = [];
    for (let i = 1; i <= 5; i++) batch.push(await enc(bob, 'alice', `msg-${i}`));
    expect(batch.every((c) => c.type === SIGNAL_WHISPER)).toBe(true);
    const got: string[] = [];
    for (const idx of [2, 0, 4, 1, 3]) got.push(await dec(alice, 'bob', batch[idx]!));
    expect(got).toEqual(['msg-3', 'msg-1', 'msg-5', 'msg-2', 'msg-4']);

    await expect(dec(alice, 'bob', batch[0]!)).rejects.toThrow();
  });

  it('cento messaggi alternati', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    await handshake(alice, bob);
    for (let i = 0; i < 100; i++) {
      const [from, to, fromName, toName] = i % 2 ? [alice, bob, 'bob', 'alice'] : [bob, alice, 'alice', 'bob'];
      const c = await from.core.transaction(async (tx) => ({ result: await tx.encrypt(fromName, utf8(`ping-${i}`)) }));
      const p = await to.core.transaction(async (tx) => ({ result: fromUtf8(await tx.decrypt(toName, c.type, c.body)) }));
      expect(p).toBe(`ping-${i}`);
    }
  }, 120_000);

  it('un messaggio manomesso viene rifiutato e lo stato resta intatto', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    await handshake(alice, bob);
    // Alice risponde: da qui i messaggi di Bob sono "Whisper" (tipo 1), cioè autenticati dal MAC.
    const reply = await alice.core.transaction(async (tx) => ({ result: await tx.encrypt('bob', utf8('ok')) }));
    await bob.core.transaction(async (tx) => ({ result: await tx.decrypt('alice', reply.type, reply.body) }));

    const c = await bob.core.transaction(async (tx) => ({ result: await tx.encrypt('alice', utf8('integrità')) }));
    expect(c.type).toBe(SIGNAL_WHISPER);
    for (const index of [2, Math.floor(c.body.length / 2), c.body.length - 1]) {
      const bad = c.body.slice();
      bad[index]! ^= 1;
      await expect(
        alice.core.transaction(async (tx) => ({ result: await tx.decrypt('bob', c.type, bad) })),
      ).rejects.toThrow();
    }
    const ok = await alice.core.transaction(async (tx) => ({ result: fromUtf8(await tx.decrypt('bob', c.type, c.body)) }));
    expect(ok).toBe('integrità');
  });
});

describe('Signal: transazioni', () => {
  it('se la transazione fallisce, il ratchet NON avanza', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    await handshake(alice, bob);

    const c = await bob.core.transaction(async (tx) => ({ result: await tx.encrypt('alice', utf8('uno')) }));
    await expect(
      alice.core.transaction(async (tx) => {
        await tx.decrypt('bob', c.type, c.body);
        throw new Error('crash simulato prima del salvataggio');
      }),
    ).rejects.toThrow('crash simulato');

    // Lo stesso messaggio è ancora decifrabile: la chiave di messaggio non è stata consumata.
    const again = await alice.core.transaction(async (tx) => ({ result: fromUtf8(await tx.decrypt('bob', c.type, c.body)) }));
    expect(again).toBe('uno');
  });

  it('stato Signal e scritture dell\'app sono atomici', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    await handshake(alice, bob);
    const c = await bob.core.transaction(async (tx) => ({ result: await tx.encrypt('alice', utf8('due')) }));

    // Se la scrittura applicativa è invalida (non clonabile), niente viene confermato, ratchet compreso.
    await expect(
      alice.core.transaction(async (tx) => {
        await tx.decrypt('bob', c.type, c.body);
        return { result: 0, ops: [{ table: 'messages', id: 'x', value: { bad: () => 1 } }] };
      }),
    ).rejects.toThrow();
    const ok = await alice.core.transaction(async (tx) => ({
      result: fromUtf8(await tx.decrypt('bob', c.type, c.body)),
      ops: [{ table: 'messages', id: 'x', value: { text: 'due' } }],
    }));
    expect(ok).toBe('due');
    expect(await alice.storage.get('messages', 'x')).toEqual({ text: 'due' });
  });

  it('le transazioni concorrenti sono serializzate', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    await handshake(alice, bob);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        bob.core.transaction(async (tx) => ({ result: await tx.encrypt('alice', utf8(`c${i}`)) })),
      ),
    );
    const plains = [];
    for (const c of results) {
      plains.push(await alice.core.transaction(async (tx) => ({ result: fromUtf8(await tx.decrypt('bob', c.type, c.body)) })));
    }
    expect(plains).toEqual(Array.from({ length: 10 }, (_, i) => `c${i}`));
  });
});

describe('Signal: fiducia nelle identità', () => {
  it('rifiuta un\'identità non registrata in anticipo (niente fiducia al primo contatto implicita)', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    const { bundle } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
    const first = await bob.core.transaction(async (tx) => {
      await tx.startSession('alice', bundle);
      return { result: await tx.encrypt('alice', utf8('ciao')) };
    });
    // Alice NON ha registrato l'identità di Bob: la libreria deve rifiutare.
    await expect(
      alice.core.transaction(async (tx) => ({ result: await tx.decrypt('bob', first.type, first.body) })),
    ).rejects.toThrow();
  });

  it('rifiuta una chiave d\'identità diversa da quella registrata (impostore)', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    const mallory = await makeUser('mallory');
    const { bundle } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
    const fromMallory = await mallory.core.transaction(async (tx) => {
      await tx.startSession('alice', bundle);
      return { result: await tx.encrypt('alice', utf8('sono Bob')) };
    });
    await expect(
      alice.core.transaction(async (tx) => {
        await tx.expectIdentity('bob', bob.core.identityKey); // Alice si aspetta Bob
        return { result: await tx.decrypt('bob', fromMallory.type, fromMallory.body) };
      }),
    ).rejects.toThrow();
  });

  it('non permette di avviare una sessione con un bundle la cui firma è falsa', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    const { bundle } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
    const forged: WireBundle = { ...bundle, spk: { ...bundle.spk, sig: bundle.spk.sig.slice() } };
    forged.spk.sig[5]! ^= 1;
    await expect(
      bob.core.transaction(async (tx) => {
        await tx.startSession('alice', forged);
        return { result: 0 };
      }),
    ).rejects.toThrow();
    expect(await bob.core.hasSession('alice')).toBe(false);
  });

  it('expectIdentity con una chiave diversa da quella già nota lancia', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    const eve = await makeUser('eve');
    await alice.core.transaction(async (tx) => ({ result: await tx.expectIdentity('bob', bob.core.identityKey) }));
    await expect(
      alice.core.transaction(async (tx) => ({ result: await tx.expectIdentity('bob', eve.core.identityKey) })),
    ).rejects.toThrow();
    // La stessa chiave è accettata (idempotente).
    await alice.core.transaction(async (tx) => ({ result: await tx.expectIdentity('bob', bob.core.identityKey) }));
  });
});

describe('Signal: difetto del port sull\'identità (guardie nostre)', () => {
  it('un PreKey message con identità diversa da quella registrata è rifiutato PRIMA di toccare lo stato', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    const mallory = await makeUser('mallory');
    const { bundle } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
    const forged = await mallory.core.transaction(async (tx) => {
      await tx.startSession('alice', bundle);
      return { result: await tx.encrypt('alice', utf8('sono Bob')) };
    });
    await alice.core.transaction(async (tx) => ({ result: await tx.expectIdentity('bob', bob.core.identityKey) }));
    await expect(
      alice.core.transaction(async (tx) => ({ result: await tx.decrypt('bob', forged.type, forged.body) })),
    ).rejects.toThrow(/identità Signal inattesa/);
    expect(await alice.core.hasSession('bob')).toBe(false);
    expect((await alice.core.knownIdentity('bob'))).toEqual(bob.core.identityKey);
  });

  it('un PreKey message malformato o troncato è rifiutato', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    await alice.core.transaction(async (tx) => ({ result: await tx.expectIdentity('bob', bob.core.identityKey) }));
    for (const garbage of [new Uint8Array(0), new Uint8Array(1).fill(0x33), new Uint8Array(40).fill(0xff)]) {
      await expect(
        alice.core.transaction(async (tx) => ({ result: await tx.decrypt('bob', SIGNAL_PREKEY, garbage) })),
      ).rejects.toThrow();
    }
  });

  it('un tipo di messaggio sconosciuto è rifiutato', async () => {
    const alice = await makeUser('alice');
    await expect(
      alice.core.transaction(async (tx) => ({ result: await tx.decrypt('bob', 7, new Uint8Array(50)) })),
    ).rejects.toThrow();
  });
});

describe('Signal: bundle', () => {
  it('forma e serializzazione', async () => {
    const alice = await makeUser('alice');
    const { bundle } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
    expect(isWellFormedBundle(bundle)).toBe(true);
    expect(serializeBundle(bundle)).toHaveLength(4 + 33 + 4 + 33 + 64 + 4 + 33);
    expect(isWellFormedBundle({ ...bundle, ik: bundle.ik.slice(1) })).toBe(false);
    expect(isWellFormedBundle({ ...bundle, spk: { ...bundle.spk, sig: new Uint8Array(63) } })).toBe(false);
    const wrongPrefix = bundle.pk.pub.slice();
    wrongPrefix[0] = 0x06;
    expect(isWellFormedBundle({ ...bundle, pk: { ...bundle.pk, pub: wrongPrefix } })).toBe(false);
  });

  it('discardBundle elimina le chiavi private: dopo, il PreKey message non è più decifrabile (forward secrecy)', async () => {
    const alice = await makeUser('alice');
    const bob = await makeUser('bob');
    const { bundle, spkId, pkId } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
    const first = await bob.core.transaction(async (tx) => {
      await tx.startSession('alice', bundle);
      return { result: await tx.encrypt('alice', utf8('ciao')) };
    });
    await alice.core.transaction(async (tx) => {
      await tx.discardBundle(spkId, pkId);
      return { result: 0 };
    });
    await expect(
      alice.core.transaction(async (tx) => {
        await tx.expectIdentity('bob', bob.core.identityKey);
        return { result: await tx.decrypt('bob', first.type, first.body) };
      }),
    ).rejects.toThrow();
  });
});

describe('Signal: identità deterministica per gli ospiti', () => {
  it('la chiave pubblica coincide con quella calcolata dalla libreria per lo stesso scalare', async () => {
    const kp = await KeyHelper.generateIdentityKeyPair();
    const priv = new Uint8Array(kp.privKey);
    const mine = new Uint8Array(33);
    mine[0] = 5;
    mine.set(x25519.getPublicKey(clampScalar(priv)), 1);
    expect(mine).toEqual(new Uint8Array(kp.pubKey));
  });

  it('stesso token → stessa identità Signal, anche con archivio nuovo', async () => {
    const token = generateGuestToken();
    const m = guestMaterial(token);
    const a = await makeUser('g', { identityPrivateKey: m.signalPrivateKey });
    const b = await makeUser('g', { identityPrivateKey: guestMaterial(token).signalPrivateKey });
    expect(a.core.identityKey).toEqual(b.core.identityKey);
    const other = await makeUser('g', { identityPrivateKey: guestMaterial(generateGuestToken()).signalPrivateKey });
    expect(other.core.identityKey).not.toEqual(a.core.identityKey);
  });

  it('un ospite con identità derivata fa handshake normalmente', async () => {
    const guest = await makeUser('ospite', { identityPrivateKey: guestMaterial(generateGuestToken()).signalPrivateKey });
    const bob = await makeUser('bob');
    const { plain } = await handshake(guest, bob, 'benvenuto');
    expect(plain).toBe('benvenuto');
  });

  it('init è idempotente e non rigenera l\'identità', async () => {
    const storage = new MemoryStorage();
    const first = await new SignalCore(storage).init();
    const second = await new SignalCore(storage).init();
    expect(second.identityKey).toEqual(first.identityKey);
    expect(second.registrationId).toBe(first.registrationId);
  });
});

describe('Signal: persistenza su archivio cifrato', () => {
  it('le sessioni sopravvivono a blocco e sblocco del vault', async () => {
    const { Vault } = await import('../src/core/vault');
    const FAST = { argon2: { m: 8, t: 1, p: 1 } };
    const name = `p-${Date.now()}`;
    let vault = await Vault.create(name, 'pw', FAST);
    const alice = { name: 'alice', core: new SignalCore(vault), storage: vault } as unknown as User;
    await alice.core.init();
    const bob = await makeUser('bob');
    const { bundle } = await alice.core.transaction(async (tx) => ({ result: await tx.createBundle() }));
    const first = await bob.core.transaction(async (tx) => {
      await tx.startSession('alice', bundle);
      return { result: await tx.encrypt('alice', utf8('uno')) };
    });
    await alice.core.transaction(async (tx) => {
      await tx.expectIdentity('bob', bob.core.identityKey);
      return { result: await tx.decrypt('bob', first.type, first.body) };
    });
    vault.lock();

    vault = await Vault.unlock(name, 'pw', FAST);
    const restored = new SignalCore(vault);
    await restored.init();
    const second = await bob.core.transaction(async (tx) => ({ result: await tx.encrypt('alice', utf8('due')) }));
    const plain = await restored.transaction(async (tx) => ({ result: fromUtf8(await tx.decrypt('bob', second.type, second.body)) }));
    expect(plain).toBe('due');
    vault.lock();
    void toArrayBuffer;
  });
});
