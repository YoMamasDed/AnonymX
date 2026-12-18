/**
 * "Sealed sender": la busta che il server inoltra.
 *
 * Il server deve sapere A CHI consegnare (campo `to` del frame RELAY) ma non DA
 * CHI: il mittente sta dentro la busta, cifrato per il destinatario. La busta è
 * una cifratura ibrida a chiave effimera:
 *
 *   payload = ver(1) ‖ ephPub(32) ‖ nonce(12) ‖ AES-256-GCM(padded inner)
 *   chiave  = HKDF(X25519(ephSecret, destinatarioMontgomery), salt = ephPub ‖ destPub)
 *
 * La chiave pubblica del destinatario è la sua chiave Ed25519 di rete, convertita
 * in Montgomery: così basta l'ID utente per cifrare, senza scambi preliminari.
 *
 * COSA NON FA: non autentica il mittente. Chiunque conosca la chiave pubblica del
 * destinatario può costruire una busta con scritto dentro un mittente qualunque.
 * L'autenticità viene dal contenuto interno: la firma Ed25519 di una richiesta
 * oppure il MAC del Double Ratchet. Una busta il cui interno non si autentica è scartata.
 *
 * Il contenuto è riempito (padding) a multipli di 256 byte, così la lunghezza
 * osservabile dal server non rivela la lunghezza del messaggio al byte.
 */

import { ed25519, x25519 } from '@noble/curves/ed25519.js';

import { bs, concat, randomBytes, readU32, u32be, utf8, type Bytes } from './bytes.js';
import { hkdf } from './kdf.js';

export const SEAL_VERSION = 1;
const INFO = utf8('ANONYMX-SEAL-v1');
const HEADER_LEN = 1 + 32 + 12;
const TAG_LEN = 16;
export const PAD_BLOCK = 256;
/** Il server accetta al massimo 64 KiB di payload; lasciamo margine per base64 e intestazioni. */
export const MAX_INNER_BYTES = 48 * 1024;

export function pad(data: Uint8Array): Bytes {
  const body = 4 + data.length;
  const total = Math.ceil(body / PAD_BLOCK) * PAD_BLOCK;
  const out = new Uint8Array(total);
  out.set(u32be(data.length), 0);
  out.set(data, 4);
  return out;
}

export function unpad(padded: Uint8Array): Bytes | null {
  if (padded.length < 4 || padded.length % PAD_BLOCK !== 0) return null;
  const len = readU32(padded, 0);
  if (len > padded.length - 4) return null;
  // Il riempimento deve essere zero: una forma sola per ogni messaggio.
  for (let i = 4 + len; i < padded.length; i++) if (padded[i] !== 0) return null;
  return bs(padded.slice(4, 4 + len));
}

async function aesKey(raw: Bytes, usage: KeyUsage): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [usage]);
}

function sealKey(shared: Uint8Array, ephPub: Uint8Array, recipientMont: Uint8Array): Bytes {
  return hkdf(shared, concat(ephPub, recipientMont), INFO, 32);
}

/** Cifra `inner` per il destinatario identificato dalla sua chiave Ed25519 pubblica. */
export async function seal(recipientEdPublicKey: Uint8Array, inner: Uint8Array): Promise<Bytes> {
  if (inner.length > MAX_INNER_BYTES) throw new RangeError('messaggio troppo grande per una busta');
  const recipientMont = bs(ed25519.utils.toMontgomery(recipientEdPublicKey));
  const eph = x25519.keygen();
  const shared = x25519.getSharedSecret(eph.secretKey, recipientMont);
  const key = sealKey(shared, eph.publicKey, recipientMont);
  const nonce = randomBytes(12);
  const aad = concat(Uint8Array.of(SEAL_VERSION), eph.publicKey, recipientMont);
  const ct = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
      await aesKey(key, 'encrypt'),
      pad(inner),
    ),
  );
  eph.secretKey.fill(0);
  shared.fill(0);
  key.fill(0);
  return concat(Uint8Array.of(SEAL_VERSION), eph.publicKey, nonce, ct);
}

/** Apre una busta con il seme Ed25519 del destinatario. Ritorna null se non è per lui o è alterata. */
export async function open(recipientEdSeed: Uint8Array, input: Uint8Array): Promise<Bytes | null> {
  const payload = bs(input);
  if (payload.length < HEADER_LEN + PAD_BLOCK + TAG_LEN) return null;
  if (payload[0] !== SEAL_VERSION) return null;
  const ephPub = payload.subarray(1, 33);
  const nonce = payload.subarray(33, 45);
  const ct = payload.subarray(45);
  try {
    const secret = bs(ed25519.utils.toMontgomerySecret(recipientEdSeed));
    const recipientMont = bs(x25519.getPublicKey(secret));
    const shared = x25519.getSharedSecret(secret, ephPub);
    const key = sealKey(shared, ephPub, recipientMont);
    const aad = concat(Uint8Array.of(SEAL_VERSION), ephPub, recipientMont);
    const plain = new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
        await aesKey(key, 'decrypt'),
        ct,
      ),
    );
    secret.fill(0);
    shared.fill(0);
    key.fill(0);
    return unpad(plain);
  } catch {
    return null;
  }
}
