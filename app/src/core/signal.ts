/**
 * Protocollo Signal (X3DH + Double Ratchet) sopra l'archivio dell'app.
 *
 * Due decisioni di progetto:
 *
 * 1. TRANSAZIONALITÀ. La libreria scrive lo stato della sessione a ogni
 *    operazione. Se l'app si chiudesse tra "ho decifrato" e "ho salvato il
 *    messaggio", la chiave di messaggio sarebbe consumata e il messaggio perso.
 *    Perciò ogni operazione Signal gira dentro `transaction()`: le scritture sono
 *    raccolte in un overlay in memoria e vengono confermate INSIEME alle scritture
 *    dell'app (messaggio, coda, contatto) in un unico `batch` atomico. Se qualcosa
 *    fallisce, non cambia nulla — nemmeno il ratchet. Le transazioni sono
 *    serializzate (un mutex globale): i messaggi sono pochi e la decifratura costa
 *    pochi millisecondi.
 *
 * 2. FIDUCIA ESPLICITA. Le chiavi d'identità Signal dei contatti non si accettano
 *    mai "al primo contatto" dentro la libreria: vengono registrate PRIMA
 *    (`expectIdentity`) a partire da una firma Ed25519 già verificata, e
 *    `isTrustedIdentity` rifiuta tutto ciò che non coincide. Una chiave cambiata
 *    non viene accettata in silenzio.
 *
 * La libreria è il port TypeScript non ufficiale e non sottoposto ad audit: questo
 * modulo è l'unico punto che la tocca, così da poterla sostituire.
 */

import { x25519 } from '@noble/curves/ed25519.js';

import { bs, concat, ctEqual, fromArrayBuffer, randomInt, toArrayBuffer, u32be, type Bytes } from './bytes.js';
import { Mutex } from './mutex.js';
import {
  KeyHelper,
  PreKeyWhisperMessage,
  SessionBuilder,
  SessionCipher,
  SignalProtocolAddress,
  type DeviceType,
  type KeyPairType,
  type StorageType,
} from './signal-lib.js';
import type { Storage, VaultOp } from './storage.js';

const TABLE = 'signal';
const DEVICE_ID = 1;

/** Tipi dei messaggi cifrati dalla libreria. */
export const SIGNAL_WHISPER = 1;
export const SIGNAL_PREKEY = 3;
export type SignalMessageType = typeof SIGNAL_WHISPER | typeof SIGNAL_PREKEY;

export interface WireBundle {
  regId: number;
  /** Chiave d'identità Signal: 0x05 ‖ Curve25519 pubblica (33 byte). */
  ik: Bytes;
  spk: { id: number; pub: Bytes; sig: Bytes };
  pk: { id: number; pub: Bytes };
}

export interface Ciphertext {
  type: SignalMessageType;
  body: Bytes;
}

interface StoredPair {
  pub: Uint8Array;
  priv: Uint8Array;
}

interface StoredIdentity extends StoredPair {
  regId: number;
}

function nameOf(address: string): string {
  const i = address.lastIndexOf('.');
  return i < 0 ? address : address.slice(0, i);
}

function toLibPair(p: StoredPair): KeyPairType {
  return { pubKey: toArrayBuffer(p.pub), privKey: toArrayBuffer(p.priv) };
}

function fromLibPair(p: KeyPairType): StoredPair {
  return { pub: fromArrayBuffer(p.pubKey), priv: fromArrayBuffer(p.privKey) };
}

