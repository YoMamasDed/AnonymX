import { cleanText } from './sanitize.js';

export type GroupRole = 'owner' | 'admin' | 'mod' | 'member';
export type GroupChannelKind = 'text' | 'announcements' | 'forum';

export interface GroupMember {
  id: string;
  name: string;
  role: GroupRole;
  joinedAt: number;
  customRole?: string;
}

export interface GroupChannel {
  id: string;
  name: string;
  topic: string;
  kind: GroupChannelKind;
  slowmodeSec: number;
  ttlSec: number;
  pinnedIds: string[];
  unread: number;
  lastPreview: string;
  lastActivityAt: number;
}

export interface GroupPollOption {
  id: string;
  text: string;
  votes: string[];
}

export interface GroupPoll {
  question: string;
  options: GroupPollOption[];
  multiple: boolean;
  anonymous: boolean;
  closed: boolean;
}

export interface GroupReplyRef {
  id: string;
  authorName: string;
  text: string;
}

export interface GroupMessage {
  id: string;
  seq: number;
  channelId: string;
  authorId: string;
  authorName: string;
  ts: number;
  kind: 'text' | 'poll' | 'system';
  text: string;
  replyTo?: GroupReplyRef;
  editedAt?: number;
  deleted?: boolean;
  reactions: Record<string, string[]>;
  poll?: GroupPoll;
  expiresAt?: number;
}

export interface Group {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  hasPic?: boolean;
  createdAt: number;
  rev: number;
  members: GroupMember[];
  channels: GroupChannel[];
  defaultChannelId: string;
  lastActivityAt: number;
  lastPreview: string;
  unread: number;
  nextSeq: number;
  muted: boolean;
}

export const GROUP_LIMITS = {
  maxNameChars: 60,
  maxDescChars: 240,
  maxChannelNameChars: 32,
  maxTopicChars: 140,
  maxCustomRoleChars: 24,
  maxChannels: 20,
  maxMembers: 50,
  maxMessageChars: 4000,
  maxPollQuestionChars: 160,
  maxPollOptionChars: 80,
  minPollOptions: 2,
  maxPollOptions: 6,
  maxPinsPerChannel: 15,
  maxReactionEmojiChars: 16,
  maxDistinctReactions: 20,
  maxPicBytes: 24 * 1024,
} as const;

export const GROUP_PIC_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type GroupPicMime = (typeof GROUP_PIC_MIMES)[number];

export const GROUP_PIC_B64_MAX = Math.ceil((GROUP_LIMITS.maxPicBytes * 4) / 3) + 8;

export function sniffPicMime(b: Uint8Array): GroupPicMime | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}

export const GROUP_COLORS = [
  '#c2542b',
  '#a87a2c',
  '#9c3d3d',
  '#8a3f66',
  '#5f4b9e',
  '#3c62a8',
  '#2e7885',
  '#3d7a58',
] as const;

export const GROUP_ICONS = ['chat', 'rocket', 'shield', 'bolt', 'target', 'flame', 'gamepad', 'book', 'music', 'globe', 'cpu', 'sparkle'] as const;

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🔥', '👀', '🎉'] as const;

export const ROLE_LABEL: Record<GroupRole, string> = {
  owner: 'Proprietario',
  admin: 'Admin',
  mod: 'Mod',
  member: 'Membro',
};

const ROLE_RANK: Record<GroupRole, number> = {
  member: 0,
  mod: 1,
  admin: 2,
  owner: 3,
};

export function roleRank(role: GroupRole): number {
  return ROLE_RANK[role];
}

export function isGroupRole(v: unknown): v is GroupRole {
  return v === 'owner' || v === 'admin' || v === 'mod' || v === 'member';
}

export function isChannelKind(v: unknown): v is GroupChannelKind {
  return v === 'text' || v === 'announcements' || v === 'forum';
}

