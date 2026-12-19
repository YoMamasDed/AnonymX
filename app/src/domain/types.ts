export type Kind = 'standard' | 'guest';

export type Level = 'unknown' | 'friend' | 'trusted';
export const LEVELS: readonly Level[] = ['unknown', 'friend', 'trusted'];
export const LEVEL_LABEL: Record<Level, string> = {
  unknown: 'Sconosciuto',
  friend: 'Amico',
  trusted: 'Amico Fidato',
};

export function isLevel(v: unknown): v is Level {
  return v === 'unknown' || v === 'friend' || v === 'trusted';
}

export function isKind(v: unknown): v is Kind {
  return v === 'standard' || v === 'guest';
}

export type ContactState = 'active' | 'blocked';

export interface PendingWipe {
  wid: string;
  initiator: 'me' | 'them';
  at: number;
}

export interface PendingLevel {
  level: Level;
  initiator: 'me' | 'them';
  at: number;
}

export interface Contact {
  id: string;
  ed: string;
  signalIk: string;
  kind: Kind;
  name: string;
  alias: string;
  state: ContactState;
  levelIGive: Level;
  levelTheyGive: Level;
  verified: boolean;
  bio: string;
  frame?: string;
  hasPfp: boolean;
  hasBanner: boolean;
  profRev: number;
  createdAt: number;
  lastActivityAt: number;
  unread: number;
  nextSeq: number;
  lastPreview: string;
  lastResyncTs: number;
  pendingWipe: PendingWipe | null;
  pendingLevel: PendingLevel | null;
}

export type MessageStatus = 'queued' | 'sent' | 'delivered' | 'failed';

export interface StoredMessage {
  seq: number;
  mid: string;
  dir: 'in' | 'out' | 'sys';
  ts: number;
  kind: 'text' | 'system' | 'media';
  text: string;
  status?: MessageStatus;
  media?: MediaRef;
}

export type MediaType = 'image' | 'voice' | 'video' | 'file';

export interface MediaRef {
  blobId: string;
  tid?: string;
  mime: string;
  size: number;
  name: string;
  type: MediaType;
  sha: string;
  state: 'offered' | 'ready' | 'failed';
  once?: boolean;
  viewed?: boolean;
  w?: number;
  h?: number;
  durationMs?: number;
}

export interface IncomingRequest {
  id: string;
  ed: string;
  reqId: string;
  kind: Kind;
  name: string;
  text: string;
  ts: number;
  receivedAt: number;
  bundle: WireBundleJson;
}

export interface OutgoingRequest {
  reqId: string;
  to: string;
  toEd: string;
  text: string;
  ts: number;
  spkId: number;
  pkId: number;
  createdAt: number;
  resync: boolean;
}

export interface WireBundleJson {
  r: number;
  ik: string;
  spk: { i: number; p: string; s: string };
  pk: { i: number; p: string };
}

export interface OutboxItem {
  mid: string;
  to: string;
  payload: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  nextAt: number;
  lastSentAt?: number;
  type: 'msg' | 'ctrl' | 'sig' | 'req';
  ref?: string | number;
}

export interface Profile {
  name: string;
  bio: string;
  rev: number;
}

export interface OwnImages {
  pfp: Uint8Array | null;
  pfpMime: string;
  banner: Uint8Array | null;
  bannerMime: string;
}

export const MEDIA_LIMITS = {
  imageBytes: 8 * 1024 * 1024,
  voiceBytes: 4 * 1024 * 1024,
  voiceMs: 125_000,
  videoBytes: 32 * 1024 * 1024,
  fileBytes: 64 * 1024 * 1024,
  autoBytes: 4 * 1024 * 1024,
  nameChars: 100,
  maxDimension: 20_000,
  autoQueue: 20,
} as const;

export const LIMITS = {
  nameChars: 40,
  bioChars: 280,
  requestTextChars: 200,
  messageChars: 2000,
  imageBytes: 30 * 1024,
  imageChunkBytes: 26 * 1024,
  imageParts: 12,
  animatedBytes: 300 * 1024,
  maxPendingIn: 100,
  maxPendingOut: 20,
  requestMaxAgeMs: 30 * 86_400_000,
  resyncMaxSkewMs: 10 * 60_000,
  futureSkewMs: 5 * 60_000,
  outboxTtlMs: 7 * 86_400_000,
  seenMids: 400,
  seenReqIds: 500,
  maxDeliverBacklog: 256,
} as const;
