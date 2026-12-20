import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DeviceService,
  ensurePrimaryRecord,
  linkedLocalDevice,
  linkedRecordOf,
  type DeviceHooks,
  type DeviceVaults,
  type LinkedEvent,
} from '../src/app/device-service';
import { AccountService } from '../src/app/session';
import { TabChannel } from '../src/app/tabs';
import { b64u, fromB64u, randomBytes, utf8 } from '../src/core/bytes';
import {
  OFFER_TTL_MS,
  cleanDeviceText,
  decodePairOffer,
  defaultDeviceName,
  encodePairOffer,
  loadLastDeviceUsername,
  loadLocalDevice,
  localDeviceIdentity,
  memoryKeyValueStore,
  newLocalDevice,
  pairLink,
  removeLocalDevice,
  saveLocalDevice,
  setLastDeviceUsername,
  signInner,
  verifyInner,
  type DeviceRecord,
  type LocalDevice,
  type PairOffer,
} from '../src/core/devices';
import { encodeUserId, fingerprintOf, generateIdentity } from '../src/core/identity';
import { Vault, VaultAuthError } from '../src/core/vault';
import { befriend, makePeer, textsIn, waitOnline } from './support/peers';
import { sleep, startRealServer, waitUntil, type RunningServer } from './support/server';

const FAST = { m: 8, t: 1, p: 1 };
const PASSWORD = 'una password lunga 2026';

function bytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let off = 0; off < n; off += 32768) globalThis.crypto.getRandomValues(out.subarray(off, Math.min(n, off + 32768)));
  return out;
}

function rawOffer(over: Partial<PairOffer> = {}): PairOffer {
  const primary = generateIdentity();
  const user = generateIdentity();
  return {
    v: 1,
    u: encodeUserId(user.publicKey),
    n: 'mario.rossi',
    p: primary.fingerprint,
    k: b64u(primary.publicKey),
    s: b64u(randomBytes(24)),
    e: Date.now() + OFFER_TTL_MS,
    ...over,
  };
}

describe('dispositivi: offerta di collegamento', () => {
  it('si decodifica da codice, link completo o frammento #/link', () => {
    const offer = rawOffer();
    const code = encodePairOffer(offer);
    expect(decodePairOffer(code)).toEqual(offer);
    expect(decodePairOffer(`  ${code}\n`)).toEqual(offer);
    expect(pairLink('https://app.test/', code)).toBe(`https://app.test/#/link/${code}`);
    expect(decodePairOffer(pairLink('https://app.test/', code))).toEqual(offer);
    expect(decodePairOffer(`#/link/${code}`)).toEqual(offer);
    expect(decodePairOffer(`#/link/${code}/`)).toEqual(offer);
    expect(decodePairOffer(`https://yomamasded.github.io/AnonymX/#/link/${code}`)).toEqual(offer);
  });

  it('pairLink ripulisce query e frammento già presenti nella base', () => {
    expect(pairLink('https://app.test/?x=1#vecchio', 'abcdefghijklmnop')).toBe('https://app.test/#/link/abcdefghijklmnop');
    expect(pairLink('https://app.test/index.html?x=1', 'abcdefghijklmnop')).toBe('https://app.test/index.html#/link/abcdefghijklmnop');
    expect(pairLink('', 'abcdefghijklmnop')).toBe('#/link/abcdefghijklmnop');
  });

  it('rifiuta offerte manomesse, versioni diverse e testi non validi', () => {
    const offer = rawOffer();
    const code = encodePairOffer(offer);
    expect(decodePairOffer('')).toBeNull();
    expect(decodePairOffer('   ')).toBeNull();
    expect(decodePairOffer('ciao mondo')).toBeNull();
    expect(decodePairOffer(code.slice(0, 12))).toBeNull();
    expect(decodePairOffer(`${code} altro`)).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, v: 2 } as unknown as PairOffer))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, p: generateIdentity().fingerprint }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, k: b64u(randomBytes(16)) }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, k: b64u(randomBytes(33)) }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, s: b64u(randomBytes(16)) }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, u: 'non-un-id' }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, u: encodeUserId(generateIdentity().publicKey).toLowerCase().slice(0, 20) }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, n: '' }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, n: 'x'.repeat(65) }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, e: Number.NaN }))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, n: 7 } as unknown as PairOffer))).toBeNull();
    expect(decodePairOffer(encodePairOffer({ ...offer, p: 'non-base64url!!' }))).toBeNull();
    expect(decodePairOffer(b64u(utf8(JSON.stringify([offer]))))).toBeNull();
    expect(decodePairOffer(b64u(utf8(JSON.stringify({ ...offer, n: 'Caffè ☕' }))))?.n).toBe('Caffè ☕');
  });
});