export function canManageGroup(role: GroupRole | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

export function canModerate(role: GroupRole | undefined): boolean {
  return role === 'owner' || role === 'admin' || role === 'mod';
}

export function canPostInChannel(role: GroupRole | undefined, ch: Pick<GroupChannel, 'kind'>): boolean {
  if (!role) return false;
  if (ch.kind === 'announcements') return role === 'owner' || role === 'admin';
  return true;
}

export function sanitizeChannelSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9àèéìòù_-]/gi, '')
    .slice(0, GROUP_LIMITS.maxChannelNameChars);
  return cleaned || 'generale';
}

export interface WireGroupChannel {
  id: string;
  name: string;
  topic: string;
  kind: GroupChannelKind;
  slowmodeSec: number;
  ttlSec: number;
}

export interface WireGroupMember {
  id: string;
  name: string;
  role: GroupRole;
  joinedAt: number;
  customRole?: string;
}

export interface WireGroupPoll {
  question: string;
  options: Array<{ id: string; text: string }>;
  multiple: boolean;
  anonymous: boolean;
}

export type GroupPacket =
  | {
      op: 'sync';
      gid: string;
      rev: number;
      name: string;
      description: string;
      icon: string;
      color: string;
      pic?: string;
      picMime?: GroupPicMime;
      clearPic?: true;
      createdAt: number;
      defaultChannelId: string;
      members: WireGroupMember[];
      channels: WireGroupChannel[];
    }
  | {
      op: 'msg';
      gid: string;
      cid: string;
      id: string;
      ts: number;
      kind: 'text' | 'poll';
      text: string;
      replyTo?: GroupReplyRef;
      poll?: WireGroupPoll;
      expiresAt?: number;
    }
  | {
      op: 'edit';
      gid: string;
      cid: string;
      id: string;
      text: string;
      editedAt: number;
    }
  | {
      op: 'del';
      gid: string;
      cid: string;
      id: string;
    }
  | {
      op: 'react';
      gid: string;
      cid: string;
      id: string;
      emoji: string;
      on: boolean;
    }
  | {
      op: 'vote';
      gid: string;
      cid: string;
      id: string;
      optionIds: string[];
    }
  | {
      op: 'close_poll';
      gid: string;
      cid: string;
      id: string;
    }
  | {
      op: 'pin';
      gid: string;
      cid: string;
      id: string;
      on: boolean;
    }
  | {
      op: 'leave';
      gid: string;
    };

const GID_RE = /^[A-Za-z0-9_-]{8,48}$/;
const FP_RE = /^[A-Za-z0-9_-]{43}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

export function isSafeReactionKey(key: string): boolean {
  return key.length > 0 && key.length <= GROUP_LIMITS.maxReactionEmojiChars && !FORBIDDEN_KEYS.has(key);
}

export const isGroupId = (v: unknown): v is string => typeof v === 'string' && GID_RE.test(v);
const isFp = (v: unknown): v is string => typeof v === 'string' && FP_RE.test(v);
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isPosInt = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;

function isSyncPic(o: Record<string, unknown>): boolean {
  const hasPic = o.pic !== undefined;
  const clearing = o.clearPic !== undefined;
  if (hasPic && clearing) return false;
  if (clearing) return o.clearPic === true;
  if (!hasPic) return o.picMime === undefined;
  return (
    typeof o.pic === 'string' &&
    o.pic.length > 0 &&
    o.pic.length <= GROUP_PIC_B64_MAX &&
    typeof o.picMime === 'string' &&
    (GROUP_PIC_MIMES as readonly string[]).includes(o.picMime)
  );
}

