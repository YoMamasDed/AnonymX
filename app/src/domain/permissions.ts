import type { Kind, Level } from './types.js';

export type Capability =
  | 'text'
  | 'profileImages'
 | 'media'
  | 'voiceCall'
 | 'files';

const RANK: Record<Level, number> = { unknown: 0, friend: 1, trusted: 2 };

export function levelRank(level: Level): number {
  return RANK[level];
}

const REQUIRED: Record<Capability, Level> = {
  text: 'unknown',
  profileImages: 'friend',
  media: 'friend',
  voiceCall: 'friend',
  files: 'trusted',
};

export function allowed(capability: Capability, level: Level, peerKind: Kind, selfKind: Kind): boolean {
  if (capability === 'text') return true;
  if (peerKind === 'guest' || selfKind === 'guest') return false;
  return RANK[level] >= RANK[REQUIRED[capability]];
}

export function requiredLevel(capability: Capability): Level {
  return REQUIRED[capability];
}

export function canSetLevel(level: Level, verified: boolean, peerKind: Kind): { ok: boolean; reason?: string } {
  if (peerKind === 'guest' && level !== 'unknown') {
    return { ok: false, reason: 'Gli ospiti restano sempre al livello Sconosciuto (solo testo).' };
  }
  if (level === 'trusted' && !verified) {
    return { ok: false, reason: 'Per l\'Amico Fidato confronta prima il numero di sicurezza.' };
  }
  return { ok: true };
}

export function iceTransportPolicy(level: Level): 'relay' | 'all' {
  return level === 'trusted' ? 'all' : 'relay';
}