describe('dispositivi: nomi, testo e archivio locale', () => {
  it('cleanDeviceText toglie i caratteri di controllo, compatta gli spazi e taglia a 40 code point', () => {
    expect(cleanDeviceText('  PC\u0000 Windows\n\t2  ')).toBe('PC Windows 2');
    expect(cleanDeviceText('a\u007fb')).toBe('a b');
    expect(cleanDeviceText('Caffè ☕')).toBe('Caffè ☕');
    expect(cleanDeviceText(42)).toBe('');
    expect(cleanDeviceText(null)).toBe('');
    const long = '😀'.repeat(60);
    const cut = cleanDeviceText(long);
    expect([...cut]).toHaveLength(40);
    expect(cut).toBe('😀'.repeat(40));
    expect(cleanDeviceText('abcdef', 3)).toBe('abc');
  });

  it('defaultDeviceName evita i nomi già usati', () => {
    expect(defaultDeviceName('Windows')).toBe('PC Windows');
    expect(defaultDeviceName('Windows', ['pc windows'])).toBe('PC Windows 2');
    expect(defaultDeviceName('Windows', ['PC Windows', 'PC Windows 2'])).toBe('PC Windows 3');
    expect(defaultDeviceName('Android')).toBe('Telefono Android');
    expect(defaultDeviceName('iPhone')).toBe('iPhone');
    expect(defaultDeviceName('iPad')).toBe('iPad');
    expect(defaultDeviceName('macOS')).toBe('Mac');
    expect(defaultDeviceName('Linux')).toBe('PC Linux');
    expect(defaultDeviceName('Pianeta X')).toBe('Browser');
  });

  it('newLocalDevice crea un’identità coerente con la chiave pubblica', () => {
    const d = newLocalDevice('Mario', 'primary', { platform: 'Windows', now: 123 });
    expect(d.id).toBe(fingerprintOf(d.pub));
    expect(d.pub).toHaveLength(32);
    expect(d.seed).toHaveLength(32);
    expect(localDeviceIdentity(d).publicKey).toEqual(d.pub);
    expect(d.name).toBe('PC Windows');
    expect(d.role).toBe('primary');
    expect(d.addedAt).toBe(123);
    expect(newLocalDevice('Mario', 'linked', { platform: 'Windows', taken: ['PC Windows'] }).name).toBe('PC Windows 2');
    expect(newLocalDevice('Mario', 'linked', { platform: 'Windows', name: '  Il   mio PC ' }).name).toBe('Il mio PC');
    expect(newLocalDevice('Mario', 'linked', { platform: 'Windows', name: '   ' }).name).toBe('PC Windows');
    expect(newLocalDevice('Mario', 'linked', { platform: 'Android' }).id).not.toBe(d.id);
  });

  it('salva, rilegge e rimuove il dispositivo locale con chiave normalizzata', () => {
    const kv = memoryKeyValueStore();
    const rec: LocalDevice = {
      ...newLocalDevice('Mario', 'linked', { platform: 'Android', name: 'Pixel', now: 77 }),
      localPass: 'pass segreto',
      primary: { id: 'p1', pub: randomBytes(32) },
      paired: true,
    };
    saveLocalDevice(kv, rec);
    expect(loadLocalDevice(kv, '  MARIO ')).toEqual(rec);
    expect(loadLocalDevice(kv, 'luigi')).toBeNull();
    const raw = kv.getItem('ax.device.mario');
    expect(raw).not.toBeNull();
    expect(raw!).toContain('"v":1');
    expect(raw!).not.toContain('seed":[');

    const plain = newLocalDevice('Luigi', 'primary', { platform: 'Linux', now: 5 });
    saveLocalDevice(kv, plain);
    expect(kv.getItem('ax.device.luigi')).not.toContain('localPass');
    expect(kv.getItem('ax.device.luigi')).not.toContain('"primary":');
    expect(kv.getItem('ax.device.luigi')).not.toContain('paired');
    expect(loadLocalDevice(kv, 'luigi')).toEqual(plain);

    setLastDeviceUsername(kv, 'Mario');
    expect(loadLastDeviceUsername(kv)).toBe('Mario');
    removeLocalDevice(kv, 'LUIGI');
    expect(loadLocalDevice(kv, 'luigi')).toBeNull();
    expect(loadLastDeviceUsername(kv)).toBe('Mario');
    removeLocalDevice(kv, 'mario');
    expect(loadLocalDevice(kv, 'mario')).toBeNull();
    expect(loadLastDeviceUsername(kv)).toBeNull();
    setLastDeviceUsername(kv, null);
    expect(loadLastDeviceUsername(kv)).toBeNull();

    saveLocalDevice(kv, plain);
    const saved = JSON.parse(kv.getItem('ax.device.luigi')!) as Record<string, unknown>;
    kv.setItem('ax.device.luigi', '{rotto');
    expect(loadLocalDevice(kv, 'luigi')).toBeNull();
    kv.setItem('ax.device.luigi', JSON.stringify({ ...saved, pub: 'AAAA' }));
    expect(loadLocalDevice(kv, 'luigi')).toBeNull();
    kv.setItem('ax.device.luigi', JSON.stringify({ ...saved, role: 'capo' }));
    expect(loadLocalDevice(kv, 'luigi')).toBeNull();
    kv.setItem('ax.device.luigi', JSON.stringify({ ...saved, v: 2 }));
    expect(loadLocalDevice(kv, 'luigi')).toBeNull();
    kv.setItem('ax.device.luigi', JSON.stringify({ ...saved, name: '  Nome\u0007 nuovo  ' }));
    expect(loadLocalDevice(kv, 'luigi')?.name).toBe('Nome nuovo');
  });

  it('linkedLocalDevice e linkedRecordOf derivano ruolo e principale dall’offerta', () => {
    const offer = rawOffer();
    const local = linkedLocalDevice(offer, { platform: 'Android', name: 'Pixel', localPass: 'abc', now: 99 });
    expect(local.role).toBe('linked');
    expect(local.username).toBe(offer.n);
    expect(local.localPass).toBe('abc');
    expect(local.primary).toEqual({ id: offer.p, pub: fromB64u(offer.k) });
    expect(local.id).not.toBe(offer.p);
    const unnamed = linkedLocalDevice(offer, { platform: 'Windows', localPass: 'x', now: 5 });
    expect(unnamed.name).toBe('PC Windows');
    const rec: DeviceRecord = linkedRecordOf(local, 500);
    expect(rec).toEqual({ id: local.id, pub: local.pub, name: 'Pixel', platform: 'Android', role: 'linked', addedAt: 99, lastSeenAt: 500 });
  });
});

