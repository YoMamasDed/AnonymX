/**
 * Account ospite.
 *
 * Un ospite non ha password né archivio: ha un TOKEN di 75 caratteri
 * alfanumerici (~446 bit di entropia). Dal token si derivano, in modo
 * deterministico, le due identità (rete Ed25519 e Signal Curve25519) e il nome.
 * Rientrando con lo stesso token si riappare con lo stesso fingerprint; senza
 * token non c'è modo di recuperare nulla. Tutto lo stato vive solo in RAM.
 *
 * Nessuna stretching del token (Argon2): con 446 bit di entropia non serve, e un
 * ospite deve poter entrare subito.
 */

import { b64u, bs, randomInt, utf8, type Bytes } from './bytes.js';
import { fingerprintBytes, identityFromSeed, type Identity } from './identity.js';
import { hkdf } from './kdf.js';

export const GUEST_TOKEN_LENGTH = 75;
const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function generateGuestToken(): string {
  let token = '';
  for (let i = 0; i < GUEST_TOKEN_LENGTH; i++) token += BASE62[randomInt(BASE62.length)];
  return token;
}

/**
 * Accetta il token come l'utente lo incolla: con spazi, a capo o trattini di
 * formattazione. Ritorna null se non è un token ben formato.
 */
export function normalizeGuestToken(input: string): string | null {
  const cleaned = input.replace(/[\s-]/g, '');
  return new RegExp(`^[A-Za-z0-9]{${GUEST_TOKEN_LENGTH}}$`).test(cleaned) ? cleaned : null;
}

/** Gruppi da 5 separati da trattini: più facile da trascrivere, riconoscibile da `normalizeGuestToken`. */
export function formatGuestToken(token: string): string {
  return token.match(/.{1,5}/g)!.join('-');
}

const ADJECTIVES = [
  'Sneaky', 'Brave', 'Silent', 'Swift', 'Clever', 'Mighty', 'Gentle', 'Fuzzy',
  'Cosmic', 'Shadow', 'Crimson', 'Golden', 'Lucky', 'Wild', 'Quiet', 'Bold',
  'Frosty', 'Misty', 'Sunny', 'Stormy', 'Dusty', 'Rusty', 'Velvet', 'Silver',
  'Amber', 'Jade', 'Ivory', 'Onyx', 'Cobalt', 'Scarlet', 'Hidden', 'Nimble',
  'Curious', 'Humble', 'Jolly', 'Lazy', 'Proud', 'Sleepy', 'Witty', 'Zesty',
  'Electric', 'Lunar', 'Solar', 'Arctic', 'Ember', 'Echo', 'Phantom', 'Rapid',
  'Steady', 'Tiny', 'Giant', 'Ancient', 'Pixel', 'Neon', 'Dizzy', 'Calm',
  'Feral', 'Gloomy', 'Hasty', 'Icy', 'Keen', 'Moody', 'Plucky', 'Spry',
] as const;

const ANIMALS = [
  'Mouse', 'Fox', 'Owl', 'Wolf', 'Otter', 'Falcon', 'Panda', 'Lynx',
  'Tiger', 'Raven', 'Badger', 'Heron', 'Gecko', 'Moose', 'Bison', 'Koala',
  'Lemur', 'Marten', 'Newt', 'Ocelot', 'Parrot', 'Quail', 'Robin', 'Seal',
  'Toad', 'Viper', 'Walrus', 'Yak', 'Zebra', 'Crane', 'Dingo', 'Eagle',
  'Finch', 'Goat', 'Hare', 'Ibis', 'Jackal', 'Kiwi', 'Llama', 'Mole',
  'Narwhal', 'Orca', 'Puffin', 'Rabbit', 'Shrew', 'Turtle', 'Urchin', 'Vole',
  'Wombat', 'Bat', 'Bear', 'Crow', 'Deer', 'Elk', 'Frog', 'Gull',
  'Hawk', 'Iguana', 'Jay', 'Kite', 'Lark', 'Moth', 'Newt', 'Pika',
] as const;

/**
 * Nome deterministico derivato dal fingerprint, forma `AggettivoAnimale0000`.
 * Chi riceve una richiesta da un ospite ricalcola il nome dal fingerprint: un
 * ospite non può quindi spacciarsi per un altro nome.
 */
export function guestNameFromFingerprint(fingerprint: string): string {
  const h = hkdf(utf8(fingerprint), utf8('ANONYMX-GUESTNAME-v1'), utf8('name'), 8);
  const adjective = ADJECTIVES[((h[0]! << 8) | h[1]!) % ADJECTIVES.length]!;
  const animal = ANIMALS[((h[2]! << 8) | h[3]!) % ANIMALS.length]!;
  const digits = (((h[4]! << 24) | (h[5]! << 16) | (h[6]! << 8) | h[7]!) >>> 0) % 10000;
  return `${adjective}${animal}${String(digits).padStart(4, '0')}`;
}

export function isGuestNameFor(name: string, fingerprint: string): boolean {
  return name === guestNameFromFingerprint(fingerprint);
}

export interface GuestMaterial {
  identity: Identity;
  /** Scalare X25519 (32 byte, già "clampato") per la chiave d'identità Signal. */
  signalPrivateKey: Bytes;
  name: string;
}

/** Imposta i bit di un scalare X25519 come richiede RFC 7748 (idempotente). */
export function clampScalar(scalar: Uint8Array): Bytes {
  const out = bs(Uint8Array.from(scalar));
  out[0]! &= 248;
  out[31]! &= 127;
  out[31]! |= 64;
  return out;
}

const SALT = utf8('ANONYMX-GUEST-v1');

export function guestMaterial(token: string): GuestMaterial {
  const normalized = normalizeGuestToken(token);
  if (normalized === null) throw new Error('token ospite non valido');
  const ikm = utf8(normalized);
  const identity = identityFromSeed(hkdf(ikm, SALT, utf8('network-identity/ed25519'), 32));
  const signalPrivateKey = clampScalar(hkdf(ikm, SALT, utf8('signal-identity/x25519'), 32));
  ikm.fill(0);
  return { identity, signalPrivateKey, name: guestNameFromFingerprint(identity.fingerprint) };
}

/** Utile nei test e nella diagnostica: due token diversi non devono mai collidere sul fingerprint. */
export function guestFingerprintDigest(token: string): string {
  return b64u(fingerprintBytes(guestMaterial(token).identity.publicKey));
}
