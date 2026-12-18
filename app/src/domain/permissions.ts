/**
 * Regole dei livelli di relazione. Pure, senza stato: le usano sia la ricezione
 * (che SCARTA ciò che non è permesso) sia l'interfaccia (che disabilita i pulsanti).
 *
 * Principio: l'applicazione avviene in RICEZIONE, a opera di chi riceve. Un client
 * modificato può inviare ciò che vuole, ma il destinatario lo butta via. La UI di
 * chi invia usa `levelTheyGive` solo per non offrire azioni destinate a fallire.
 */

import type { Kind, Level } from './types.js';

export type Capability =
  | 'text'
  | 'profileImages'
  | 'media' // immagini compresse, note vocali, brevi video
  | 'voiceCall'
  | 'files'; // file e documenti non compressi

const RANK: Record<Level, number> = { unknown: 0, friend: 1, trusted: 2 };

const REQUIRED: Record<Capability, Level> = {
  text: 'unknown',
  profileImages: 'friend',
  media: 'friend',
  voiceCall: 'friend',
  files: 'trusted',
};

/**
 * Gli ospiti sono solo testo, in entrambe le direzioni, qualunque sia il livello.
 * Vale anche se è chi riceve a essere un ospite (un ospite non riceve media).
 */
export function allowed(capability: Capability, level: Level, peerKind: Kind, selfKind: Kind): boolean {
  if (capability === 'text') return true;
  if (peerKind === 'guest' || selfKind === 'guest') return false;
  return RANK[level] >= RANK[REQUIRED[capability]];
}

/** Il livello minimo che sblocca una capacità, per spiegarlo all'utente. */
export function requiredLevel(capability: Capability): Level {
  return REQUIRED[capability];
}

/** Il livello "Amico Fidato" richiede di aver verificato il numero di sicurezza. */
export function canSetLevel(level: Level, verified: boolean, peerKind: Kind): { ok: boolean; reason?: string } {
  if (peerKind === 'guest' && level !== 'unknown') {
    return { ok: false, reason: 'Gli ospiti restano sempre al livello Sconosciuto (solo testo).' };
  }
  if (level === 'trusted' && !verified) {
    return { ok: false, reason: 'Per l\'Amico Fidato confronta prima il numero di sicurezza.' };
  }
  return { ok: true };
}

/** Policy ICE: a chi non è un Amico Fidato si nasconde l'IP passando solo dal relay TURN. */
export function iceTransportPolicy(level: Level): 'relay' | 'all' {
  return level === 'trusted' ? 'all' : 'relay';
}
