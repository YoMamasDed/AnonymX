import { sha256 } from '@noble/hashes/sha2.js';

import { b64, b64u, bs, concat, fromB64, fromB64u, lp, u64be, u8, utf8, type Bytes } from '../core/bytes.js';
import {
  fingerprintBytes,
  signMessage,
  verifySignature,
  type Identity,
} from '../core/identity.js';
import { isWellFormedBundle, serializeBundle, type WireBundle } from '../core/signal.js';
import { parseGroupPacket, type GroupPacket } from './groups.js';
import { LIMITS, MEDIA_LIMITS, isKind, isLevel, type Kind, type Level, type MediaType, type WireBundleJson } from './types.js';

export const InnerType = { Request: 1, Signal: 2, Accept: 3 } as const;

export interface Inner {
  type: number;
  sender: Bytes;
  body: Bytes;
}

export function encodeInner(type: number, senderEd: Uint8Array, body: Uint8Array): Bytes {
  return concat(u8(type), senderEd, body);
}

export function decodeInner(bytes: Uint8Array): Inner | null {
  if (bytes.length < 34) return null;
  return { type: bytes[0]!, sender: bs(bytes.slice(1, 33)), body: bs(bytes.slice(33)) };
}

const MID_RE = /^[A-Za-z0-9_-]{22}$/;
const WID_RE = /^[A-Za-z0-9_-]{1,32}$/;

const SHA_RE = /^[A-Za-z0-9_-]{43}$/;

export const isMid = (s: unknown): s is string => typeof s === 'string' && MID_RE.test(s);
export const isWid = (s: unknown): s is string => typeof s === 'string' && WID_RE.test(s);
export const isSha = (s: unknown): s is string => typeof s === 'string' && SHA_RE.test(s);

export function newId16(): { bytes: Bytes; text: string } {
  const bytes = bs(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  return { bytes, text: b64u(bytes) };
}

export function bundleToJson(b: WireBundle): WireBundleJson {
  return {
    r: b.regId,
    ik: b64(b.ik),
    spk: { i: b.spk.id, p: b64(b.spk.pub), s: b64(b.spk.sig) },
    pk: { i: b.pk.id, p: b64(b.pk.pub) },
  };
}

export function bundleFromJson(j: unknown): WireBundle | null {
  try {
    if (typeof j !== 'object' || j === null) return null;
    const o = j as WireBundleJson;
    if (typeof o.r !== 'number' || typeof o.ik !== 'string') return null;
    if (typeof o.spk !== 'object' || o.spk === null || typeof o.pk !== 'object' || o.pk === null) return null;
    const bundle: WireBundle = {
      regId: o.r,
      ik: fromB64(o.ik),
      spk: { id: o.spk.i, pub: fromB64(o.spk.p), sig: fromB64(o.spk.s) },
      pk: { id: o.pk.i, pub: fromB64(o.pk.p) },
    };
    return isWellFormedBundle(bundle) ? bundle : null;
  } catch {
    return null;
  }
}

const REQ_DOMAIN = utf8('ANONYMX-REQ-v1\0');
const ACC_DOMAIN = utf8('ANONYMX-ACC-v1\0');

export interface RequestFields {
  reqId: string;
  ts: number;
  kind: Kind;
  name: string;
  text: string;
  resync: boolean;
  bundle: WireBundle;
}

function requestSignedBytes(recipientEd: Uint8Array, senderEd: Uint8Array, f: RequestFields): Bytes {
  return concat(
    REQ_DOMAIN,
 fingerprintBytes(recipientEd),
    senderEd,
    fromB64u(f.reqId),
    u64be(f.ts),
    u8(f.kind === 'standard' ? 1 : 2),
    u8(f.resync ? 1 : 0),
    lp(utf8(f.name)),
    lp(utf8(f.text)),
    serializeBundle(f.bundle),
  );
}

export function buildRequestBody(sender: Identity, recipientEd: Uint8Array, f: RequestFields): Bytes {
  const sig = signMessage(sender, requestSignedBytes(recipientEd, sender.publicKey, f));
  return utf8(
    JSON.stringify({
      v: 1,
      id: f.reqId,
      ts: f.ts,
      kind: f.kind,
      name: f.name,
      text: f.text,
      rs: f.resync,
      b: bundleToJson(f.bundle),
      sig: b64u(sig),
    }),
  );
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export function parseRequestBody(senderEd: Uint8Array, myEd: Uint8Array, body: Uint8Array): ParseResult<RequestFields> {
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { ok: false, reason: 'forma' };
    o = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'json' };
  }
  if (o.v !== 1) return { ok: false, reason: 'versione' };
  if (!isMid(o.id)) return { ok: false, reason: 'id' };
  if (typeof o.ts !== 'number' || !Number.isSafeInteger(o.ts) || o.ts < 0) return { ok: false, reason: 'ts' };
  if (!isKind(o.kind)) return { ok: false, reason: 'kind' };
  if (typeof o.name !== 'string' || o.name.length > 200) return { ok: false, reason: 'nome' };
  if (typeof o.text !== 'string' || o.text.length > LIMITS.requestTextChars * 4) return { ok: false, reason: 'testo' };
  if (typeof o.rs !== 'boolean') return { ok: false, reason: 'rs' };
  if (typeof o.sig !== 'string') return { ok: false, reason: 'sig' };
  const bundle = bundleFromJson(o.b);
  if (!bundle) return { ok: false, reason: 'bundle' };

  const fields: RequestFields = {
    reqId: o.id,
    ts: o.ts,
    kind: o.kind,
    name: o.name,
    text: o.text,
    resync: o.rs,
    bundle,
  };
  let sig: Bytes;
  try {
    sig = fromB64u(o.sig);
  } catch {
    return { ok: false, reason: 'sig' };
  }
  if (!verifySignature(senderEd, requestSignedBytes(myEd, senderEd, fields), sig)) {
    return { ok: false, reason: 'firma' };
  }
  return { ok: true, value: fields };
}

