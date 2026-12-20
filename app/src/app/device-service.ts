import { sha256 } from '@noble/hashes/sha2.js';

import { b64u, ctEqual, fromB64u, randomBytes, type Bytes } from '../core/bytes.js';
import {
  DEVICE_NAME_MAX,
  OFFER_TTL_MS,
  cleanDeviceText,
  decodePairOffer,
  defaultDeviceName,
  deviceRecordValid,
  encodePairOffer,
  loadLastDeviceUsername,
  localDeviceIdentity,
  newLocalDevice,
  pairLink,
  removeLocalDevice,
  saveLocalDevice,
  setLastDeviceUsername,
  type DeviceRecord,
  type DeviceRole,
  type KeyValueStore,
  type LocalDevice,
  type PairOffer,
} from '../core/devices.js';
import { fingerprintOf, type Identity } from '../core/identity.js';
import type { Argon2Params } from '../core/kdf.js';
import { Vault, type VaultOp } from '../core/vault.js';
import { DeviceLink } from '../net/device-link.js';
import type { ConnectionState, SignalingOptions } from '../net/signaling.js';

const REG_TABLE = 'devices';
const DUMP_CHUNK_BYTES = 22000;
const WINDOW = 4;
const ACK_TIMEOUT_MS = 2500;
const PUMP_MS = 250;
const REQUEST_TTL_MS = 2 * 60_000;
const MAX_REQUESTS = 5;
const PRESENCE_EVERY_MS = 15_000;
const ONLINE_WINDOW_MS = 40_000;
const PAIR_RETRY_MS = 3000;
const PAIR_TIMEOUT_MS = 90_000;
const PROMOTE_WAIT_MS = 15_000;
const SEND_TIMEOUT_MS = 120_000;
const PROMOTE_TIMEOUT_MS = 180_000;
const REVOKED_RETRY_MS = 2000;
const REVOKED_FOR_MS = 60_000;
const RECENT_LINK_MS = 2 * 60_000;
const MAX_DUMP_BYTES = 64 * 1024 * 1024;
const MAX_CHUNKS = 4096;
const NO_REPLY_EVERY_MS = 2000;
const INCOMING_IDLE_MS = 60_000;
const TX_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ID_RE = /^[A-Za-z0-9_-]{43}$/;

export interface PairingInfo {
  code: string;
  link: string;
  expiresAt: number;
}

export interface PairRequest {
  reqId: string;
  device: { id: string; pub: Bytes; name: string; platform: string };
  at: number;
}

export type LinkedEvent =
  | { type: 'state'; state: ConnectionState }
  | { type: 'pair-sent' }
  | { type: 'pair-receiving' }
  | { type: 'pair-rejected'; reason: string }
  | { type: 'pair-timeout' }
  | { type: 'paired'; username: string }
  | { type: 'promote-importing' }
  | { type: 'promote-failed'; error: string }
  | { type: 'promoted'; username: string; password: string }
  | { type: 'revoked' };

export interface DeviceHooks {
  onChange?(): void;
  onPairRequest?(requests: PairRequest[]): void;
  onLinked?(event: LinkedEvent): void;
  pauseAccount?(): Promise<void>;
  resumeAccount?(): Promise<void>;
  onYielded?(username: string): void;
}

export interface DeviceVaults {
  create(username: string, password: string): Promise<Vault>;
  unlock(username: string, password: string): Promise<Vault>;
  destroy(username: string): Promise<void>;
}

export interface DeviceServiceOptions {
  url: string;
  local: LocalDevice;
  username: string;
  userId: string;
  record: DeviceRecord;
  vault?: Vault | null;
  vaults?: DeviceVaults;
  keyStore?: KeyValueStore;
  hooks?: DeviceHooks;
  baseUrl?: string;
  now?: () => number;
  WebSocketImpl?: typeof WebSocket;
  signaling?: Partial<SignalingOptions>;
  resolveUnlockPass?: () => Promise<string | null>;
  argon2?: Argon2Params;
}

export interface TransferResult {
  ok: boolean;
  error?: string;
}

interface Outgoing {
  tx: string;
  to: string;
  toPub: Bytes;
  kind: 'pair' | 'promote';
  chunks: Bytes[];
  size: number;
  sha: string;
  beginSent: boolean;
  next: number;
  sent: Map<number, number>;
  endSentAt: number;
  deadline: number;
  pumpTimer: ReturnType<typeof setInterval> | null;
  resolve: (result: TransferResult) => void;
}

interface Incoming {
  tx: string;
  kind: 'pair' | 'promote';
  total: number;
  size: number;
  sha: string;
  parts: Map<number, Bytes>;
  received: number;
  startedAt: number;
  importing: boolean;
}

interface AwaitingPair {
  offer: PairOffer;
  secret: Bytes;
  startedAt: number;
  timer: ReturnType<typeof setInterval> | null;
  answered: boolean;
}

interface Revoking {
  pub: Bytes;
  timer: ReturnType<typeof setInterval> | null;
  until: number;
  lastSentAt: number;
}

function text(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length <= max ? v : null;
}

function int(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

function b64uField(v: unknown, bytes: number): Bytes | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > bytes * 2 + 8) return null;
  try {
    const out = fromB64u(v);
    return out.length === bytes ? out : null;
  } catch {
    return null;
  }
}

function newTx(): string {
  return b64u(randomBytes(16));
}

async function readRegistry(vault: Vault): Promise<DeviceRecord[]> {
  const rows = (await vault.list<DeviceRecord>(REG_TABLE)).filter(deviceRecordValid);
  rows.sort((a, b) => (a.role === b.role ? a.addedAt - b.addedAt : a.role === 'primary' ? -1 : 1));
  return rows;
}

