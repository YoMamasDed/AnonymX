/**
 * Sostituto di `msrcrypto` (una libreria crittografica da 270 KB inclusa nel port
 * Signal solo per il generatore di "fingerprint" della libreria, che qui NON
 * usiamo: il numero di sicurezza lo calcola `core/identity.ts`).
 * Se qualcuno lo chiamasse comunque, fallisce in modo esplicito.
 */
const unavailable = (): never => {
  throw new Error('msrcrypto non è incluso in questa build');
};

export const subtle = { digest: unavailable };
export default { subtle };