describe('dispositivi: messaggi firmati', () => {
  it('signInner produce buste verificabili e verifyInner rifiuta ogni alterazione', () => {
    const me = generateIdentity();
    const other = generateIdentity();
    const a = signInner(me, { t: 'presence', x: 1 }, new Uint8Array(16).fill(7));
    const ok = verifyInner(a);
    expect(ok).not.toBeNull();
    expect(ok!.t).toBe('presence');
    expect(ok!.from).toBe(me.fingerprint);
    expect(ok!.pub).toEqual(me.publicKey);
    expect(ok!.inner.x).toBe(1);
    expect(ok!.inner.n).toBe(b64u(new Uint8Array(16).fill(7)));

    const b = signInner(me, { t: 'presence', x: 1 });
    expect(b.n).not.toBe(a.n);
    expect(verifyInner(b)?.t).toBe('presence');
    expect(signInner(me, { t: 'presence', x: 1 }, new Uint8Array(16).fill(7))).toEqual(a);

    expect(verifyInner({ ...a, x: 2 })).toBeNull();
    expect(verifyInner({ ...a, t: 'ping' })).toBeNull();
    expect(verifyInner({ ...a, from: other.fingerprint })).toBeNull();
    expect(verifyInner({ ...a, pub: b64u(other.publicKey) })).toBeNull();
    expect(verifyInner({ ...a, sig: b64u(randomBytes(64)) })).toBeNull();
    expect(verifyInner({ ...a, n: b64u(randomBytes(16)) })).toBeNull();
    const { sig: _sig, ...noSig } = a;
    expect(verifyInner(noSig)).toBeNull();
    expect(verifyInner(null)).toBeNull();
    expect(verifyInner('stringa')).toBeNull();
    expect(verifyInner([])).toBeNull();
    expect(verifyInner({})).toBeNull();

    const forged = { ...signInner(other, { t: 'presence' }), from: me.fingerprint };
    expect(verifyInner(forged)).toBeNull();
    const swapped = { ...a, ...signInner(other, { t: 'presence' }) };
    expect(verifyInner(swapped)).toBeNull();
  });
});

describe('vault: dump e ripristino', () => {
  it('copia tutte le righe, preserva i byte e rimuove quelle preesistenti nel destinatario', async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const src = await Vault.create(`sorgente-${stamp}`, 'pw uno', { argon2: FAST });
    const small = bytes(3000);
    const big = bytes(90_000);
    await src.put('messages', 'm1', { text: 'ciao', blob: small, nested: { list: [Uint8Array.of(9, 8, 7)] } });
    await src.putBlob('chunks', 'raw', new Uint8Array(0));
    const dump = await src.dump();
    await src.put('messages', 'm2', { big });
    const dump2 = await src.dump();
    await src.putChunk('solo-media', randomBytes(64));
    src.lock();

    const dst = await Vault.create(`destinatario-${stamp}`, 'pw due', { argon2: FAST });
    await dst.put('messages', 'vecchio', { text: 'da cancellare' });
    await dst.put('contacts', 'c1', { name: 'Vecchia' });
    const restored = await dst.replaceFromDump(dump);
    expect(restored).toBe(2);
    expect(await dst.get('messages', 'm1')).toEqual({ text: 'ciao', blob: small, nested: { list: [Uint8Array.of(9, 8, 7)] } });
    expect(await dst.get('messages', 'vecchio')).toBeUndefined();
    expect(await dst.get('contacts', 'c1')).toBeUndefined();
    expect(await dst.getBlob('chunks', 'raw')).toEqual(new Uint8Array(0));
    expect(await dst.list('messages')).toHaveLength(1);
    expect(await dst.getChunk('solo-media')).toBeUndefined();

    await dst.replaceFromDump(dump2);
    expect(await dst.get('messages', 'm2')).toEqual({ big });
    expect(await dst.get('messages', 'm1')).toEqual({ text: 'ciao', blob: small, nested: { list: [Uint8Array.of(9, 8, 7)] } });
    expect(await dst.getBlob('chunks', 'raw')).toEqual(new Uint8Array(0));
    expect(await dst.list('messages')).toHaveLength(2);
    expect(await dst.getChunk('solo-media')).toBeUndefined();

    dst.lock();
    await expect(dst.replaceFromDump(dump)).rejects.toThrow();
    await expect(src.replaceFromDump(utf8('non json'))).rejects.toThrow();
    await expect(src.replaceFromDump(utf8(JSON.stringify({ v: 2, rows: [] })))).rejects.toThrow();
    await expect(src.replaceFromDump(utf8(JSON.stringify({ v: 1, rows: [{ t: '', i: 'x', v: 1 }] })))).rejects.toThrow();
    await expect(src.replaceFromDump(utf8(JSON.stringify({ v: 1, rows: 'no' })))).rejects.toThrow();
  });
});