export function encodeSigBody(mid: Uint8Array, signalType: number, ciphertext: Uint8Array): Bytes {
  return concat(mid, u8(signalType), ciphertext);
}

export function decodeSigBody(body: Uint8Array): { mid: string; signalType: number; ciphertext: Bytes } | null {
  if (body.length < 18) return null;
  return { mid: b64u(body.subarray(0, 16)), signalType: body[16]!, ciphertext: bs(body.slice(17)) };
}

function acceptSignedBytes(
  recipientEd: Uint8Array,
  senderEd: Uint8Array,
  reqId: Uint8Array,
  signalIdentity: Uint8Array,
  signalType: number,
  ciphertext: Uint8Array,
): Bytes {
  return concat(
    ACC_DOMAIN,
    fingerprintBytes(recipientEd),
    senderEd,
    reqId,
    signalIdentity,
    u8(signalType),
    bs(sha256(ciphertext)),
  );
}

export function buildAcceptBody(params: {
  sender: Identity;
  recipientEd: Uint8Array;
  reqId: string;
  signalIdentity: Uint8Array;
  mid: Uint8Array;
  signalType: number;
  ciphertext: Uint8Array;
}): Bytes {
  const reqIdBytes = fromB64u(params.reqId);
  const sig = signMessage(
    params.sender,
    acceptSignedBytes(params.recipientEd, params.sender.publicKey, reqIdBytes, params.signalIdentity, params.signalType, params.ciphertext),
  );
  return concat(reqIdBytes, params.signalIdentity, sig, params.mid, u8(params.signalType), params.ciphertext);
}

export interface AcceptFields {
  reqId: string;
  signalIdentity: Bytes;
  mid: string;
  signalType: number;
  ciphertext: Bytes;
}

export function parseAcceptBody(senderEd: Uint8Array, myEd: Uint8Array, body: Uint8Array): ParseResult<AcceptFields> {
  if (body.length < 16 + 33 + 64 + 16 + 1 + 1) return { ok: false, reason: 'corto' };
  const reqIdBytes = body.subarray(0, 16);
  const signalIdentity = bs(body.slice(16, 49));
  const sig = body.subarray(49, 113);
  const mid = body.subarray(113, 129);
  const signalType = body[129]!;
  const ciphertext = bs(body.slice(130));
  if (signalIdentity[0] !== 0x05) return { ok: false, reason: 'identità' };
  if (!verifySignature(senderEd, acceptSignedBytes(myEd, senderEd, reqIdBytes, signalIdentity, signalType, ciphertext), sig)) {
    return { ok: false, reason: 'firma' };
  }
  return {
    ok: true,
    value: { reqId: b64u(reqIdBytes), signalIdentity, mid: b64u(mid), signalType, ciphertext },
  };
}

export type ImageSlot = 'pfp' | 'banner';
export type WipeOp = 'req' | 'ack' | 'nack';

const FRAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const isFrameId = (s: unknown): s is string => typeof s === 'string' && FRAME_RE.test(s);

export type RtcPurpose = 'xfer' | 'call';
export type RtcOp = 'offer' | 'ring' | 'answer' | 'end';
export const RTC_REASONS = ['declined', 'busy', 'denied', 'notfound', 'failed', 'hangup', 'timeout', 'done'] as const;
export type RtcReason = (typeof RTC_REASONS)[number];