export function parseGroupPacket(raw: unknown): GroupPacket | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!isGroupId(o.gid)) return null;

  switch (o.op) {
    case 'sync': {
      if (
        !isPosInt(o.rev, 1_000_000) ||
        !isStr(o.name, GROUP_LIMITS.maxNameChars * 2) ||
        o.name.trim().length === 0 ||
        !isStr(o.description, GROUP_LIMITS.maxDescChars * 2) ||
        !isStr(o.icon, 16) ||
        !isSyncPic(o) ||
        typeof o.color !== 'string' ||
        !COLOR_RE.test(o.color) ||
        typeof o.createdAt !== 'number' ||
        !Number.isFinite(o.createdAt) ||
        !isGroupId(o.defaultChannelId) ||
        !Array.isArray(o.members) ||
        o.members.length === 0 ||
        o.members.length > GROUP_LIMITS.maxMembers ||
        !Array.isArray(o.channels) ||
        o.channels.length === 0 ||
        o.channels.length > GROUP_LIMITS.maxChannels
      ) {
        return null;
      }
      const members: WireGroupMember[] = [];
      const seenM = new Set<string>();
      for (const m of o.members) {
        if (typeof m !== 'object' || m === null) return null;
        const r = m as Record<string, unknown>;
        if (!isFp(r.id) || seenM.has(r.id) || !isStr(r.name, 120) || !isGroupRole(r.role)) return null;
        if (typeof r.joinedAt !== 'number' || !Number.isFinite(r.joinedAt)) return null;
        if (r.customRole !== undefined && !isStr(r.customRole, GROUP_LIMITS.maxCustomRoleChars * 2)) return null;
        seenM.add(r.id);
        members.push({
          id: r.id,
          name: r.name,
          role: r.role,
          joinedAt: r.joinedAt,
          ...(typeof r.customRole === 'string' && r.customRole.trim() ? { customRole: r.customRole.trim() } : {}),
        });
      }
      const channels: WireGroupChannel[] = [];
      const seenC = new Set<string>();
      for (const ch of o.channels) {
        if (typeof ch !== 'object' || ch === null) return null;
        const r = ch as Record<string, unknown>;
        if (
          !isGroupId(r.id) ||
          seenC.has(r.id) ||
          !isStr(r.name, GROUP_LIMITS.maxChannelNameChars * 2) ||
          !isStr(r.topic, GROUP_LIMITS.maxTopicChars * 2) ||
          !isChannelKind(r.kind) ||
          !isPosInt(r.slowmodeSec, 3600) ||
          !isPosInt(r.ttlSec, 30 * 86_400)
        ) {
          return null;
        }
        seenC.add(r.id);
        channels.push({
          id: r.id,
          name: sanitizeChannelSlug(r.name),
          topic: r.topic,
          kind: r.kind,
          slowmodeSec: r.slowmodeSec,
          ttlSec: r.ttlSec,
        });
      }
      if (!seenC.has(o.defaultChannelId)) return null;
      return {
        op: 'sync',
        gid: o.gid,
        rev: o.rev,
        name: o.name,
        description: o.description,
        icon: o.icon || GROUP_ICONS[0],
        color: o.color,
        ...(typeof o.pic === 'string'
          ? { pic: o.pic, picMime: o.picMime as GroupPicMime }
          : o.clearPic === true
            ? { clearPic: true as const }
            : {}),
        createdAt: o.createdAt,
        defaultChannelId: o.defaultChannelId,
        members,
        channels,
      };
    }

    case 'msg': {
      if (
        !isGroupId(o.cid) ||
        !isGroupId(o.id) ||
        typeof o.ts !== 'number' ||
        !Number.isFinite(o.ts) ||
        (o.kind !== 'text' && o.kind !== 'poll') ||
        !isStr(o.text, GROUP_LIMITS.maxMessageChars * 4)
      ) {
        return null;
      }
      let replyTo: GroupReplyRef | undefined;
      if (o.replyTo !== undefined) {
        if (typeof o.replyTo !== 'object' || o.replyTo === null) return null;
        const r = o.replyTo as Record<string, unknown>;
        if (!isGroupId(r.id) || !isStr(r.authorName, 120) || !isStr(r.text, 240)) return null;
        replyTo = {
          id: r.id,
          authorName: cleanText(r.authorName, 60).trim() || '?',
          text: cleanText(r.text, 160),
        };
      }
      let poll: WireGroupPoll | undefined;
      if (o.kind === 'poll') {
        if (typeof o.poll !== 'object' || o.poll === null) return null;
        const p = o.poll as Record<string, unknown>;
        if (
          !isStr(p.question, GROUP_LIMITS.maxPollQuestionChars * 2) ||
          p.question.trim().length === 0 ||
          typeof p.multiple !== 'boolean' ||
          typeof p.anonymous !== 'boolean' ||
          !Array.isArray(p.options) ||
          p.options.length < GROUP_LIMITS.minPollOptions ||
          p.options.length > GROUP_LIMITS.maxPollOptions
        ) {
          return null;
        }
        const options: Array<{ id: string; text: string }> = [];
        const seenOpt = new Set<string>();
        for (const opt of p.options) {
          if (typeof opt !== 'object' || opt === null) return null;
          const r = opt as Record<string, unknown>;
          if (!isStr(r.id, 32) || r.id.length === 0 || seenOpt.has(r.id)) return null;
          if (!isStr(r.text, GROUP_LIMITS.maxPollOptionChars * 2) || r.text.trim().length === 0) return null;
          seenOpt.add(r.id);
          options.push({ id: r.id, text: cleanText(r.text, GROUP_LIMITS.maxPollOptionChars).trim() });
        }
        const question = cleanText(p.question, GROUP_LIMITS.maxPollQuestionChars).trim();
        if (!question) return null;
        poll = { question, options, multiple: p.multiple, anonymous: p.anonymous };
      } else if (o.text.trim().length === 0) {
        return null;
      }
      let expiresAt: number | undefined;
      if (o.expiresAt !== undefined) {
        if (typeof o.expiresAt !== 'number' || !Number.isFinite(o.expiresAt) || o.expiresAt <= 0) return null;
        expiresAt = o.expiresAt;
      }
      return {
        op: 'msg',
        gid: o.gid,
        cid: o.cid,
        id: o.id,
        ts: o.ts,
        kind: o.kind,
        text: o.text,
        ...(replyTo ? { replyTo } : {}),
        ...(poll ? { poll } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      };
    }

    case 'edit':
      if (
        !isGroupId(o.cid) ||
        !isGroupId(o.id) ||
        !isStr(o.text, GROUP_LIMITS.maxMessageChars * 4) ||
        o.text.trim().length === 0 ||
        typeof o.editedAt !== 'number' ||
        !Number.isFinite(o.editedAt)
      ) {
        return null;
      }
      return { op: 'edit', gid: o.gid, cid: o.cid, id: o.id, text: o.text, editedAt: o.editedAt };

    case 'del':
      if (!isGroupId(o.cid) || !isGroupId(o.id)) return null;
      return { op: 'del', gid: o.gid, cid: o.cid, id: o.id };

    case 'react': {
      if (
        !isGroupId(o.cid) ||
        !isGroupId(o.id) ||
        !isStr(o.emoji, GROUP_LIMITS.maxReactionEmojiChars) ||
        typeof o.on !== 'boolean'
      ) {
        return null;
      }
      const emoji = cleanText(o.emoji, GROUP_LIMITS.maxReactionEmojiChars).trim();
      if (!isSafeReactionKey(emoji)) return null;
      return { op: 'react', gid: o.gid, cid: o.cid, id: o.id, emoji, on: o.on };
    }

    case 'vote':
      if (
        !isGroupId(o.cid) ||
        !isGroupId(o.id) ||
        !Array.isArray(o.optionIds) ||
        o.optionIds.length > GROUP_LIMITS.maxPollOptions ||
        !o.optionIds.every((x) => isStr(x, 32) && x.length > 0)
      ) {
        return null;
      }
      return { op: 'vote', gid: o.gid, cid: o.cid, id: o.id, optionIds: [...new Set(o.optionIds as string[])] };

    case 'close_poll':
      if (!isGroupId(o.cid) || !isGroupId(o.id)) return null;
      return { op: 'close_poll', gid: o.gid, cid: o.cid, id: o.id };

    case 'pin':
      if (!isGroupId(o.cid) || !isGroupId(o.id) || typeof o.on !== 'boolean') return null;
      return { op: 'pin', gid: o.gid, cid: o.cid, id: o.id, on: o.on };

    case 'leave':
      return { op: 'leave', gid: o.gid };

    default:
      return null;
  }
}