function binToBytes(s: string): Bytes {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ───────────────────────────────── Bundle ─────────────────────────────────

const isCurvePub = (b: Uint8Array) => b.length === 33 && b[0] === 0x05;

/** Controllo di forma di un bundle ricevuto dalla rete (la firma la verifica la libreria). */
export function isWellFormedBundle(b: WireBundle): boolean {
  return (
    Number.isInteger(b.regId) && b.regId >= 0 && b.regId <= 0xffffffff &&
    isCurvePub(b.ik) &&
    Number.isInteger(b.spk.id) && b.spk.id >= 0 && b.spk.id <= 0xffffffff &&
    isCurvePub(b.spk.pub) && b.spk.sig.length === 64 &&
    Number.isInteger(b.pk.id) && b.pk.id >= 0 && b.pk.id <= 0xffffffff &&
    isCurvePub(b.pk.pub)
  );
}

/** Serializzazione canonica, usata per firmare la richiesta di contatto. */
export function serializeBundle(b: WireBundle): Bytes {
  return concat(u32be(b.regId), b.ik, u32be(b.spk.id), b.spk.pub, b.spk.sig, u32be(b.pk.id), b.pk.pub);
}

function toDevice(b: WireBundle): DeviceType {
  return {
    registrationId: b.regId,
    identityKey: toArrayBuffer(b.ik),
    signedPreKey: { keyId: b.spk.id, publicKey: toArrayBuffer(b.spk.pub), signature: toArrayBuffer(b.spk.sig) },
    preKey: { keyId: b.pk.id, publicKey: toArrayBuffer(b.pk.pub) },
  };
}

// ───────────────────────────────── Store ─────────────────────────────────

type OverlayEntry = { v: unknown } | { deleted: true };

class SignalStore implements StorageType {
  private overlay: Map<string, OverlayEntry> | null = null;

  constructor(private readonly base: Storage) {}

  begin(): void {
    this.overlay = new Map();
  }

  /** Chiude la transazione e restituisce le scritture accumulate. */
  end(): VaultOp[] {
    const ops: VaultOp[] = [];
    for (const [id, e] of this.overlay ?? []) {
      ops.push('deleted' in e ? { table: TABLE, id, delete: true } : { table: TABLE, id, value: e.v });
    }
    this.overlay = null;
    return ops;
  }

  discard(): void {
    this.overlay = null;
  }

  async read<T>(id: string): Promise<T | undefined> {
    const e = this.overlay?.get(id);
    if (e) return 'deleted' in e ? undefined : (structuredClone(e.v) as T);
    return this.base.get<T>(TABLE, id);
  }

  async write(id: string, value: unknown): Promise<void> {
    if (this.overlay) this.overlay.set(id, { v: structuredClone(value) });
    else await this.base.put(TABLE, id, value);
  }

  async remove(id: string): Promise<void> {
    if (this.overlay) this.overlay.set(id, { deleted: true });
    else await this.base.delete(TABLE, id);
  }

  // ── StorageType ──

  async getIdentityKeyPair(): Promise<KeyPairType | undefined> {
    const id = await this.read<StoredIdentity>('identity');
    return id ? toLibPair(id) : undefined;
  }

  async getLocalRegistrationId(): Promise<number | undefined> {
    return (await this.read<StoredIdentity>('identity'))?.regId;
  }

  /** Strettamente: un'identità non registrata in anticipo NON è fidata. */
  async isTrustedIdentity(identifier: string, identityKey: ArrayBuffer): Promise<boolean> {
    const known = await this.read<{ key: Uint8Array }>(`trusted:${nameOf(identifier)}`);
    if (!known) return false;
    return ctEqual(known.key, new Uint8Array(identityKey));
  }

  /**
   * Il port Signal ha un difetto: in `processV3` chiama `isTrustedIdentity` senza
   * `await`, quindi riceve una Promise (sempre "vera") e non rifiuta mai
   * un'identità diversa da quella attesa. Poi chiama QUESTO metodo. Lo rendiamo
   * severo: una chiave non registrata in anticipo, o diversa da quella registrata,
   * interrompe l'operazione prima che la sessione venga salvata. `SignalTx.decrypt`
   * esegue inoltre un controllo preventivo sul messaggio, vedi più sotto.
   */
  async saveIdentity(encodedAddress: string, publicKey: ArrayBuffer): Promise<boolean> {
    const known = await this.read<{ key: Uint8Array }>(`trusted:${nameOf(encodedAddress)}`);
    if (!known) throw new Error('identità Signal non registrata in anticipo');
    if (!ctEqual(known.key, new Uint8Array(publicKey))) throw new Error("chiave d'identità Signal cambiata");
    return false;
  }

  async loadPreKey(keyId: string | number): Promise<KeyPairType | undefined> {
    const p = await this.read<StoredPair>(`pk:${keyId}`);
    return p ? toLibPair(p) : undefined;
  }

  async storePreKey(keyId: string | number, keyPair: KeyPairType): Promise<void> {
    await this.write(`pk:${keyId}`, fromLibPair(keyPair));
  }

  async removePreKey(keyId: string | number): Promise<void> {
    await this.remove(`pk:${keyId}`);
  }

  async loadSignedPreKey(keyId: string | number): Promise<KeyPairType | undefined> {
    const p = await this.read<StoredPair>(`spk:${keyId}`);
    return p ? toLibPair(p) : undefined;
  }

  async storeSignedPreKey(keyId: string | number, keyPair: KeyPairType): Promise<void> {
    await this.write(`spk:${keyId}`, fromLibPair(keyPair));
  }

  async removeSignedPreKey(keyId: string | number): Promise<void> {
    await this.remove(`spk:${keyId}`);
  }

  async loadSession(encodedAddress: string): Promise<string | undefined> {
    return (await this.read<{ record: string }>(`sess:${nameOf(encodedAddress)}`))?.record;
  }

  async storeSession(encodedAddress: string, record: string): Promise<void> {
    await this.write(`sess:${nameOf(encodedAddress)}`, { record });
  }
}

// ───────────────────────────────── Core ─────────────────────────────────

export interface SignalInfo {
  /** Chiave d'identità Signal pubblica (33 byte). */
  identityKey: Bytes;
  registrationId: number;
}

export interface TxResult<T> {
  result: T;
  /** Scritture dell'applicazione da confermare insieme allo stato Signal. */
  ops?: VaultOp[];
}

/** Operazioni disponibili dentro una transazione. */
export class SignalTx {
  constructor(private readonly store: SignalStore) {}

  private address(contactId: string): InstanceType<typeof SignalProtocolAddress> {
    return new SignalProtocolAddress(contactId, DEVICE_ID);
  }

  /** Registra la chiave d'identità attesa di un contatto (già autenticata da una firma Ed25519). */
  async expectIdentity(contactId: string, identityKey: Uint8Array): Promise<void> {
    const known = await this.store.read<{ key: Uint8Array }>(`trusted:${contactId}`);
    if (known && !ctEqual(known.key, identityKey)) throw new Error('chiave d\'identità Signal diversa da quella nota');
    if (!known) await this.store.write(`trusted:${contactId}`, { key: bs(Uint8Array.from(identityKey)) });
  }

  async knownIdentity(contactId: string): Promise<Bytes | undefined> {
    const known = await this.store.read<{ key: Uint8Array }>(`trusted:${contactId}`);
    return known ? bs(Uint8Array.from(known.key)) : undefined;
  }

  /** Genera e conserva una nuova coppia (prekey firmata + prekey monouso); ritorna la parte pubblica. */
  async createBundle(): Promise<{ bundle: WireBundle; spkId: number; pkId: number }> {
    const identity = await this.store.read<StoredIdentity>('identity');
    if (!identity) throw new Error('identità Signal non inizializzata');
    const spkId = randomInt(0x7fffffff);
    const pkId = randomInt(0x7fffffff);
    const spk = await KeyHelper.generateSignedPreKey(toLibPair(identity), spkId);
    const pk = await KeyHelper.generatePreKey(pkId);
    await this.store.storeSignedPreKey(spkId, spk.keyPair);
    await this.store.storePreKey(pkId, pk.keyPair);
    return {
      spkId,
      pkId,
      bundle: {
        regId: identity.regId,
        ik: bs(Uint8Array.from(identity.pub)),
        spk: { id: spkId, pub: fromArrayBuffer(spk.keyPair.pubKey), sig: fromArrayBuffer(spk.signature) },
        pk: { id: pkId, pub: fromArrayBuffer(pk.keyPair.pubKey) },
      },
    };
  }

  /** Elimina le chiavi private di un bundle (dopo l'uso o alla scadenza): forward secrecy dell'handshake. */
  async discardBundle(spkId: number, pkId: number): Promise<void> {
    await this.store.removeSignedPreKey(spkId);
    await this.store.removePreKey(pkId);
  }

  /** Avvia una sessione verso `contactId` con il suo bundle (chi accetta una richiesta fa questo). */
  async startSession(contactId: string, bundle: WireBundle): Promise<void> {
    if (!isWellFormedBundle(bundle)) throw new Error('bundle malformato');
    await this.expectIdentity(contactId, bundle.ik);
    await new SessionBuilder(this.store, this.address(contactId)).processPreKey(toDevice(bundle));
  }

  async hasSession(contactId: string): Promise<boolean> {
    return (await this.store.loadSession(`${contactId}.${DEVICE_ID}`)) !== undefined;
  }

  async removeSession(contactId: string): Promise<void> {
    await this.store.remove(`sess:${contactId}`);
  }

  async encrypt(contactId: string, plaintext: Uint8Array): Promise<Ciphertext> {
    const cipher = new SessionCipher(this.store, this.address(contactId));
    const msg = await cipher.encrypt(toArrayBuffer(plaintext));
    if (msg.body === undefined || (msg.type !== SIGNAL_WHISPER && msg.type !== SIGNAL_PREKEY)) {
      throw new Error('cifratura Signal: risposta inattesa');
    }
    return { type: msg.type, body: binToBytes(msg.body) };
  }

  async decrypt(contactId: string, type: number, body: Uint8Array): Promise<Bytes> {
    const cipher = new SessionCipher(this.store, this.address(contactId));
    const buf = toArrayBuffer(body);
    if (type === SIGNAL_PREKEY) {
      // Controllo preventivo (difesa in profondità, e prima di spendere calcolo in X3DH):
      // la chiave d'identità dichiarata nel messaggio deve essere quella registrata.
      const expected = await this.store.read<{ key: Uint8Array }>(`trusted:${contactId}`);
      let claimed: Uint8Array;
      try {
        claimed = PreKeyWhisperMessage.decode(body.subarray(1)).identityKey;
      } catch {
        throw new Error('messaggio iniziale Signal malformato');
      }
      if (!expected || !ctEqual(expected.key, claimed)) throw new Error('identità Signal inattesa nel messaggio iniziale');
      return fromArrayBuffer(await cipher.decryptPreKeyWhisperMessage(buf));
    }
    if (type === SIGNAL_WHISPER) return fromArrayBuffer(await cipher.decryptWhisperMessage(buf));
    throw new Error('tipo di messaggio Signal sconosciuto');
  }
}

export class SignalCore {
  private readonly store: SignalStore;
  private readonly queue = new Mutex();
  private info: SignalInfo | null = null;

  constructor(private readonly storage: Storage) {
    this.store = new SignalStore(storage);
  }

  get identityKey(): Bytes {
    if (!this.info) throw new Error('SignalCore non inizializzato');
    return this.info.identityKey;
  }

  /**
   * Crea l'identità Signal se manca. Per gli ospiti si passa `identityPrivateKey`
   * (derivata dal token) così l'identità è la stessa a ogni ingresso.
   */
  async init(options: { identityPrivateKey?: Uint8Array } = {}): Promise<SignalInfo> {
    let stored = await this.store.read<StoredIdentity>('identity');
    if (stored && options.identityPrivateKey) {
      // Con un'identità derivata da token, quella salvata deve coincidere.
      const expected = this.pairFromPrivate(options.identityPrivateKey);
      if (!ctEqual(expected.pub, stored.pub)) stored = undefined;
    }
    if (!stored) {
      const pair = options.identityPrivateKey
        ? this.pairFromPrivate(options.identityPrivateKey)
        : fromLibPair(await KeyHelper.generateIdentityKeyPair());
      stored = { ...pair, regId: KeyHelper.generateRegistrationId() };
      await this.store.write('identity', stored);
    }
    this.info = { identityKey: bs(Uint8Array.from(stored.pub)), registrationId: stored.regId };
    return this.info;
  }

  private pairFromPrivate(priv: Uint8Array): StoredPair {
    if (priv.length !== 32) throw new Error('chiave privata Signal di lunghezza errata');
    const clamped = bs(Uint8Array.from(priv));
    clamped[0]! &= 248;
    clamped[31]! &= 127;
    clamped[31]! |= 64;
    const pub = concat(Uint8Array.of(0x05), x25519.getPublicKey(clamped));
    return { pub, priv: clamped };
  }

  /**
   * Esegue `fn` in una transazione: stato Signal e scritture dell'app vengono
   * confermati insieme, oppure niente. Le transazioni sono serializzate.
   */
  transaction<T>(fn: (tx: SignalTx) => Promise<TxResult<T>>): Promise<T> {
    return this.queue.run(async () => {
      this.store.begin();
      try {
        const { result, ops = [] } = await fn(new SignalTx(this.store));
        const signalOps = this.store.end();
        await this.storage.batch([...signalOps, ...ops]);
        return result;
      } catch (e) {
        this.store.discard();
        throw e;
      }
    });
  }

  /** Lettura fuori transazione (UI): c'è una sessione con questo contatto? */
  async hasSession(contactId: string): Promise<boolean> {
    return this.queue.run(async () => (await this.store.loadSession(`${contactId}.${DEVICE_ID}`)) !== undefined);
  }

  async knownIdentity(contactId: string): Promise<Bytes | undefined> {
    return this.queue.run(async () => {
      const known = await this.store.read<{ key: Uint8Array }>(`trusted:${contactId}`);
      return known ? bs(Uint8Array.from(known.key)) : undefined;
    });
  }
}