export interface MediaOffer {
  k: 'media';
  tid: string;
  t: MediaType;
  mime: string;
  size: number;
  name: string;
  sha: string;
  w?: number;
  h?: number;
  ms?: number;
  once?: boolean;
}

export interface RtcMessage {
  k: 'rtc';
  sid: string;
  p: RtcPurpose;
  op: RtcOp;
  sdp?: string;
  ref?: string;
  why?: RtcReason;
}

export const MAX_RCPT_MIDS = 64;

export type AppMessage =
  | { k: 'hi'; name: string; kind: Kind; level: Level }
  | { k: 'txt'; text: string; ts: number }
  | { k: 'ack'; mids: string[] }
  | { k: 'rcpt'; mids: string[] }
  | { k: 'lvl'; level: Level }
  | { k: 'lvlreq'; level: Level }
  | { k: 'lvlres'; level: Level; accept: boolean }
  | { k: 'prof'; name: string; bio: string; rev: number; clear?: ImageSlot[] }
  | { k: 'frame'; id: string; rev: number }
  | { k: 'img'; slot: ImageSlot; mime: string; data: string; rev: number; part?: number; parts?: number }
  | { k: 'wipe'; op: WipeOp; wid: string }
  | { k: 'viewed'; tid: string }
  | { k: 'grp'; g: GroupPacket }
  | MediaOffer
  | RtcMessage;

export const MAX_SDP_CHARS = 24_000;

export const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const ANIMATED_IMAGE_MIMES = ['image/gif'] as const;
export const PROFILE_MIMES = [...IMAGE_MIMES, ...ANIMATED_IMAGE_MIMES] as const;
const MAX_IMAGE_B64 = Math.ceil((LIMITS.imageBytes * 4) / 3) + 8;
const MAX_CHUNK_B64 = Math.ceil((LIMITS.imageChunkBytes * 4) / 3) + 8;

export function encodeAppMessage(m: AppMessage): Bytes {
  return utf8(JSON.stringify(m));
}

export function parseAppMessage(bytes: Uint8Array): AppMessage | null {
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
  switch (o.k) {
    case 'hi':
      return str(o.name, 200) && isKind(o.kind) && isLevel(o.level)
        ? { k: 'hi', name: o.name, kind: o.kind, level: o.level }
        : null;
    case 'txt':
      return typeof o.text === 'string' && o.text.length > 0 && o.text.length <= LIMITS.messageChars * 4 &&
        typeof o.ts === 'number' && Number.isFinite(o.ts)
        ? { k: 'txt', text: o.text, ts: o.ts }
        : null;
    case 'ack':
      return Array.isArray(o.mids) && o.mids.length > 0 && o.mids.length <= 100 && o.mids.every(isMid)
        ? { k: 'ack', mids: o.mids as string[] }
        : null;
    case 'rcpt':
      return Array.isArray(o.mids) && o.mids.length > 0 && o.mids.length <= MAX_RCPT_MIDS && o.mids.every(isMid)
        ? { k: 'rcpt', mids: o.mids as string[] }
        : null;
    case 'lvl':
      return isLevel(o.level) ? { k: 'lvl', level: o.level } : null;
    case 'lvlreq':
      return isLevel(o.level) ? { k: 'lvlreq', level: o.level } : null;
    case 'lvlres':
      return isLevel(o.level) && typeof o.accept === 'boolean' ? { k: 'lvlres', level: o.level, accept: o.accept } : null;
    case 'prof': {
      if (!(str(o.name, 200) && str(o.bio, LIMITS.bioChars * 4) && typeof o.rev === 'number' && Number.isSafeInteger(o.rev) && o.rev >= 0)) {
        return null;
      }
      let clear: ImageSlot[] | undefined;
      if (o.clear !== undefined) {
        const c: unknown = o.clear;
        if (!Array.isArray(c) || c.length === 0 || c.length > 2 || !c.every((x) => x === 'pfp' || x === 'banner') || new Set(c).size !== c.length) {
          return null;
        }
        clear = c as ImageSlot[];
      }
      return { k: 'prof', name: o.name, bio: o.bio, rev: o.rev, ...(clear ? { clear } : {}) };
    }
    case 'frame':
      return (o.id === '' || isFrameId(o.id)) && typeof o.rev === 'number' && Number.isSafeInteger(o.rev) && o.rev >= 0
        ? { k: 'frame', id: o.id, rev: o.rev }
        : null;
    case 'img': {
      const slot = o.slot;
      if (slot !== 'pfp' && slot !== 'banner') return null;
      if (typeof o.mime !== 'string' || typeof o.rev !== 'number' || !Number.isSafeInteger(o.rev) || o.rev < 0) return null;
      if (typeof o.data !== 'string' || o.data.length === 0) return null;
      if (o.part === undefined && o.parts === undefined) {
        if (!(PROFILE_MIMES as readonly string[]).includes(o.mime) || o.data.length > MAX_IMAGE_B64) return null;
        return { k: 'img', slot, mime: o.mime, data: o.data, rev: o.rev };
      }
      const part = o.part;
      const parts = o.parts;
      if (!(ANIMATED_IMAGE_MIMES as readonly string[]).includes(o.mime)) return null;
      if (typeof part !== 'number' || typeof parts !== 'number' || !Number.isInteger(part) || !Number.isInteger(parts)) return null;
      if (parts < 1 || parts > LIMITS.imageParts || part < 0 || part >= parts || o.data.length > MAX_CHUNK_B64) return null;
      return { k: 'img', slot, mime: o.mime, data: o.data, rev: o.rev, part, parts };
    }
    case 'wipe':
      return (o.op === 'req' || o.op === 'ack' || o.op === 'nack') && isWid(o.wid)
        ? { k: 'wipe', op: o.op, wid: o.wid }
        : null;
    case 'viewed':
      return isMid(o.tid) ? { k: 'viewed', tid: o.tid } : null;
    case 'grp': {
      const g = parseGroupPacket(o.g);
      return g ? { k: 'grp', g } : null;
    }
    case 'media':
      return parseMediaOffer(o);
    case 'rtc':
      return parseRtc(o);
    default:
 return null;
  }
}

