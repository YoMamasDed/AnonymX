import { decodeUserId, encodeUserId } from './identity.js';

const ID_IN_TEXT = /[A-Z2-7][A-Z2-7-]{56,}[A-Z2-7]/gi;

export function parseInviteId(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const direct = decodeUserId(trimmed);
  if (direct) return encodeUserId(direct.publicKey);
  for (const candidate of trimmed.match(ID_IN_TEXT) ?? []) {
    const decoded = decodeUserId(candidate);
    if (decoded) return encodeUserId(decoded.publicKey);
  }
  return null;
}

export function inviteLink(baseUrl: string, userId: string): string {
  const base = baseUrl.replace(/[?#].*$/, '');
  return `${base}#/add/${userId}`;
}