export async function ensurePrimaryRecord(vault: Vault, local: LocalDevice, now = Date.now()): Promise<DeviceRecord> {
  const rows = await readRegistry(vault);
  const existing = rows.find((r) => r.id === local.id);
  const rec: DeviceRecord = {
    id: local.id,
    pub: local.pub,
    name: local.name,
    platform: local.platform,
    role: 'primary',
    addedAt: existing?.addedAt ?? local.addedAt ?? now,
    lastSeenAt: now,
  };
  const ops: VaultOp[] = [{ table: REG_TABLE, id: rec.id, value: rec }];
  for (const r of rows) {
    if (r.id !== rec.id && r.role === 'primary') ops.push({ table: REG_TABLE, id: r.id, value: { ...r, role: 'linked' } });
  }
  await vault.batch(ops);
  return rec;
}

export function linkedLocalDevice(
  offer: PairOffer,
  options: { platform?: string; name?: string; localPass: string; now?: number } = { localPass: '' },
): LocalDevice {
  const local = newLocalDevice(offer.n, 'linked', {
    ...(options.platform !== undefined ? { platform: options.platform } : {}),
    ...(options.name !== undefined ? { name: options.name } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  local.localPass = options.localPass;
  local.primary = { id: offer.p, pub: fromB64u(offer.k) };
  return local;
}

export function linkedRecordOf(local: LocalDevice, now = 0): DeviceRecord {
  return {
    id: local.id,
    pub: local.pub,
    name: local.name,
    platform: local.platform,
    role: local.role,
    addedAt: local.addedAt,
    lastSeenAt: now,
  };
}

export class DeviceService {
  private readonly link: DeviceLink;
  private readonly identity: Identity;
  private readonly now: () => number;
  private readonly role: DeviceRole;
  private readonly hooks: DeviceHooks;
  private readonly keyStore: KeyValueStore | null;
  private readonly vault: Vault | null;
  private readonly vaults: DeviceVaults;
  private local: LocalDevice;
  private paired: boolean;
  private records: DeviceRecord[] = [];
  private readonly online = new Map<string, number>();
  private linkState: ConnectionState = 'idle';
  private started = false;
  private stopped = false;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private offer: { code: string; secret: Bytes; expiresAt: number } | null = null;
  private requests: PairRequest[] = [];
  private reqCounter = 0;
  private outgoing: Outgoing | null = null;
  private pumping = false;
  private readonly revoking = new Map<string, Revoking>();
  private readonly noReplies = new Map<string, number>();
  private readonly pendingAccept = new Set<string>();
  private awaitingPair: AwaitingPair | null = null;
  private incoming: Incoming | null = null;
  private lastDone: { tx: string; kind: 'pair' | 'promote' } | null = null;
  private promoteWait: { tx: string; resolve: (result: { ok: boolean; reason?: string }) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private promotePass: { tx: string; pass: string } | null = null;

  constructor(private readonly options: DeviceServiceOptions) {
    this.identity = localDeviceIdentity(options.local);
    this.now = options.now ?? Date.now;
    this.role = options.local.role;
    this.hooks = options.hooks ?? {};
    this.keyStore = options.keyStore ?? null;
    this.vault = options.vault ?? null;
    const kdf = options.argon2 ? { argon2: options.argon2 } : {};
    this.vaults = options.vaults ?? {
      create: (username, password) => Vault.create(username, password, kdf),
      unlock: (username, password) => Vault.unlock(username, password, kdf),
      destroy: (username) => Vault.destroy(username),
    };
    this.paired = options.local.paired === true || this.role === 'primary';
    this.local = { ...options.local };
    this.link = new DeviceLink({
      url: options.url,
      identity: this.identity,
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
      signaling: { backoffMinMs: 200, backoffMaxMs: 4000, ...options.signaling },
    });
  }

  get selfId(): string {
    return this.local.id;
  }

  get selfPub(): Bytes {
    return this.local.pub;
  }

  get identityFingerprint(): string {
    return this.identity.fingerprint;
  }

  get state(): ConnectionState {
    return this.linkState;
  }

  get currentLocal(): LocalDevice {
    return { ...this.local };
  }

  list(): DeviceRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  onlineIds(): string[] {
    const now = this.now();
    const out: string[] = [];
    for (const [id, at] of this.online) if (now - at <= ONLINE_WINDOW_MS) out.push(id);
    return out;
  }

  isOnline(id: string): boolean {
    const at = this.online.get(id);
    return at !== undefined && this.now() - at <= ONLINE_WINDOW_MS;
  }

  pendingRequests(): PairRequest[] {
    return this.requests.map((r) => ({ ...r, device: { ...r.device } }));
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    this.started = true;
    this.link.onState((state) => this.onLinkState(state));
    this.link.onMessage((msg) => {
      void this.onMessage(msg).catch(() => undefined);
    });
    if (this.role === 'primary') {
      if (this.vault) this.records = await readRegistry(this.vault);
      if (!this.records.some((r) => r.id === this.local.id)) {
        const rec: DeviceRecord = {
          id: this.local.id,
          pub: this.local.pub,
          name: this.local.name,
          platform: this.local.platform,
          role: 'primary',
          addedAt: this.local.addedAt,
          lastSeenAt: this.now(),
        };
        this.records = [rec, ...this.records];
      }
      this.sweepTimer = setInterval(() => this.sweep(), 1000);
    } else if (this.keyStore) {
      setLastDeviceUsername(this.keyStore, this.options.username);
    }
    this.presenceTimer = setInterval(() => this.tickPresence(), PRESENCE_EVERY_MS);
    this.link.start();
    this.onChange();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.presenceTimer = this.sweepTimer = null;
    if (this.awaitingPair?.timer) clearInterval(this.awaitingPair.timer);
    if (this.awaitingPair) this.awaitingPair.timer = null;
    for (const r of this.revoking.values()) {
      if (r.timer) clearInterval(r.timer);
    }
    this.revoking.clear();
    if (this.outgoing) this.finishTransfer(this.outgoing, { ok: false, error: 'stopped' });
    if (this.promoteWait) {
      const w = this.promoteWait;
      this.promoteWait = null;
      clearTimeout(w.timer);
      w.resolve({ ok: false, reason: 'stopped' });
    }
    this.requests = [];
    this.offer = null;
    this.incoming = null;
    this.link.stop();
    this.linkState = 'idle';
  }

  private onChange(): void {
    try {
      this.hooks.onChange?.();
    } catch {
    }
  }

  private emitLinked(event: LinkedEvent): void {
    try {
      this.hooks.onLinked?.(event);
    } catch {
    }
  }

  private onLinkState(state: ConnectionState): void {
    if (this.stopped) return;
    this.linkState = state;
    if (this.role === 'linked') this.emitLinked({ type: 'state', state });
    if (state === 'online') {
      if (this.role === 'primary') {
        for (const r of this.records) {
          if (r.id !== this.local.id) void this.link.send(r.id, r.pub, { t: 'presence' }).catch(() => undefined);
        }
        for (const [id, rev] of this.revoking) void this.link.send(id, rev.pub, { t: 'revoked' }).catch(() => undefined);
      } else {
        void this.sendPresenceToPrimary();
      }
    }
    this.onChange();
  }

  private tickPresence(): void {
    if (this.stopped || this.linkState !== 'online') return;
    if (this.role === 'primary') {
      for (const r of this.records) {
        if (r.id !== this.local.id) void this.link.send(r.id, r.pub, { t: 'presence' }).catch(() => undefined);
      }
    } else {
      void this.sendPresenceToPrimary();
    }
  }

  private async sendPresenceToPrimary(): Promise<void> {
    if (!this.paired) return;
    const primary = this.local.primary;
    if (!primary) return;
    await this.link.send(primary.id, primary.pub, { t: 'presence' });
  }

  private markOnline(id: string): void {
    const prev = this.online.get(id);
    const now = this.now();
    this.online.set(id, now);
    const rec = this.records.find((r) => r.id === id);
    if (rec) rec.lastSeenAt = now;
    if (prev === undefined || now - prev > ONLINE_WINDOW_MS) this.onChange();
  }

  private sweep(): void {
    const now = this.now();
    let changed = false;
    for (const [id, at] of [...this.online]) {
      if (now - at > ONLINE_WINDOW_MS) {
        this.online.delete(id);
        changed = true;
      }
    }
    if (this.requests.length > 0) {
      const kept = this.requests.filter((r) => now - r.at <= REQUEST_TTL_MS);
      if (kept.length !== this.requests.length) {
        this.requests = kept;
        changed = true;
      }
    }
    if (this.offer && now >= this.offer.expiresAt) {
      this.offer = null;
      changed = true;
    }
    if (this.incoming && !this.incoming.importing && Date.now() - this.incoming.startedAt > INCOMING_IDLE_MS) this.incoming = null;
    if (changed) {
      this.emitRequests();
      this.onChange();
    }
  }

  private emitRequests(): void {
    try {
      this.hooks.onPairRequest?.(this.pendingRequests());
    } catch {
    }
  }

  private async onMessage(msg: { t: string; from: string; pub: Bytes; inner: Record<string, unknown> }): Promise<void> {
    if (this.stopped) return;
    if (this.role === 'primary') await this.onPrimaryMessage(msg);
    else await this.onLinkedMessage(msg);
  }

  private async onPrimaryMessage(msg: { t: string; from: string; pub: Bytes; inner: Record<string, unknown> }): Promise<void> {
    const m = msg.inner;
    try {
      switch (msg.t) {
        case 'pair':
          await this.primaryOnPair(msg.from, msg.pub, m);
          return;
        case 'presence': {
          const rec = this.records.find((r) => r.id === msg.from);
          if (!rec) {
            await this.replyNo(msg.from, msg.pub, 'presence');
            return;
          }
          if (!ctEqual(rec.pub, msg.pub)) return;
          this.markOnline(rec.id);
          await this.link.send(rec.id, rec.pub, { t: 'presence-ok' });
          return;
        }
        case 'presence-ok': {
          const rec = this.records.find((r) => r.id === msg.from);
          if (!rec || !ctEqual(rec.pub, msg.pub)) return;
          this.markOnline(rec.id);
          return;
        }
        case 'state-ack': {
          const out = this.outgoing;
          if (!out || out.to !== msg.from || !ctEqual(out.toPub, msg.pub)) return;
          if (m.tx !== out.tx) return;
          const i = int(m.i, 0, out.chunks.length - 1);
          if (i === null) return;
          out.sent.delete(i);
          this.markOnline(msg.from);
          return;
        }
        case 'state-done': {
          const out = this.outgoing;
          if (!out || out.to !== msg.from || !ctEqual(out.toPub, msg.pub)) return;
          if (m.tx !== out.tx) return;
          const error = text(m.error, 160) ?? undefined;
          this.markOnline(msg.from);
          this.finishTransfer(out, m.ok === true ? { ok: true } : { ok: false, error: error ?? 'rifiutato' });
          return;
        }
        case 'promote-ready':
        case 'promote-no': {
          const w = this.promoteWait;
          if (!w || m.tx !== w.tx) return;
          const target = this.records.find((r) => r.id === msg.from);
          if (!target || !ctEqual(target.pub, msg.pub)) return;
          this.promoteWait = null;
          clearTimeout(w.timer);
          this.markOnline(msg.from);
          const reason = text(m.reason, 64) ?? undefined;
          w.resolve(msg.t === 'promote-ready' ? { ok: true } : { ok: false, ...(reason ? { reason } : {}) });
          return;
        }
        case 'revoked-ack': {
          const rev = this.revoking.get(msg.from);
          if (!rev || !ctEqual(rev.pub, msg.pub)) return;
          if (rev.timer) clearInterval(rev.timer);
          this.revoking.delete(msg.from);
          this.online.delete(msg.from);
          this.onChange();
          return;
        }
        default:
          return;
      }
    } catch {
    }
  }

  private async replyNo(to: string, toPub: Bytes, t: 'presence' | 'offer' | 'busy'): Promise<void> {
    if (t === 'presence') {
      await this.link.send(to, toPub, { t: 'revoked' });
      return;
    }
    const now = Date.now();
    const last = this.noReplies.get(to);
    if (last !== undefined && now - last < NO_REPLY_EVERY_MS) return;
    if (this.noReplies.size > 64) this.noReplies.clear();
    this.noReplies.set(to, now);
    if (t === 'offer') await this.link.send(to, toPub, { t: 'pair-no', reason: 'offer' });
    else await this.link.send(to, toPub, { t: 'pair-no', reason: 'busy' });
  }

  private async primaryOnPair(from: string, pub: Bytes, m: Record<string, unknown>): Promise<void> {
    const acct = text(m.acct, 128);
    const sec = b64uField(m.sec, 24);
    const dev = m.dev;
    if (!acct || acct !== this.options.userId) return;
    if (!sec || typeof dev !== 'object' || dev === null) {
      await this.replyNo(from, pub, 'offer');
      return;
    }
    const d = dev as Record<string, unknown>;
    const id = text(d.id, 64);
    const devPub = b64uField(d.pub, 32);
    if (!id || id !== from || !ID_RE.test(id) || !devPub || !ctEqual(devPub, pub)) {
      await this.replyNo(from, pub, 'offer');
      return;
    }
    const now = this.now();
    const offer = this.offer;
    const offerOk = !!offer && now < offer.expiresAt && ctEqual(sec, offer.secret);
    const existing = this.records.find((r) => r.id === id);
    if (existing && existing.role === 'primary') return;
    const recent = !!existing && existing.role === 'linked' && now - existing.addedAt >= 0 && now - existing.addedAt <= RECENT_LINK_MS;
    if (!offerOk && !recent) {
      await this.replyNo(from, pub, 'offer');
      return;
    }
    if (existing) {
      await this.link.send(id, devPub, { t: 'pair-ok' });
      this.markOnline(id);
      if (!this.outgoing && this.vault) {
        const dump = await this.vault.dump();
        if (!this.outgoing) {
          const tx = newTx();
          const promise = this.startTransfer(tx, id, devPub, 'pair', dump);
          void promise.then(async (res) => {
            if (res.ok && this.offer && offerOk) this.consumeOffer();
            await this.broadcastRegistry();
          });
        }
      }
      return;
    }
    const platform = cleanDeviceText(d.platform, 24) || 'Browser';
    const name = cleanDeviceText(d.name) || defaultDeviceName(platform, this.records.map((r) => r.name));
    const dup = this.requests.find((r) => r.device.id === id);
    if (dup) {
      if (dup.device.name !== name || dup.device.platform !== platform) {
        dup.device = { ...dup.device, name, platform };
        this.emitRequests();
        this.onChange();
      }
      return;
    }
    if (this.requests.length >= MAX_REQUESTS) {
      await this.replyNo(from, pub, 'busy');
      return;
    }
    const req: PairRequest = {
      reqId: `r${++this.reqCounter}-${b64u(randomBytes(6))}`,
      device: { id, pub: devPub, name, platform },
      at: now,
    };
    this.requests = [...this.requests, req];
    this.emitRequests();
    this.onChange();
  }

  private consumeOffer(): void {
    this.offer = null;
    if (this.requests.length > 0) {
      this.requests = [];
      this.emitRequests();
    }
    this.onChange();
  }

  beginPairing(): PairingInfo | null {
    if (this.role !== 'primary' || this.stopped) return null;
    const secret = randomBytes(24);
    const expiresAt = this.now() + OFFER_TTL_MS;
    const offer: PairOffer = {
      v: 1,
      u: this.options.userId,
      n: this.options.username,
      p: this.local.id,
      k: b64u(this.local.pub),
      s: b64u(secret),
      e: expiresAt,
    };
    const code = encodePairOffer(offer);
    const base = this.options.baseUrl ?? (typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '');
    this.offer = { code, secret, expiresAt };
    this.onChange();
    return { code, link: pairLink(base, code), expiresAt };
  }

  cancelPairing(): void {
    if (this.role !== 'primary') return;
    if (this.offer || this.requests.length > 0) {
      this.offer = null;
      this.requests = [];
      this.emitRequests();
      this.onChange();
    }
  }

  async rejectPairing(reqId: string): Promise<void> {
    if (this.role !== 'primary') return;
    const req = this.requests.find((r) => r.reqId === reqId);
    if (!req) return;
    this.requests = this.requests.filter((r) => r.reqId !== reqId);
    if (this.offer) this.offer = null;
    this.emitRequests();
    this.onChange();
    await this.link.send(req.device.id, req.device.pub, { t: 'pair-no', reason: 'rejected' });
  }

  async acceptPairing(reqId: string): Promise<TransferResult> {
    if (this.role !== 'primary' || this.stopped || !this.vault || this.outgoing || this.pendingAccept.has(reqId)) {
      return { ok: false, error: 'busy' };
    }
    const req = this.requests.find((r) => r.reqId === reqId);
    if (!req) return { ok: false, error: 'missing' };
    const id = req.device.id;
    this.pendingAccept.add(reqId);
    this.requests = this.requests.filter((r) => r.reqId !== reqId);
    this.emitRequests();
    const now = this.now();
    const rec: DeviceRecord = {
      id,
      pub: req.device.pub,
      name: req.device.name,
      platform: req.device.platform,
      role: 'linked',
      addedAt: now,
      lastSeenAt: now,
    };
    try {
      await this.vault.put(REG_TABLE, rec.id, rec);
      this.records = await readRegistry(this.vault);
      this.markOnline(id);
      this.onChange();
      await this.link.send(rec.id, rec.pub, { t: 'pair-ok' });
      const dump = await this.vault.dump();
      if (this.outgoing) throw new Error('busy');
      const res = await this.startTransfer(newTx(), rec.id, rec.pub, 'pair', dump);
      if (!res.ok) {
        await this.removeDeviceRecord(rec.id);
        return res;
      }
      this.consumeOffer();
      await this.broadcastRegistry();
      return res;
    } catch (e) {
      await this.removeDeviceRecord(rec.id).catch(() => undefined);
      return { ok: false, error: e instanceof Error ? e.message : 'errore' };
    } finally {
      this.pendingAccept.delete(reqId);
    }
  }

  private async removeDeviceRecord(id: string): Promise<void> {
    if (!this.vault) return;
    if (this.records.some((r) => r.id === id)) await this.vault.delete(REG_TABLE, id);
    this.records = this.records.filter((r) => r.id !== id);
    this.online.delete(id);
    this.onChange();
  }

  private async broadcastRegistry(): Promise<void> {
    if (this.role !== 'primary' || this.stopped || !this.vault) return;
    this.records = [...(await readRegistry(this.vault))];
    const self = this.records.find((r) => r.id === this.local.id);
    if (self && self.role !== 'primary') {
      await this.vault.put(REG_TABLE, self.id, { ...self, role: 'primary' });
      self.role = 'primary';
    }
    const devices = this.records.map((r) => ({ id: r.id, pub: b64u(r.pub), name: r.name, role: r.role }));
    for (const r of this.records) {
      if (r.id === this.local.id) continue;
      await this.link.send(r.id, r.pub, { t: 'registry', primary: { id: this.local.id, pub: b64u(this.local.pub) }, devices, name: this.local.name });
    }
    this.onChange();
  }

  async renameDevice(id: string, rawName: string): Promise<boolean> {
    if (this.role !== 'primary' || !this.vault) return false;
    const name = cleanDeviceText(rawName, DEVICE_NAME_MAX);
    if (name.length === 0) return false;
    const rec = this.records.find((r) => r.id === id);
    if (!rec) return false;
    const next: DeviceRecord = { ...rec, name };
    await this.vault.put(REG_TABLE, id, next);
    if (id === this.local.id) {
      this.local = { ...this.local, name };
      if (this.keyStore) saveLocalDevice(this.keyStore, this.local);
    }
    this.records = this.records.map((r) => (r.id === id ? next : r));
    this.onChange();
    await this.broadcastRegistry();
    return true;
  }

  async revokeDevice(id: string): Promise<boolean> {
    if (this.role !== 'primary' || !this.vault || this.stopped) return false;
    if (id === this.local.id) return false;
    const rec = this.records.find((r) => r.id === id);
    if (!rec) return false;
    await this.vault.delete(REG_TABLE, id);
    this.records = this.records.filter((r) => r.id !== id);
    this.online.delete(id);
    this.requests = this.requests.filter((r) => r.device.id !== id);
    const old = this.revoking.get(id);
    if (old?.timer) clearInterval(old.timer);
    const rev: Revoking = { pub: rec.pub, timer: null, until: Date.now() + REVOKED_FOR_MS, lastSentAt: 0 };
    rev.timer = setInterval(() => {
      const cur = this.revoking.get(id);
      if (!cur) return;
      if (Date.now() > cur.until || this.stopped) {
        if (cur.timer) clearInterval(cur.timer);
        this.revoking.delete(id);
        return;
      }
      if (this.linkState === 'online') void this.link.send(id, cur.pub, { t: 'revoked' }).catch(() => undefined);
    }, REVOKED_RETRY_MS);
    this.revoking.set(id, rev);
    this.onChange();
    await this.link.send(id, rec.pub, { t: 'revoked' });
    await this.broadcastRegistry();
    return true;
  }

  async promoteDevice(id: string): Promise<TransferResult> {
    if (this.role !== 'primary' || !this.vault || this.stopped) return { ok: false, error: 'busy' };
    if (this.outgoing || this.promoteWait) return { ok: false, error: 'busy' };
    if (id === this.local.id) return { ok: false, error: 'self' };
    const target = this.records.find((r) => r.id === id);
    const self = this.records.find((r) => r.id === this.local.id);
    if (!target || !self || target.role !== 'linked') return { ok: false, error: 'missing' };
    if (!this.isOnline(id)) return { ok: false, error: 'offline' };
    const tx = newTx();
    const asked = await this.link.send(id, target.pub, { t: 'promote-ask', tx });
    if (!asked) return { ok: false, error: 'offline' };
    const ready = await new Promise<{ ok: boolean; reason?: string }>((resolve) => {
      const timer = setTimeout(() => {
        if (this.promoteWait && this.promoteWait.tx === tx) this.promoteWait = null;
        resolve({ ok: false, reason: 'timeout' });
      }, PROMOTE_WAIT_MS);
      this.promoteWait = { tx, resolve, timer };
    });
    if (!ready.ok) return { ok: false, error: ready.reason ?? 'no' };
    if (this.stopped || !this.vault) return { ok: false, error: 'stopped' };
    if (this.outgoing) return { ok: false, error: 'busy' };
    try {
      await this.hooks.pauseAccount?.();
    } catch {
    }
    const now = this.now();
    const newSelf: DeviceRecord = { ...self, role: 'linked', lastSeenAt: now };
    const newTarget: DeviceRecord = { ...target, role: 'primary', lastSeenAt: now };
    let committed = false;
    try {
      await this.vault.batch([
        { table: REG_TABLE, id: self.id, value: newSelf },
        { table: REG_TABLE, id: target.id, value: newTarget },
      ]);
      committed = true;
      this.records = await readRegistry(this.vault);
      const dump = await this.vault.dump();
      if (this.outgoing) throw new Error('busy');
      const res = await this.startTransfer(tx, target.id, target.pub, 'promote', dump);
      if (!res.ok) throw new Error(res.error ?? 'transfer');
      const nextLocal: LocalDevice = { ...this.local, role: 'linked', primary: { id: target.id, pub: target.pub }, paired: true };
      this.local = nextLocal;
      if (this.keyStore) saveLocalDevice(this.keyStore, nextLocal);
      this.onChange();
      for (const r of this.records) {
        if (r.id === self.id || r.id === target.id) continue;
        void this.link
          .send(r.id, r.pub, {
            t: 'registry',
            primary: { id: target.id, pub: b64u(target.pub) },
            devices: this.records.map((x) => ({ id: x.id, pub: b64u(x.pub), name: x.name, role: x.role })),
            name: target.name,
          })
          .catch(() => undefined);
      }
      this.offer = null;
      this.requests = [];
      this.emitRequests();
      try {
        this.hooks.onYielded?.(this.options.username);
      } catch {
      }
      return { ok: true };
    } catch (e) {
      if (committed && this.vault) {
        await this.vault
          .batch([
            { table: REG_TABLE, id: self.id, value: self },
            { table: REG_TABLE, id: target.id, value: target },
          ])
          .catch(() => undefined);
        this.records = await readRegistry(this.vault).catch(() => this.records);
      }
      try {
        await this.hooks.resumeAccount?.();
      } catch {
      }
      this.onChange();
      return { ok: false, error: e instanceof Error ? e.message : 'errore' };
    }
  }

  private startTransfer(tx: string, to: string, toPub: Bytes, kind: 'pair' | 'promote', bytes: Bytes): Promise<TransferResult> {
    const chunks: Bytes[] = [];
    for (let off = 0; off < bytes.length; off += DUMP_CHUNK_BYTES) chunks.push(bytes.subarray(off, Math.min(bytes.length, off + DUMP_CHUNK_BYTES)));
    if (chunks.length === 0) chunks.push(new Uint8Array(0));
    return new Promise((resolve) => {
      const out: Outgoing = {
        tx,
        to,
        toPub,
        kind,
        chunks,
        size: bytes.length,
        sha: b64u(sha256(bytes)),
        beginSent: false,
        next: 0,
        sent: new Map(),
        endSentAt: 0,
        deadline: Date.now() + (kind === 'promote' ? PROMOTE_TIMEOUT_MS : SEND_TIMEOUT_MS),
        pumpTimer: null,
        resolve,
      };
      out.pumpTimer = setInterval(() => void this.pump(), PUMP_MS);
      this.outgoing = out;
      void this.pump();
    });
  }

  private finishTransfer(out: Outgoing, result: TransferResult): void {
    if (out.pumpTimer) clearInterval(out.pumpTimer);
    out.pumpTimer = null;
    if (this.outgoing === out) this.outgoing = null;
    out.resolve(result);
  }

  private async sendPart(out: Outgoing, i: number): Promise<boolean> {
    const chunk = out.chunks[i];
    if (!chunk) return false;
    return this.link.send(out.to, out.toPub, { t: 'state-part', tx: out.tx, i, d: b64u(chunk) });
  }

  private async pump(): Promise<void> {
    const out = this.outgoing;
    if (!out || this.pumping || this.stopped) return;
    this.pumping = true;
    try {
      if (Date.now() > out.deadline) {
        this.finishTransfer(out, { ok: false, error: 'timeout' });
        return;
      }
      if (this.linkState !== 'online') return;
      if (!out.beginSent) {
        out.beginSent = true;
        const ok = await this.link.send(out.to, out.toPub, {
          t: 'state-begin',
          tx: out.tx,
          kind: out.kind,
          total: out.chunks.length,
          size: out.size,
          sha: out.sha,
        });
        if (!ok) {
          out.beginSent = false;
          return;
        }
      }
      if (this.outgoing !== out) return;
      while (out.next < out.chunks.length && out.sent.size < WINDOW) {
        const i = out.next;
        const ok = await this.sendPart(out, i);
        if (this.outgoing !== out) return;
        if (!ok) break;
        out.next = i + 1;
        out.sent.set(i, Date.now());
      }
      if (this.outgoing !== out) return;
      for (const [i, at] of [...out.sent]) {
        if (this.outgoing !== out) return;
        if (Date.now() - at > ACK_TIMEOUT_MS) {
          const ok = await this.sendPart(out, i);
          if (this.outgoing !== out) return;
          if (ok) out.sent.set(i, Date.now());
          else break;
        }
      }
      if (this.outgoing !== out) return;
      if (out.next >= out.chunks.length && out.sent.size === 0) {
        const t = Date.now();
        if (out.endSentAt === 0 || t - out.endSentAt > ACK_TIMEOUT_MS) {
          out.endSentAt = t;
          await this.link.send(out.to, out.toPub, { t: 'state-end', tx: out.tx });
        }
      }
    } catch {
    } finally {
      this.pumping = false;
    }
  }

  private async onLinkedMessage(msg: { t: string; from: string; pub: Bytes; inner: Record<string, unknown> }): Promise<void> {
    const primary = this.local.primary;
    if (!primary) return;
    if (msg.from !== primary.id || !ctEqual(msg.pub, primary.pub)) return;
    const m = msg.inner;
    try {
      switch (msg.t) {
        case 'pair-ok': {
          const ap = this.awaitingPair;
          if (!ap) return;
          ap.answered = true;
          if (ap.timer) clearInterval(ap.timer);
          ap.timer = null;
          this.emitLinked({ type: 'pair-receiving' });
          return;
        }
        case 'pair-no': {
          const ap = this.awaitingPair;
          if (!ap) return;
          const reason = text(m.reason, 32) ?? 'rejected';
          if (ap.answered && reason !== 'rejected') return;
          if (ap.timer) clearInterval(ap.timer);
          ap.timer = null;
          this.awaitingPair = null;
          this.emitLinked({ type: 'pair-rejected', reason });
          return;
        }
        case 'state-begin':
          await this.linkedOnBegin(m);
          return;
        case 'state-part':
          await this.linkedOnPart(m);
          return;
        case 'state-end':
          await this.linkedOnEnd(m);
          return;
        case 'promote-ask':
          await this.linkedOnPromoteAsk(m);
          return;
        case 'revoked':
          if (!this.paired) return;
          await this.linkedOnRevoked();
          return;
        case 'registry':
          this.linkedOnRegistry(m);
          return;
        case 'presence':
          await this.link.send(msg.from, msg.pub, { t: 'presence-ok' });
          return;
        case 'presence-ok':
          this.markOnline(msg.from);
          return;
        default:
          return;
      }
    } catch {
    }
  }

  private linkedOnRegistry(m: Record<string, unknown>): void {
    const primary = m.primary;
    if (typeof primary !== 'object' || primary === null) return;
    const p = primary as Record<string, unknown>;
    const id = text(p.id, 64);
    const pub = b64uField(p.pub, 32);
    if (!id || !ID_RE.test(id) || !pub || fingerprintOf(pub) !== id) return;
    if (id === this.local.id) return;
    const cur = this.local.primary;
    if (id === cur?.id && ctEqual(pub, cur.pub)) return;
    this.local = { ...this.local, primary: { id, pub } };
    if (this.keyStore) saveLocalDevice(this.keyStore, this.local);
    this.onChange();
  }

  private async linkedOnPromoteAsk(m: Record<string, unknown>): Promise<void> {
    const tx = text(m.tx, 64);
    if (!tx || !TX_RE.test(tx)) return;
    if (this.local.role !== 'linked' || !this.options.resolveUnlockPass) {
      await this.link.send(this.local.primary!.id, this.local.primary!.pub, { t: 'promote-no', tx, reason: 'unavailable' });
      return;
    }
    let pass: string | null = null;
    try {
      pass = await this.options.resolveUnlockPass();
    } catch {
      pass = null;
    }
    if (!pass) {
      await this.link.send(this.local.primary!.id, this.local.primary!.pub, { t: 'promote-no', tx, reason: 'locked' });
      return;
    }
    this.promotePass = { tx, pass };
    await this.link.send(this.local.primary!.id, this.local.primary!.pub, { t: 'promote-ready', tx });
  }

  private async linkedOnRevoked(): Promise<void> {
    const primary = this.local.primary;
    if (primary) await this.link.send(primary.id, primary.pub, { t: 'revoked-ack' }).catch(() => undefined);
    await this.wipeLocal();
    this.emitLinked({ type: 'revoked' });
    this.stop();
  }

  private async wipeLocal(): Promise<void> {
    const username = this.local.username;
    try {
      await this.vaults.destroy(username);
    } catch {
    }
    if (this.keyStore) {
      const last = loadLastDeviceUsername(this.keyStore);
      if (last !== null && last.normalize('NFKC').trim().toLowerCase() === username.normalize('NFKC').trim().toLowerCase()) setLastDeviceUsername(this.keyStore, null);
      removeLocalDevice(this.keyStore, username);
    }
  }

  private async linkedOnBegin(m: Record<string, unknown>): Promise<void> {
    const tx = text(m.tx, 64);
    const kind = m.kind === 'pair' || m.kind === 'promote' ? m.kind : null;
    const total = int(m.total, 1, MAX_CHUNKS);
    const size = int(m.size, 0, MAX_DUMP_BYTES);
    const sha = text(m.sha, 64);
    const primary = this.local.primary!;
    if (!tx || !TX_RE.test(tx) || !kind || total === null || size === null || !sha || !/^[A-Za-z0-9_-]{43}$/.test(sha)) return;
    if (kind === 'promote' && this.local.role !== 'linked') return;
    if (this.incoming && this.incoming.tx === tx && !this.incoming.importing) {
      this.incoming.startedAt = Date.now();
      return;
    }
    if (this.incoming?.importing) return;
    if (this.lastDone && this.lastDone.tx === tx) {
      if (this.lastDone.kind === 'pair' || this.lastDone.kind === 'promote') {
        await this.link.send(primary.id, primary.pub, { t: 'state-done', tx, ok: true });
      }
      return;
    }
    if (kind === 'promote') {
      if (!this.promotePass || this.promotePass.tx !== tx) {
        await this.link.send(primary.id, primary.pub, { t: 'state-done', tx, ok: false, error: 'not-ready' });
        return;
      }
    } else if (this.awaitingPair) {
      this.awaitingPair.answered = true;
    }
    this.incoming = { tx, kind, total, size, sha, parts: new Map(), received: 0, startedAt: Date.now(), importing: false };
    if (kind === 'promote') this.emitLinked({ type: 'promote-importing' });
  }

  private async linkedOnPart(m: Record<string, unknown>): Promise<void> {
    const primary = this.local.primary!;
    const tx = text(m.tx, 64);
    const i = int(m.i, 0, MAX_CHUNKS - 1);
    if (!tx || i === null) return;
    if (this.lastDone && this.lastDone.tx === tx) {
      await this.link.send(primary.id, primary.pub, { t: 'state-ack', tx, i });
      return;
    }
    const inc = this.incoming;
    if (!inc || inc.tx !== tx || inc.importing || i >= inc.total) return;
    if (!inc.parts.has(i)) {
      if (typeof m.d !== 'string' || m.d.length === 0 || m.d.length > DUMP_CHUNK_BYTES * 2 + 16) return;
      let raw: Bytes;
      try {
        raw = fromB64u(m.d);
      } catch {
        return;
      }
      if (raw.length === 0 || raw.length > DUMP_CHUNK_BYTES) return;
      inc.parts.set(i, raw);
      inc.received++;
    }
    inc.startedAt = Date.now();
    await this.link.send(primary.id, primary.pub, { t: 'state-ack', tx, i });
  }

  private async linkedOnEnd(m: Record<string, unknown>): Promise<void> {
    const primary = this.local.primary!;
    const tx = text(m.tx, 64);
    if (!tx) return;
    if (this.lastDone && this.lastDone.tx === tx) {
      await this.link.send(primary.id, primary.pub, { t: 'state-done', tx, ok: true });
      return;
    }
    const inc = this.incoming;
    if (!inc || inc.tx !== tx || inc.importing) return;
    inc.importing = true;
    let reply: { ok: boolean; error?: string } = { ok: false, error: 'invalid' };
    try {
      reply = await this.importIncoming(inc);
    } catch (e) {
      reply = { ok: false, error: e instanceof Error ? e.message.slice(0, 100) : 'errore' };
    }
    this.incoming = null;
    const pass = inc.kind === 'promote' ? (this.promotePass?.pass ?? '') : '';
    if (reply.ok) {
      this.lastDone = { tx, kind: inc.kind };
      if (inc.kind === 'promote') this.promotePass = null;
      this.awaitingPair = null;
    } else if (inc.kind === 'promote') {
      this.promotePass = null;
    }
    await this.link.send(primary.id, primary.pub, {
      t: 'state-done',
      tx,
      ok: reply.ok,
      ...(reply.error ? { error: reply.error } : {}),
    });
    if (reply.ok) this.afterImport(inc, pass);
  }

  private async importIncoming(inc: Incoming): Promise<{ ok: boolean; error?: string }> {
    if (inc.parts.size !== inc.total || inc.received !== inc.total) return { ok: false, error: 'incomplete' };
    const parts: Bytes[] = [];
    let total = 0;
    for (let i = 0; i < inc.total; i++) {
      const p = inc.parts.get(i);
      if (!p) return { ok: false, error: 'incomplete' };
      parts.push(p);
      total += p.length;
    }
    if (total !== inc.size) return { ok: false, error: 'size' };
    const bytes = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      bytes.set(p, off);
      off += p.length;
    }
    if (b64u(sha256(bytes)) !== inc.sha) return { ok: false, error: 'checksum' };
    const username = this.local.username;
    if (inc.kind === 'pair') {
      if (this.local.role !== 'linked' && !this.awaitingPair) return { ok: false, error: 'state' };
      const pass = this.local.localPass;
      if (!pass) return { ok: false, error: 'state' };
      await this.vaults.destroy(username).catch(() => undefined);
      const vault = await this.vaults.create(username, pass);
      try {
        await vault.replaceFromDump(bytes);
      } finally {
        vault.lock();
      }
      return { ok: true };
    }
    if (inc.kind === 'promote') {
      const pp = this.promotePass;
      if (!pp || pp.tx !== inc.tx) return { ok: false, error: 'not-ready' };
      const pass = pp.pass;
      let vault: Vault;
      try {
        vault = await this.vaults.unlock(username, pass);
      } catch (e) {
        return { ok: false, error: e instanceof Error && e.name === 'VaultBusyError' ? 'busy' : 'unlock' };
      }
      try {
        await vault.replaceFromDump(bytes);
      } finally {
        vault.lock();
      }
      const nextLocal: LocalDevice = { ...this.local, role: 'primary', localPass: pass };
      delete nextLocal.primary;
      delete nextLocal.paired;
      this.local = nextLocal;
      if (this.keyStore) saveLocalDevice(this.keyStore, nextLocal);
      return { ok: true };
    }
    return { ok: false, error: 'kind' };
  }

  private afterImport(inc: Incoming, pass: string): void {
    const username = this.local.username;
    if (inc.kind === 'pair') {
      this.paired = true;
      this.local = { ...this.local, paired: true };
      if (this.keyStore) {
        saveLocalDevice(this.keyStore, this.local);
        setLastDeviceUsername(this.keyStore, username);
      }
      this.onChange();
      this.emitLinked({ type: 'paired', username });
      void this.sendPresenceToPrimary().catch(() => undefined);
      return;
    }
    this.stop();
    this.emitLinked({ type: 'promoted', username, password: pass });
  }

  async pair(text: string): Promise<'sent' | 'invalid' | 'busy'> {
    if (this.role !== 'linked' || this.stopped) return 'invalid';
    if (this.awaitingPair || this.incoming) return 'busy';
    const offer = decodePairOffer(text);
    if (!offer) return 'invalid';
    const now = this.now();
    if (now >= offer.e) return 'invalid';
    if (offer.p === this.local.id) return 'invalid';
    const secret = fromB64u(offer.s);
    this.local = { ...this.local, username: offer.n, primary: { id: offer.p, pub: fromB64u(offer.k) } };
    if (this.keyStore) saveLocalDevice(this.keyStore, this.local);
    const ap: AwaitingPair = { offer, secret, startedAt: Date.now(), timer: null, answered: false };
    this.awaitingPair = ap;
    this.onChange();
    this.emitLinked({ type: 'pair-sent' });
    const sendPair = async (): Promise<void> => {
      const cur = this.awaitingPair;
      if (!cur || cur !== ap || this.stopped) return;
      if (cur.answered) return;
      if (Date.now() - cur.startedAt > PAIR_TIMEOUT_MS) {
        if (cur.timer) clearInterval(cur.timer);
        cur.timer = null;
        this.awaitingPair = null;
        this.emitLinked({ type: 'pair-timeout' });
        return;
      }
      if (this.linkState !== 'online') return;
      await this.link
        .send(offer.p, fromB64u(offer.k), {
          t: 'pair',
          acct: offer.u,
          sec: b64u(secret),
          dev: { id: this.local.id, pub: b64u(this.local.pub), name: this.local.name, platform: this.local.platform },
        })
        .catch(() => undefined);
    };
    ap.timer = setInterval(() => void sendPair(), PAIR_RETRY_MS);
    void sendPair();
    return 'sent';
  }

  cancelPair(): void {
    if (this.awaitingPair) {
      if (this.awaitingPair.timer) clearInterval(this.awaitingPair.timer);
      this.awaitingPair.timer = null;
      this.awaitingPair = null;
    }
    this.incoming = null;
    this.emitLinked({ type: 'state', state: this.linkState });
  }

}