const MEDIA_TYPES: readonly MediaType[] = ['image', 'voice', 'video', 'file'];

function optInt(v: unknown, min: number, max: number): number | undefined | null {
  if (v === undefined) return undefined;
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max ? v : null;
}

function parseMediaOffer(o: Record<string, unknown>): MediaOffer | null {
  if (!isMid(o.tid) || !isSha(o.sha)) return null;
  if (!MEDIA_TYPES.includes(o.t as MediaType)) return null;
  if (typeof o.mime !== 'string' || o.mime.length === 0 || o.mime.length > 100) return null;
  if (typeof o.size !== 'number' || !Number.isSafeInteger(o.size) || o.size < 1 || o.size > MEDIA_LIMITS.fileBytes) return null;
  if (typeof o.name !== 'string' || o.name.length > MEDIA_LIMITS.nameChars * 4) return null;
  const w = optInt(o.w, 1, MEDIA_LIMITS.maxDimension);
  const h = optInt(o.h, 1, MEDIA_LIMITS.maxDimension);
  const ms = optInt(o.ms, 0, 24 * 3_600_000);
  if (w === null || h === null || ms === null) return null;
  if (o.once !== undefined && typeof o.once !== 'boolean') return null;
  const once = o.once === true && o.t === 'image';
  return {
    k: 'media',
    tid: o.tid,
    t: o.t as MediaType,
    mime: o.mime,
    size: o.size,
    name: o.name,
    sha: o.sha,
    ...(w !== undefined ? { w } : {}),
    ...(h !== undefined ? { h } : {}),
    ...(ms !== undefined ? { ms } : {}),
    ...(once ? { once: true } : {}),
  };
}

function parseRtc(o: Record<string, unknown>): RtcMessage | null {
  if (!isMid(o.sid)) return null;
  if (o.p !== 'xfer' && o.p !== 'call') return null;
  if (o.op !== 'offer' && o.op !== 'ring' && o.op !== 'answer' && o.op !== 'end') return null;
  const needsSdp = o.op === 'offer' || o.op === 'answer';
  if (needsSdp) {
    if (typeof o.sdp !== 'string' || o.sdp.length < 20 || o.sdp.length > MAX_SDP_CHARS) return null;
  } else if (o.sdp !== undefined) {
    return null;
  }
  const needsRef = o.p === 'xfer' && o.op === 'offer';
  if (needsRef) {
    if (!isMid(o.ref)) return null;
  } else if (o.ref !== undefined) {
    return null;
  }
  if (o.op === 'ring' && o.p !== 'call') return null;
  if (o.why !== undefined && (o.op !== 'end' || !(RTC_REASONS as readonly unknown[]).includes(o.why))) return null;
  return {
    k: 'rtc',
    sid: o.sid,
    p: o.p,
    op: o.op,
    ...(needsSdp ? { sdp: o.sdp as string } : {}),
    ...(needsRef ? { ref: o.ref as string } : {}),
    ...(o.why !== undefined ? { why: o.why as RtcReason } : {}),
  };
}