describe('schede: TabChannel', () => {
  it('chi chiede l’account al capo riceve «yielded» se il capo cede, altrimenti «timeout»', async () => {
    const name = `ax-test-tabs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const leader = new TabChannel(name);
    const follower = new TabChannel(name);
    try {
      expect(await follower.requestTake('mario', 80)).toBe('timeout');

      const seen: string[] = [];
      leader.asLeader(async (username) => {
        seen.push(username);
        return username === 'mario';
      });
      expect(await follower.requestTake('mario', 2000)).toBe('yielded');
      expect(seen).toEqual(['mario']);

      expect(await follower.requestTake('luigi', 400)).toBe('timeout');
      expect(seen).toEqual(['mario', 'luigi']);

      leader.asLeader(async () => {
        throw new Error('cedo male');
      });
      expect(await follower.requestTake('mario', 400)).toBe('timeout');

      leader.asLeader(null);
      expect(await follower.requestTake('mario', 150)).toBe('timeout');
    } finally {
      leader.close();
      follower.close();
    }
  });

  it('dopo close le richieste pendenti si chiudono con timeout', async () => {
    const name = `ax-test-tabs-close-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const a = new TabChannel(name);
    const b = new TabChannel(name);
    a.asLeader(async () => true);
    const pending = b.requestTake('mario', 5000);
    b.close();
    expect(await pending).toBe('timeout');
    a.close();
  });
});

describe('motore: pausa e ripresa', () => {
  let server: RunningServer;

  beforeEach(async () => {
    server = await startRealServer();
  });

  afterEach(async () => {
    await server.stop();
  });

  it('in pausa mette in coda senza inviare; dopo la ripresa riprende a inviare e a ricevere', async () => {
    const anna = await makePeer(server, 'anna');
    const bruno = await makePeer(server, 'bruno');
    try {
      await befriend(anna, bruno);
      await anna.m.pause();
      expect(anna.m.status).not.toBe('online');
      await anna.m.sendText(bruno.m.fingerprint, 'scritto mentre ero in pausa');
      await sleep(500);
      expect(await textsIn(bruno, anna.m.fingerprint)).not.toContain('scritto mentre ero in pausa');
      expect(anna.m.pendingOutbox).toBeGreaterThan(0);
      await anna.m.pause();
      await anna.m.resume();
      await waitOnline(anna);
      await waitUntil(async () => (await textsIn(bruno, anna.m.fingerprint)).includes('scritto mentre ero in pausa'), 'messaggio dopo la ripresa', 12000);
      await bruno.m.sendText(anna.m.fingerprint, 'bentornata');
      await waitUntil(async () => (await textsIn(anna, bruno.m.fingerprint)).includes('bentornata'), 'messaggio in arrivo dopo la ripresa', 12000);
      await waitUntil(() => anna.m.pendingOutbox === 0 && bruno.m.pendingOutbox === 0, 'code vuote', 12000);
    } finally {
      anna.m.stop();
      bruno.m.stop();
    }
  });
});

describe('dispositivi: servizio, trasferimento e ruoli', () => {
  let server: RunningServer;
  const running: DeviceService[] = [];
  let counter = 0;
  const uname = () => `utente.${Date.now()}.${counter++}`;
  const LINK_OPTS = { backoffMinMs: 30, backoffMaxMs: 120 };

  beforeEach(async () => {
    server = await startRealServer();
  });

  afterEach(async () => {
    for (const s of running.splice(0)) s.stop();
    await server.stop();
  });

  function vaultAdapter(prefix: string): DeviceVaults {
    const name = (u: string) => `${prefix}@${u}`;
    return {
      create: (u, p) => Vault.create(name(u), p, { argon2: FAST }),
      unlock: (u, p) => Vault.unlock(name(u), p, { argon2: FAST }),
      destroy: (u) => Vault.destroy(name(u)),
    };
  }

  async function setupPrimary(username: string): Promise<{ userId: string; vault: Vault; local: LocalDevice }> {
    const svc = new AccountService({
      serverUrl: server.url,
      argon2: FAST,
      messenger: { tickMs: 40, ackDelayMs: 5, signaling: LINK_OPTS },
    });
    const session = await svc.createStandard({ username, password: PASSWORD, displayName: 'Mario Rossi' });
    const userId = session.userId;
    await session.close();
    const vault = await Vault.unlock(username, PASSWORD, { argon2: FAST });
    const local = newLocalDevice(username, 'primary', { platform: 'Windows', now: 1000 });
    await ensurePrimaryRecord(vault, local, 1000);
    return { userId, vault, local };
  }

  function makePrimary(args: {
    local: LocalDevice;
    username: string;
    userId: string;
    vault: Vault;
    keyStore: ReturnType<typeof memoryKeyValueStore>;
    hooks?: DeviceHooks;
  }): DeviceService {
    const svc = new DeviceService({
      url: server.url,
      local: args.local,
      username: args.username,
      userId: args.userId,
      record: linkedRecordOf(args.local),
      vault: args.vault,
      keyStore: args.keyStore,
      hooks: args.hooks ?? {},
      baseUrl: 'https://app.test/',
      signaling: LINK_OPTS,
    });
    running.push(svc);
    return svc;
  }

  function makeLinked(args: {
    local: LocalDevice;
    vaults: DeviceVaults;
    keyStore: ReturnType<typeof memoryKeyValueStore>;
    hooks?: DeviceHooks;
    resolveUnlockPass?: () => Promise<string | null>;
  }): DeviceService {
    const svc = new DeviceService({
      url: server.url,
      local: args.local,
      username: args.local.username,
      userId: '',
      record: linkedRecordOf(args.local),
      vaults: args.vaults,
      keyStore: args.keyStore,
      ...(args.hooks ? { hooks: args.hooks } : {}),
      ...(args.resolveUnlockPass ? { resolveUnlockPass: args.resolveUnlockPass } : {}),
      signaling: LINK_OPTS,
    });
    running.push(svc);
    return svc;
  }

  it('collega un dispositivo, copia i dati, cambia principale due volte e rimuove il dispositivo offline', async () => {
    const username = uname();
    const { userId, vault, local: pLocal } = await setupPrimary(username);
    const big = bytes(90_000);
    await vault.put('messages', 'big', { text: 'ciao', blob: big });
    await vault.put('contacts', 'anna', { name: 'Anna', keys: [Uint8Array.of(1, 2, 3)] });

    let paused = 0;
    let yielded: string | null = null;
    const pStore = memoryKeyValueStore();
    let primary!: DeviceService;
    primary = makePrimary({
      local: pLocal,
      username,
      userId,
      vault,
      keyStore: pStore,
      hooks: {
        pauseAccount: async () => {
          paused++;
        },
        onYielded: (u) => {
          yielded = u;
          vault.lock();
          primary.stop();
        },
      },
    });
    await primary.start();
    await waitUntil(() => primary.state === 'online', 'principale online');
    expect(primary.list().map((d) => [d.id, d.role])).toEqual([[pLocal.id, 'primary']]);

    const info = primary.beginPairing();
    expect(info).not.toBeNull();
    expect(info!.link).toBe(`https://app.test/#/link/${info!.code}`);
    const offer = decodePairOffer(info!.link);
    expect(offer?.p).toBe(pLocal.id);
    expect(offer?.u).toBe(userId);
    expect(offer?.n).toBe(username);

    const linkedPass = 'pass-locale-casuale-123';
    const lLocal = linkedLocalDevice(offer!, { platform: 'Android', name: 'Pixel di Mario', localPass: linkedPass, now: 2000 });
    const lVaults = vaultAdapter(`l1-${username}`);
    const lStore = memoryKeyValueStore();
    const lEvents: LinkedEvent[] = [];
    const linked = makeLinked({
      local: lLocal,
      vaults: lVaults,
      keyStore: lStore,
      hooks: { onLinked: (e) => lEvents.push(e) },
      resolveUnlockPass: async () => linkedPass,
    });
    await linked.start();
    await waitUntil(() => linked.state === 'online', 'collegato online');

    expect(await linked.pair(info!.link)).toBe('sent');
    await waitUntil(() => primary.pendingRequests().length === 1, 'richiesta di collegamento');
    const req = primary.pendingRequests()[0]!;
    expect(req.device.name).toBe('Pixel di Mario');
    expect(req.device.platform).toBe('Android');
    expect(req.device.id).toBe(lLocal.id);

    const res = await primary.acceptPairing(req.reqId);
    expect(res).toEqual({ ok: true });
    await waitUntil(() => lEvents.some((e) => e.type === 'paired'), 'collegato pronto');
    expect(lEvents.some((e) => e.type === 'pair-receiving')).toBe(true);
    expect(primary.pendingRequests()).toEqual([]);
    expect(primary.list().map((d) => [d.id, d.role])).toEqual([
      [pLocal.id, 'primary'],
      [lLocal.id, 'linked'],
    ]);

    const lv = await lVaults.unlock(username, linkedPass);
    expect(await lv.get('messages', 'big')).toEqual({ text: 'ciao', blob: big });
    expect(await lv.get('contacts', 'anna')).toEqual({ name: 'Anna', keys: [Uint8Array.of(1, 2, 3)] });
    const reg = await lv.list<DeviceRecord>('devices');
    expect(new Map(reg.map((r) => [r.id, r.role])).get(pLocal.id)).toBe('primary');
    expect(new Map(reg.map((r) => [r.id, r.role])).get(lLocal.id)).toBe('linked');
    lv.lock();

    expect(linked.currentLocal.role).toBe('linked');
    expect(linked.currentLocal.username).toBe(username);
    expect(linked.currentLocal.primary?.id).toBe(pLocal.id);
    expect(loadLastDeviceUsername(lStore)).toBe(username);
    expect(loadLocalDevice(lStore, username)?.id).toBe(lLocal.id);
    await waitUntil(() => primary.isOnline(lLocal.id), 'collegato visto online dal principale');

    expect(await primary.promoteDevice('sconosciuto')).toEqual({ ok: false, error: 'missing' });
    expect(await primary.promoteDevice(pLocal.id)).toEqual({ ok: false, error: 'self' });

    const promoted = await primary.promoteDevice(lLocal.id);
    expect(promoted).toEqual({ ok: true });
    expect(paused).toBe(1);
    expect(yielded).toBe(username);
    await waitUntil(() => lEvents.some((e) => e.type === 'promoted'), 'promozione sul collegato');
    const ev = lEvents.find((e) => e.type === 'promoted') as Extract<LinkedEvent, { type: 'promoted' }>;
    expect(ev.username).toBe(username);
    expect(ev.password).toBe(linkedPass);
    expect(lEvents.filter((e) => e.type === 'promote-importing')).toHaveLength(1);

    expect(linked.state).toBe('idle');
    expect(primary.currentLocal.role).toBe('linked');
    expect(primary.currentLocal.primary?.id).toBe(lLocal.id);
    expect(loadLocalDevice(pStore, username)).toMatchObject({ role: 'linked', id: pLocal.id });

    const lv2 = await lVaults.unlock(username, linkedPass);
    const reg2 = new Map((await lv2.list<DeviceRecord>('devices')).map((r) => [r.id, r.role]));
    expect(reg2.get(lLocal.id)).toBe('primary');
    expect(reg2.get(pLocal.id)).toBe('linked');
    expect(await lv2.get('messages', 'big')).toEqual({ text: 'ciao', blob: big });
    lv2.lock();

    const pLinkedLocal = primary.currentLocal;
    const pLinkedVaults: DeviceVaults = {
      create: (u, p) => Vault.create(u, p, { argon2: FAST }),
      unlock: (u, p) => Vault.unlock(u, p, { argon2: FAST }),
      destroy: (u) => Vault.destroy(u),
    };
    const pLinkedEvents: LinkedEvent[] = [];
    const pLinkedStore = memoryKeyValueStore();
    const pLinked = makeLinked({
      local: pLinkedLocal,
      vaults: pLinkedVaults,
      keyStore: pLinkedStore,
      hooks: { onLinked: (e) => pLinkedEvents.push(e) },
      resolveUnlockPass: async () => PASSWORD,
    });

    const newLocal = linked.currentLocal;
    expect(newLocal.role).toBe('primary');
    expect(newLocal.primary).toBeUndefined();
    expect(newLocal.localPass).toBe(linkedPass);
    const nVault = await lVaults.unlock(username, linkedPass);
    let newYielded = 0;
    const nStore = memoryKeyValueStore();
    let newPrimary!: DeviceService;
    newPrimary = makePrimary({
      local: newLocal,
      username,
      userId,
      vault: nVault,
      keyStore: nStore,
      hooks: {
        onYielded: () => {
          newYielded++;
          nVault.lock();
          newPrimary.stop();
        },
      },
    });
    await newPrimary.start();
    await waitUntil(() => newPrimary.state === 'online', 'nuovo principale online');
    expect(newPrimary.list().map((d) => [d.id, d.role])).toEqual([
      [lLocal.id, 'primary'],
      [pLocal.id, 'linked'],
    ]);
    expect(await newPrimary.promoteDevice(pLocal.id)).toEqual({ ok: false, error: 'offline' });

    await pLinked.start();
    await waitUntil(() => pLinked.state === 'online', 'vecchio principale in attesa online');
    await waitUntil(() => newPrimary.isOnline(pLocal.id), 'vecchio principale visto online');

    expect(await newPrimary.renameDevice(pLocal.id, '  PC   di casa  ')).toBe(true);
    expect(newPrimary.list().find((d) => d.id === pLocal.id)?.name).toBe('PC di casa');
    expect(await newPrimary.renameDevice(pLocal.id, '   ')).toBe(false);
    expect(await newPrimary.renameDevice(lLocal.id, 'Pixel nuovo')).toBe(true);
    expect(newPrimary.currentLocal.name).toBe('Pixel nuovo');
    expect(loadLocalDevice(nStore, username)?.name).toBe('Pixel nuovo');
    await waitUntil(() => pLinkedEvents.some((e) => e.type === 'state' && e.state === 'online'), 'eventi del vecchio principale');

    const back = await newPrimary.promoteDevice(pLocal.id);
    expect(back).toEqual({ ok: true });
    expect(newYielded).toBe(1);
    await waitUntil(() => pLinkedEvents.some((e) => e.type === 'promoted'), 'ritorno sul vecchio principale');
    const backEv = pLinkedEvents.find((e) => e.type === 'promoted') as Extract<LinkedEvent, { type: 'promoted' }>;
    expect(backEv.password).toBe(PASSWORD);
    expect(pLinked.currentLocal.role).toBe('primary');
    expect(pLinked.currentLocal.primary).toBeUndefined();
    expect(pLinked.currentLocal.localPass).toBe(PASSWORD);
    expect(newPrimary.currentLocal.role).toBe('linked');
    expect(newPrimary.currentLocal.primary?.id).toBe(pLocal.id);

    expect(newPrimary.state).toBe('idle');
    pLinked.stop();
    const restored = await Vault.unlock(username, PASSWORD, { argon2: FAST });
    const reg3 = new Map((await restored.list<DeviceRecord>('devices')).map((r) => [r.id, r]));
    expect(reg3.get(pLocal.id)?.role).toBe('primary');
    expect(reg3.get(lLocal.id)?.role).toBe('linked');
    expect(reg3.get(lLocal.id)?.name).toBe('Pixel nuovo');
    expect(reg3.get(pLocal.id)?.name).toBe('PC di casa');
    expect(await restored.get('messages', 'big')).toEqual({ text: 'ciao', blob: big });
    expect(await restored.get('contacts', 'anna')).toEqual({ name: 'Anna', keys: [Uint8Array.of(1, 2, 3)] });

    const finalPrimary = makePrimary({
      local: pLinked.currentLocal,
      username,
      userId,
      vault: restored,
      keyStore: memoryKeyValueStore(),
    });
    await finalPrimary.start();
    await waitUntil(() => finalPrimary.state === 'online', 'principale ripristinato online');
    expect(finalPrimary.list().map((d) => [d.id, d.role])).toEqual([
      [pLocal.id, 'primary'],
      [lLocal.id, 'linked'],
    ]);
    expect(finalPrimary.isOnline(lLocal.id)).toBe(false);
    expect(await finalPrimary.revokeDevice(finalPrimary.selfId)).toBe(false);
    expect(await finalPrimary.revokeDevice('sconosciuto')).toBe(false);
    expect(await finalPrimary.revokeDevice(lLocal.id)).toBe(true);
    expect(finalPrimary.list().map((d) => d.id)).toEqual([pLocal.id]);
    restored.lock();
    const after = await Vault.unlock(username, PASSWORD, { argon2: FAST });
    expect((await after.list<DeviceRecord>('devices')).map((r) => r.id)).toEqual([pLocal.id]);
    after.lock();
    expect(await finalPrimary.promoteDevice(lLocal.id)).toEqual({ ok: false, error: 'missing' });
  });

  it('gestisce codici non validi o scaduti, rifiuti, promozione bloccata e revoca con cancellazione', async () => {
    const username = uname();
    const { userId, vault, local: pLocal } = await setupPrimary(username);
    const pStore = memoryKeyValueStore();
    const primary = makePrimary({ local: pLocal, username, userId, vault, keyStore: pStore });
    await primary.start();
    await waitUntil(() => primary.state === 'online', 'principale online');

    const pass = 'pass-locale-casuale-456';
    const lStore = memoryKeyValueStore();
    const lVaults = vaultAdapter(`l2-${username}`);
    const lEvents: LinkedEvent[] = [];
    let unlockPass: string | null = null;

    const fresh = async (): Promise<PairOffer> => {
      const info = primary.beginPairing();
      expect(info).not.toBeNull();
      return decodePairOffer(info!.code)!;
    };

    const first = await fresh();
    const lLocal = linkedLocalDevice(first, { platform: 'Android', name: 'Telefono di prova', localPass: pass, now: 3000 });
    const linked = makeLinked({
      local: lLocal,
      vaults: lVaults,
      keyStore: lStore,
      hooks: { onLinked: (e) => lEvents.push(e) },
      resolveUnlockPass: async () => unlockPass,
    });
    await linked.start();
    await waitUntil(() => linked.state === 'online', 'collegato online');

    expect(await linked.pair('testo qualsiasi che non è un codice')).toBe('invalid');
    expect(await linked.pair(encodePairOffer({ ...first, e: Date.now() - 1000 }))).toBe('invalid');
    expect(await linked.pair(encodePairOffer({ ...first, p: lLocal.id }))).toBe('invalid');

    expect(await linked.pair(encodePairOffer({ ...first, s: b64u(randomBytes(24)) }))).toBe('sent');
    await waitUntil(() => lEvents.some((e) => e.type === 'pair-rejected' && e.reason === 'offer'), 'rifiuto per offerta non valida');
    expect(primary.pendingRequests()).toEqual([]);
    expect(lEvents.some((e) => e.type === 'pair-receiving')).toBe(false);

    expect(await linked.pair(encodePairOffer(first))).toBe('sent');
    await waitUntil(() => primary.pendingRequests().length === 1, 'richiesta di collegamento');
    const req1 = primary.pendingRequests()[0]!;
    await primary.rejectPairing(req1.reqId);
    expect(primary.pendingRequests()).toEqual([]);
    await waitUntil(() => lEvents.filter((e) => e.type === 'pair-rejected').length === 2, 'rifiuto esplicito');
    expect(lEvents.filter((e) => e.type === 'pair-rejected')[1]).toEqual({ type: 'pair-rejected', reason: 'rejected' });
    expect(primary.pendingRequests()).toEqual([]);

    const second = await fresh();
    expect(await linked.pair(encodePairOffer(second))).toBe('sent');
    await waitUntil(() => primary.pendingRequests().length === 1, 'nuova richiesta di collegamento');
    const accepted = await primary.acceptPairing(primary.pendingRequests()[0]!.reqId);
    expect(accepted).toEqual({ ok: true });
    await waitUntil(() => lEvents.some((e) => e.type === 'paired'), 'collegato pronto');
    expect(primary.list().map((d) => [d.id, d.role])).toEqual([
      [pLocal.id, 'primary'],
      [lLocal.id, 'linked'],
    ]);
    await waitUntil(() => primary.isOnline(lLocal.id), 'collegato online per il principale');

    const locked = await primary.promoteDevice(lLocal.id);
    expect(locked).toEqual({ ok: false, error: 'locked' });
    expect(primary.list().map((d) => [d.id, d.role])).toEqual([
      [pLocal.id, 'primary'],
      [lLocal.id, 'linked'],
    ]);
    expect(primary.currentLocal.role).toBe('primary');
    const regBefore = await vault.list<DeviceRecord>('devices');
    expect(new Map(regBefore.map((r) => [r.id, r.role])).get(pLocal.id)).toBe('primary');
    expect(lEvents.some((e) => e.type === 'promoted')).toBe(false);

    unlockPass = pass;
    expect(await primary.revokeDevice(lLocal.id)).toBe(true);
    await waitUntil(() => lEvents.some((e) => e.type === 'revoked'), 'revoca ricevuta dal collegato');
    await waitUntil(() => !primary.isOnline(lLocal.id), 'collegato non più online');
    expect(primary.list().map((d) => d.id)).toEqual([pLocal.id]);
    await expect(lVaults.unlock(username, pass)).rejects.toBeInstanceOf(VaultAuthError);
    expect(loadLocalDevice(lStore, username)).toBeNull();
    expect(loadLastDeviceUsername(lStore)).toBeNull();
    expect(linked.state).toBe('idle');
    await sleep(300);
    expect(lEvents.filter((e) => e.type === 'revoked')).toHaveLength(1);
    expect(lEvents.some((e) => e.type === 'promoted')).toBe(false);
    vault.lock();
  });

  it('senza password per sbloccare il collegato la promozione viene rifiutata e il principale resta al suo posto', async () => {
    const username = uname();
    const { userId, vault, local: pLocal } = await setupPrimary(username);
    let resumed = 0;
    const pStore = memoryKeyValueStore();
    const primary = makePrimary({
      local: pLocal,
      username,
      userId,
      vault,
      keyStore: pStore,
      hooks: {
        resumeAccount: async () => {
          resumed++;
        },
      },
    });
    await primary.start();
    await waitUntil(() => primary.state === 'online', 'principale online');
    const info = primary.beginPairing()!;
    const offer = decodePairOffer(info.code)!;
    const lLocal = linkedLocalDevice(offer, { platform: 'iPhone', name: 'iPhone', localPass: 'pass-iphone', now: 4000 });
    const lVaults = vaultAdapter(`l3-${username}`);
    const lEvents: LinkedEvent[] = [];
    const linked = makeLinked({
      local: lLocal,
      vaults: lVaults,
      keyStore: memoryKeyValueStore(),
      hooks: { onLinked: (e) => lEvents.push(e) },
      resolveUnlockPass: async () => null,
    });
    await linked.start();
    await waitUntil(() => linked.state === 'online', 'collegato online');
    expect(await linked.pair(info.code)).toBe('sent');
    await waitUntil(() => primary.pendingRequests().length === 1, 'richiesta');
    expect(await primary.acceptPairing(primary.pendingRequests()[0]!.reqId)).toEqual({ ok: true });
    await waitUntil(() => lEvents.some((e) => e.type === 'paired'), 'collegato pronto');
    await waitUntil(() => primary.isOnline(lLocal.id), 'collegato online per il principale');

    const res = await primary.promoteDevice(lLocal.id);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('locked');
    expect(resumed).toBe(0);
    expect(lEvents.some((e) => e.type === 'promoted')).toBe(false);
    expect(linked.currentLocal.role).toBe('linked');
    expect(primary.currentLocal.role).toBe('primary');
    expect(primary.list().map((d) => [d.id, d.role])).toEqual([
      [pLocal.id, 'primary'],
      [lLocal.id, 'linked'],
    ]);
    expect(loadLocalDevice(pStore, username)).toBeNull();

    const reg = new Map((await vault.list<DeviceRecord>('devices')).map((r) => [r.id, r.role]));
    expect(reg.get(pLocal.id)).toBe('primary');
    expect(reg.get(lLocal.id)).toBe('linked');
    vault.lock();
  });
});
