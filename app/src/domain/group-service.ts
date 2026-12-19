import { b64, fromB64 } from '../core/bytes.js';
import type { Storage, VaultOp } from '../core/storage.js';
import { UserError } from './errors.js';
import {
  GROUP_COLORS,
  GROUP_ICONS,
  GROUP_LIMITS,
  GROUP_PIC_MIMES,
  canManageGroup,
  canModerate,
  canPostInChannel,
  isSafeReactionKey,
  roleRank,
  sanitizeChannelSlug,
  type Group,
  type GroupChannel,
  type GroupChannelKind,
  type GroupMember,
  type GroupMessage,
  type GroupPacket,
  type GroupPicMime,
  type GroupPoll,
  type GroupReplyRef,
  type GroupRole,
  type WireGroupChannel,
  type WireGroupMember,
  sniffPicMime,
} from './groups.js';
import { cleanText } from './sanitize.js';
import { groupMsgTable, pad10 } from './tables.js';
import type { Contact, Kind } from './types.js';
import { newId16 } from './wire.js';

export interface GroupServiceHost {
  storage: Storage;
  selfId: string;
  selfKind: Kind;
  selfName: () => string;
  now: () => number;
  getContact: (id: string) => Contact | undefined;
  fanout: (recipientIds: string[], packet: GroupPacket) => Promise<void>;
  onGroupsChanged: () => void;
  onMessagesChanged: (groupId: string) => void;
  onNotice: (level: 'info' | 'warn', text: string) => void;
}

export interface GroupPicture {
  mime: string;
  data: Uint8Array;
}

export interface CreateGroupInput {
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  pic?: GroupPicture | null;
  memberIds: string[];
  initialChannels?: Array<{ name: string; topic?: string; kind?: GroupChannelKind }>;
}

function cleanPicture(pic: GroupPicture): { mime: GroupPicMime; data: Uint8Array } {
  const real = sniffPicMime(pic.data);
  if (!real || real !== pic.mime || !(GROUP_PIC_MIMES as readonly string[]).includes(pic.mime)) {
    throw new UserError("Formato immagine non supportato per l'icona (usa JPEG, PNG o WebP).");
  }
  if (pic.data.length > GROUP_LIMITS.maxPicBytes) {
    throw new UserError(`Icona troppo grande (massimo ${GROUP_LIMITS.maxPicBytes / 1024} KB).`);
  }
  return { mime: real, data: new Uint8Array(pic.data) };
}

function decodePicture(data: string, mime: string): { mime: GroupPicMime; data: Uint8Array } | null {
  if (!(GROUP_PIC_MIMES as readonly string[]).includes(mime)) return null;
  let bytes: Uint8Array;
  try {
    bytes = fromB64(data);
  } catch {
    return null;
  }
  if (bytes.length === 0 || bytes.length > GROUP_LIMITS.maxPicBytes) return null;
  if (sniffPicMime(bytes) !== mime) return null;
  return { mime: mime as GroupPicMime, data: bytes };
}

export interface CreateChannelInput {
  name: string;
  topic?: string;
  kind?: GroupChannelKind;
  slowmodeSec?: number;
  ttlSec?: number;
}

export interface CreatePollInput {
  question: string;
  options: string[];
  multiple?: boolean;
  anonymous?: boolean;
}

function cleanName(raw: string, max: number): string {
  return cleanText(raw, max).replace(/\s+/g, ' ').trim();
}

function previewText(text: string): string {
  return [...text.replace(/\s+/g, ' ')].slice(0, 60).join('');
}

function toWireMembers(members: GroupMember[]): WireGroupMember[] {
  return members.map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    joinedAt: m.joinedAt,
    ...(m.customRole ? { customRole: m.customRole } : {}),
  }));
}

function toWireChannels(channels: GroupChannel[]): WireGroupChannel[] {
  return channels.map((c) => ({
    id: c.id,
    name: c.name,
    topic: c.topic,
    kind: c.kind,
    slowmodeSec: c.slowmodeSec,
    ttlSec: c.ttlSec,
  }));
}

function syncBase(g: Group): Extract<GroupPacket, { op: 'sync' }> {
  return {
    op: 'sync',
    gid: g.id,
    rev: g.rev,
    name: g.name,
    description: g.description,
    icon: g.icon,
    color: g.color,
    createdAt: g.createdAt,
    defaultChannelId: g.defaultChannelId,
    members: toWireMembers(g.members),
    channels: toWireChannels(g.channels),
  };
}

export class GroupService {
  private readonly groups = new Map<string, Group>();
  private readonly lastPostAt = new Map<string, number>();

  constructor(private readonly host: GroupServiceHost) {}

  async load(): Promise<void> {
    const list = await this.host.storage.list<Group>('groups');
    this.groups.clear();
    for (const g of list) this.groups.set(g.id, g);
  }

  listGroups(): Group[] {
    return [...this.groups.values()]
      .map((g) => structuredClone(g))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  getGroup(groupId: string): Group | undefined {
    const g = this.groups.get(groupId);
    return g ? structuredClone(g) : undefined;
  }

  async getMessages(groupId: string, channelId?: string, opts?: { limit?: number }): Promise<GroupMessage[]> {
    const rows = await this.host.storage.list<GroupMessage>(groupMsgTable(groupId));
    const now = this.host.now();
    const expiredOps: VaultOp[] = [];
    const alive: GroupMessage[] = [];
    for (const m of rows) {
      if (m.expiresAt !== undefined && m.expiresAt <= now) {
        expiredOps.push({ table: groupMsgTable(groupId), id: pad10(m.seq), delete: true });
        continue;
      }
      if (!channelId || m.channelId === channelId) alive.push(m);
    }
    if (expiredOps.length > 0) {
      await this.host.storage.batch(expiredOps).catch(() => undefined);
    }
    const limit = opts?.limit ?? 500;
    return alive.slice(-limit);
  }

  private ensureNotGuest(): void {
    if (this.host.selfKind === 'guest') {
      throw new UserError('Gli account ospite possono usare solo chat di testo 1-a-1.');
    }
  }

  private requireGroup(groupId: string): Group {
    const g = this.groups.get(groupId);
    if (!g) throw new UserError('Gruppo non trovato.');
    return g;
  }

  private myMember(g: Group): GroupMember {
    const me = g.members.find((m) => m.id === this.host.selfId);
    if (!me) throw new UserError('Non fai più parte di questo gruppo.');
    return me;
  }

  private otherMemberIds(g: Group): string[] {
    return g.members
      .filter((m) => m.id !== this.host.selfId)
      .map((m) => m.id)
      .filter((id) => {
        const c = this.host.getContact(id);
        return c !== undefined && c.state === 'active' && c.kind !== 'guest';
      });
  }

  private async saveGroup(g: Group, extraOps: VaultOp[] = []): Promise<void> {
    await this.host.storage.batch([{ table: 'groups', id: g.id, value: g }, ...extraOps]);
    this.groups.set(g.id, g);
    this.host.onGroupsChanged();
  }

  private async syncPacket(g: Group): Promise<GroupPacket> {
    const base = syncBase(g);
    if (g.hasPic) {
      const row = await this.host.storage.get<{ mime: GroupPicMime; data: Uint8Array }>('group-img', g.id);
      if (row && row.data.length > 0) return { ...base, pic: b64(row.data), picMime: row.mime };
    }
    return { ...base, clearPic: true };
  }

  private async findMessageById(groupId: string, msgId: string): Promise<GroupMessage | undefined> {
    const rows = await this.host.storage.list<GroupMessage>(groupMsgTable(groupId));
    return rows.find((m) => m.id === msgId);
  }

  private async appendMessage(
    g: Group,
    ch: GroupChannel,
    msg: Omit<GroupMessage, 'seq'>,
    opts: { countUnread: boolean },
  ): Promise<GroupMessage> {
    const seq = g.nextSeq;
    g.nextSeq = seq + 1;
    const full: GroupMessage = { ...msg, seq };
    const p = full.kind === 'poll' && full.poll ? `📊 ${previewText(full.poll.question)}` : previewText(full.text);
    ch.lastActivityAt = full.ts;
    ch.lastPreview = p;
    if (opts.countUnread) ch.unread += 1;
    g.lastActivityAt = Math.max(g.lastActivityAt, full.ts);
    g.lastPreview = `#${ch.name}: ${p}`;
    g.unread = g.channels.reduce((acc, c) => acc + c.unread, 0);
    await this.saveGroup(g, [{ table: groupMsgTable(g.id), id: pad10(seq), value: full }]);
    this.host.onMessagesChanged(g.id);
    return full;
  }

  async createGroup(input: CreateGroupInput): Promise<Group> {
    this.ensureNotGuest();
    const name = cleanName(input.name, GROUP_LIMITS.maxNameChars);
    if (!name) throw new UserError('Inserisci un nome per il gruppo.');
    const description = cleanText(input.description ?? '', GROUP_LIMITS.maxDescChars);
    const icon = (input.icon ?? '').trim().slice(0, 8) || GROUP_ICONS[0];
    const color = /^#[0-9a-fA-F]{6}$/.test(input.color ?? '') ? input.color! : GROUP_COLORS[0];
    const pic = input.pic ? cleanPicture(input.pic) : null;
    const now = this.host.now();

    const members: GroupMember[] = [
      { id: this.host.selfId, name: this.host.selfName(), role: 'owner', joinedAt: now },
    ];
    const seen = new Set<string>([this.host.selfId]);
    for (const id of input.memberIds) {
      if (seen.has(id)) continue;
      if (members.length >= GROUP_LIMITS.maxMembers) break;
      const c = this.host.getContact(id);
      if (!c || c.state !== 'active' || c.kind === 'guest') continue;
      seen.add(id);
      members.push({ id: c.id, name: c.alias || c.name, role: 'member', joinedAt: now });
    }

    const rawChannels =
      input.initialChannels && input.initialChannels.length > 0
        ? input.initialChannels.slice(0, GROUP_LIMITS.maxChannels)
        : [
            { name: 'generale', topic: 'Chat principale del gruppo', kind: 'text' as const },
            { name: 'annunci', topic: 'Comunicazioni importanti dagli admin', kind: 'announcements' as const },
          ];

    const channels: GroupChannel[] = rawChannels.map((ch) => ({
      id: newId16().text,
      name: sanitizeChannelSlug(ch.name),
      topic: cleanText(ch.topic ?? '', GROUP_LIMITS.maxTopicChars),
      kind: ch.kind ?? 'text',
      slowmodeSec: 0,
      ttlSec: 0,
      pinnedIds: [],
      unread: 0,
      lastPreview: '',
      lastActivityAt: now,
    }));

    const group: Group = {
      id: newId16().text,
      name,
      description,
      icon,
      color,
      hasPic: pic !== null,
      createdAt: now,
      rev: 1,
      members,
      channels,
      defaultChannelId: channels[0]!.id,
      lastActivityAt: now,
      lastPreview: 'Gruppo creato',
      unread: 0,
      nextSeq: 1,
      muted: false,
    };

    const sysMsg: GroupMessage = {
      id: newId16().text,
      seq: 1,
      channelId: group.defaultChannelId,
      authorId: this.host.selfId,
      authorName: this.host.selfName(),
      ts: now,
      kind: 'system',
      text: `${this.host.selfName()} ha creato il gruppo «${name}».`,
      reactions: {},
    };
    group.nextSeq = 2;

    const picOp: VaultOp[] = pic ? [{ table: 'group-img', id: group.id, value: { mime: pic.mime, data: pic.data } }] : [];
    await this.saveGroup(group, [{ table: groupMsgTable(group.id), id: pad10(1), value: sysMsg }, ...picOp]);
    this.host.onMessagesChanged(group.id);
    await this.host.fanout(this.otherMemberIds(group), await this.syncPacket(group));
    return structuredClone(group);
  }

  async updateGroup(
    groupId: string,
    patch: { name?: string; description?: string; icon?: string; color?: string; pic?: GroupPicture | null },
  ): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canManageGroup(me.role)) throw new UserError('Solo proprietario e admin possono modificare il gruppo.');
    if (patch.name !== undefined) {
      const n = cleanName(patch.name, GROUP_LIMITS.maxNameChars);
      if (!n) throw new UserError('Il nome del gruppo non può essere vuoto.');
      g.name = n;
    }
    if (patch.description !== undefined) g.description = cleanText(patch.description, GROUP_LIMITS.maxDescChars);
    if (patch.icon !== undefined && patch.icon.trim()) g.icon = patch.icon.trim().slice(0, 8);
    if (patch.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(patch.color)) g.color = patch.color;
    const extra: VaultOp[] = [];
    if (patch.pic !== undefined) {
      if (patch.pic === null) {
        g.hasPic = false;
        extra.push({ table: 'group-img', id: g.id, delete: true });
      } else {
        const pic = cleanPicture(patch.pic);
        g.hasPic = true;
        extra.push({ table: 'group-img', id: g.id, value: { mime: pic.mime, data: pic.data } });
      }
    }
    g.rev += 1;
    await this.saveGroup(g, extra);
    await this.host.fanout(this.otherMemberIds(g), await this.syncPacket(g));
  }

  async addMember(groupId: string, contactId: string): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canManageGroup(me.role)) throw new UserError('Solo proprietario e admin possono aggiungere membri.');
    if (g.members.length >= GROUP_LIMITS.maxMembers) {
      throw new UserError(`Limite massimo di ${GROUP_LIMITS.maxMembers} membri raggiunto.`);
    }
    if (g.members.some((m) => m.id === contactId)) throw new UserError('Questo contatto è già nel gruppo.');
    const c = this.host.getContact(contactId);
    if (!c || c.state !== 'active') throw new UserError('Puoi aggiungere solo contatti attivi.');
    if (c.kind === 'guest') throw new UserError('Gli account ospite non possono entrare nei gruppi.');
    const now = this.host.now();
    g.members.push({ id: c.id, name: c.alias || c.name, role: 'member', joinedAt: now });
    g.rev += 1;
    const ch = g.channels.find((x) => x.id === g.defaultChannelId) ?? g.channels[0]!;
    await this.appendMessage(
      g,
      ch,
      {
        id: newId16().text,
        channelId: ch.id,
        authorId: this.host.selfId,
        authorName: this.host.selfName(),
        ts: now,
        kind: 'system',
        text: `${c.alias || c.name} è stato aggiunto al gruppo.`,
        reactions: {},
      },
      { countUnread: false },
    );
    await this.host.fanout(this.otherMemberIds(g), await this.syncPacket(g));
  }

  async removeMember(groupId: string, memberId: string): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canManageGroup(me.role)) throw new UserError('Solo proprietario e admin possono rimuovere membri.');
    if (memberId === this.host.selfId) throw new UserError('Per uscire usa «Esci dal gruppo».');
    const target = g.members.find((m) => m.id === memberId);
    if (!target) return;
    if (roleRank(target.role) >= roleRank(me.role)) {
      throw new UserError('Non puoi rimuovere un membro con ruolo uguale o superiore al tuo.');
    }
    const recipientsBefore = this.otherMemberIds(g);
    g.members = g.members.filter((m) => m.id !== memberId);
    g.rev += 1;
    const ch = g.channels.find((x) => x.id === g.defaultChannelId) ?? g.channels[0]!;
    await this.appendMessage(
      g,
      ch,
      {
        id: newId16().text,
        channelId: ch.id,
        authorId: this.host.selfId,
        authorName: this.host.selfName(),
        ts: this.host.now(),
        kind: 'system',
        text: `${target.name} è stato rimosso dal gruppo.`,
        reactions: {},
      },
      { countUnread: false },
    );
    await this.host.fanout(recipientsBefore, await this.syncPacket(g));
  }

  async setMemberRole(groupId: string, memberId: string, role: GroupRole, customRole?: string): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canManageGroup(me.role)) throw new UserError('Solo proprietario e admin possono gestire i ruoli.');
    const target = g.members.find((m) => m.id === memberId);
    if (!target) throw new UserError('Membro non trovato.');
    if (target.role === 'owner' && memberId !== this.host.selfId) {
      throw new UserError('Non puoi modificare il ruolo del proprietario.');
    }
    if (role === 'owner' && target.role !== 'owner') {
      throw new UserError('Il ruolo di proprietario non può essere assegnato ad altri.');
    }
    if (me.role !== 'owner' && (role === 'admin' || target.role === 'admin') && memberId !== this.host.selfId) {
      throw new UserError('Solo il proprietario può gestire gli admin.');
    }
    target.role = target.role === 'owner' ? 'owner' : role;
    if (customRole !== undefined) {
      const cleaned = cleanName(customRole, GROUP_LIMITS.maxCustomRoleChars);
      if (cleaned) target.customRole = cleaned;
      else delete target.customRole;
    }
    g.rev += 1;
    await this.saveGroup(g);
    await this.host.fanout(this.otherMemberIds(g), await this.syncPacket(g));
  }

  async createChannel(groupId: string, input: CreateChannelInput): Promise<GroupChannel> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canManageGroup(me.role)) throw new UserError('Solo proprietario e admin possono creare canali.');
    if (g.channels.length >= GROUP_LIMITS.maxChannels) {
      throw new UserError(`Puoi creare al massimo ${GROUP_LIMITS.maxChannels} canali.`);
    }
    const slug = sanitizeChannelSlug(input.name);
    if (g.channels.some((c) => c.name === slug)) {
      throw new UserError(`Esiste già un canale chiamato #${slug}.`);
    }
    const ch: GroupChannel = {
      id: newId16().text,
      name: slug,
      topic: cleanText(input.topic ?? '', GROUP_LIMITS.maxTopicChars),
      kind: input.kind ?? 'text',
      slowmodeSec: Math.max(0, Math.min(3600, Math.floor(input.slowmodeSec ?? 0))),
      ttlSec: Math.max(0, Math.min(30 * 86_400, Math.floor(input.ttlSec ?? 0))),
      pinnedIds: [],
      unread: 0,
      lastPreview: '',
      lastActivityAt: this.host.now(),
    };
    g.channels.push(ch);
    g.rev += 1;
    await this.saveGroup(g);
    await this.host.fanout(this.otherMemberIds(g), await this.syncPacket(g));
    return structuredClone(ch);
  }

  async updateChannel(
    groupId: string,
    channelId: string,
    patch: { name?: string; topic?: string; kind?: GroupChannelKind; slowmodeSec?: number; ttlSec?: number },
  ): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canManageGroup(me.role)) throw new UserError('Solo proprietario e admin possono modificare i canali.');
    const ch = g.channels.find((c) => c.id === channelId);
    if (!ch) throw new UserError('Canale non trovato.');
    if (patch.name !== undefined) {
      const slug = sanitizeChannelSlug(patch.name);
      if (g.channels.some((c) => c.id !== channelId && c.name === slug)) {
        throw new UserError(`Esiste già un canale chiamato #${slug}.`);
      }
      ch.name = slug;
    }
    if (patch.topic !== undefined) ch.topic = cleanText(patch.topic, GROUP_LIMITS.maxTopicChars);
    if (patch.kind !== undefined) ch.kind = patch.kind;
    if (patch.slowmodeSec !== undefined) ch.slowmodeSec = Math.max(0, Math.min(3600, Math.floor(patch.slowmodeSec)));
    if (patch.ttlSec !== undefined) ch.ttlSec = Math.max(0, Math.min(30 * 86_400, Math.floor(patch.ttlSec)));
    g.rev += 1;
    await this.saveGroup(g);
    await this.host.fanout(this.otherMemberIds(g), await this.syncPacket(g));
  }

  async deleteChannel(groupId: string, channelId: string): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canManageGroup(me.role)) throw new UserError('Solo proprietario e admin possono eliminare canali.');
    if (g.channels.length <= 1) throw new UserError('Il gruppo deve avere almeno un canale.');
    g.channels = g.channels.filter((c) => c.id !== channelId);
    if (g.defaultChannelId === channelId) g.defaultChannelId = g.channels[0]!.id;
    g.unread = g.channels.reduce((acc, c) => acc + c.unread, 0);
    g.rev += 1;
    await this.saveGroup(g);
    await this.host.fanout(this.otherMemberIds(g), await this.syncPacket(g));
  }

  async sendMessage(groupId: string, channelId: string, rawText: string, replyToId?: string): Promise<GroupMessage> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    const ch = g.channels.find((c) => c.id === channelId);
    if (!ch) throw new UserError('Canale non trovato.');
    if (!canPostInChannel(me.role, ch)) {
      throw new UserError('Solo proprietario e admin possono scrivere in questo canale annunci.');
    }
    const text = cleanText(rawText, GROUP_LIMITS.maxMessageChars);
    if (!text) throw new UserError('Scrivi qualcosa prima di inviare.');
    const now = this.host.now();
    if (ch.slowmodeSec > 0 && !canModerate(me.role)) {
      const key = `${g.id}:${ch.id}:${this.host.selfId}`;
      const last = this.lastPostAt.get(key) ?? 0;
      const wait = Math.ceil((last + ch.slowmodeSec * 1000 - now) / 1000);
      if (wait > 0) throw new UserError(`Modalità lenta attiva: attendi ancora ${wait}s.`);
      this.lastPostAt.set(key, now);
    }

    let replyTo: GroupReplyRef | undefined;
    if (replyToId) {
      const target = await this.findMessageById(g.id, replyToId);
      if (target && !target.deleted) {
        replyTo = {
          id: target.id,
          authorName: target.authorName,
          text: target.kind === 'poll' && target.poll ? `📊 ${previewText(target.poll.question)}` : previewText(target.text),
        };
      }
    }

    const expiresAt = ch.ttlSec > 0 ? now + ch.ttlSec * 1000 : undefined;
    const id = newId16().text;
    const saved = await this.appendMessage(
      g,
      ch,
      {
        id,
        channelId: ch.id,
        authorId: this.host.selfId,
        authorName: this.host.selfName(),
        ts: now,
        kind: 'text',
        text,
        reactions: {},
        ...(replyTo ? { replyTo } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      },
      { countUnread: false },
    );

    await this.host.fanout(this.otherMemberIds(g), {
      op: 'msg',
      gid: g.id,
      cid: ch.id,
      id,
      ts: now,
      kind: 'text',
      text,
      ...(replyTo ? { replyTo } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    });
    return saved;
  }

  async sendPoll(groupId: string, channelId: string, input: CreatePollInput): Promise<GroupMessage> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    const ch = g.channels.find((c) => c.id === channelId);
    if (!ch) throw new UserError('Canale non trovato.');
    if (!canPostInChannel(me.role, ch)) {
      throw new UserError('Solo proprietario e admin possono pubblicare in questo canale annunci.');
    }
    const question = cleanText(input.question, GROUP_LIMITS.maxPollQuestionChars);
    if (!question) throw new UserError('Inserisci la domanda del sondaggio.');
    const cleanedOpts = input.options
      .map((o) => cleanText(o, GROUP_LIMITS.maxPollOptionChars))
      .filter((o) => o.length > 0)
      .slice(0, GROUP_LIMITS.maxPollOptions);
    if (cleanedOpts.length < GROUP_LIMITS.minPollOptions) {
      throw new UserError('Inserisci almeno 2 opzioni per il sondaggio.');
    }
    const now = this.host.now();
    const id = newId16().text;
    const wireOpts = cleanedOpts.map((text, i) => ({ id: `o${i + 1}`, text }));
    const poll: GroupPoll = {
      question,
      options: wireOpts.map((o) => ({ ...o, votes: [] })),
      multiple: Boolean(input.multiple),
      anonymous: Boolean(input.anonymous),
      closed: false,
    };
    const expiresAt = ch.ttlSec > 0 ? now + ch.ttlSec * 1000 : undefined;

    const saved = await this.appendMessage(
      g,
      ch,
      {
        id,
        channelId: ch.id,
        authorId: this.host.selfId,
        authorName: this.host.selfName(),
        ts: now,
        kind: 'poll',
        text: question,
        poll,
        reactions: {},
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      },
      { countUnread: false },
    );

    await this.host.fanout(this.otherMemberIds(g), {
      op: 'msg',
      gid: g.id,
      cid: ch.id,
      id,
      ts: now,
      kind: 'poll',
      text: question,
      poll: {
        question,
        options: wireOpts,
        multiple: poll.multiple,
        anonymous: poll.anonymous,
      },
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    });
    return saved;
  }

  async editMessage(groupId: string, channelId: string, msgId: string, rawText: string): Promise<void> {
    const g = this.requireGroup(groupId);
    this.myMember(g);
    const msg = await this.findMessageById(g.id, msgId);
    if (!msg || msg.channelId !== channelId || msg.deleted || msg.kind !== 'text') {
      throw new UserError('Messaggio non modificabile.');
    }
    if (msg.authorId !== this.host.selfId) throw new UserError('Puoi modificare solo i tuoi messaggi.');
    const text = cleanText(rawText, GROUP_LIMITS.maxMessageChars);
    if (!text) throw new UserError('Il messaggio non può essere vuoto.');
    const editedAt = this.host.now();
    const updated: GroupMessage = { ...msg, text, editedAt };
    await this.host.storage.put(groupMsgTable(g.id), pad10(msg.seq), updated);
    this.host.onMessagesChanged(g.id);
    await this.host.fanout(this.otherMemberIds(g), {
      op: 'edit',
      gid: g.id,
      cid: channelId,
      id: msgId,
      text,
      editedAt,
    });
  }

  async deleteMessage(groupId: string, channelId: string, msgId: string): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    const msg = await this.findMessageById(g.id, msgId);
    if (!msg || msg.channelId !== channelId || msg.deleted) return;
    if (msg.authorId !== this.host.selfId && !canModerate(me.role)) {
      throw new UserError('Non hai i permessi per eliminare questo messaggio.');
    }
    const updated: GroupMessage = { ...msg, deleted: true, text: '', reactions: {} };
    delete updated.poll;
    const ch = g.channels.find((c) => c.id === channelId);
    if (ch) ch.pinnedIds = ch.pinnedIds.filter((x) => x !== msgId);
    await this.saveGroup(g, [{ table: groupMsgTable(g.id), id: pad10(msg.seq), value: updated }]);
    this.host.onMessagesChanged(g.id);
    await this.host.fanout(this.otherMemberIds(g), { op: 'del', gid: g.id, cid: channelId, id: msgId });
  }

  async toggleReaction(groupId: string, channelId: string, msgId: string, rawEmoji: string): Promise<void> {
    const g = this.requireGroup(groupId);
    this.myMember(g);
    const emoji = cleanText(rawEmoji, GROUP_LIMITS.maxReactionEmojiChars).trim();
    if (!isSafeReactionKey(emoji)) return;
    const msg = await this.findMessageById(g.id, msgId);
    if (!msg || msg.channelId !== channelId || msg.deleted) return;
    const nextReactions: Record<string, string[]> = structuredClone(msg.reactions);
    const list = Object.prototype.hasOwnProperty.call(nextReactions, emoji) ? nextReactions[emoji]! : [];
    const has = list.includes(this.host.selfId);
    if (has) {
      const filtered = list.filter((id) => id !== this.host.selfId);
      if (filtered.length === 0) delete nextReactions[emoji];
      else nextReactions[emoji] = filtered;
    } else {
      if (!Object.prototype.hasOwnProperty.call(nextReactions, emoji) && Object.keys(nextReactions).length >= GROUP_LIMITS.maxDistinctReactions) return;
      nextReactions[emoji] = [...list, this.host.selfId];
    }
    await this.host.storage.put(groupMsgTable(g.id), pad10(msg.seq), { ...msg, reactions: nextReactions });
    this.host.onMessagesChanged(g.id);
    await this.host.fanout(this.otherMemberIds(g), {
      op: 'react',
      gid: g.id,
      cid: channelId,
      id: msgId,
      emoji,
      on: !has,
    });
  }

  async votePoll(groupId: string, channelId: string, msgId: string, optionIds: string[]): Promise<void> {
    const g = this.requireGroup(groupId);
    this.myMember(g);
    const msg = await this.findMessageById(g.id, msgId);
    if (!msg || msg.channelId !== channelId || msg.deleted || !msg.poll || msg.poll.closed) return;
    const validSet = new Set(msg.poll.options.map((o) => o.id));
    let chosen = [...new Set(optionIds.filter((id) => validSet.has(id)))];
    if (!msg.poll.multiple && chosen.length > 1) chosen = [chosen[0]!];
    const nextPoll: GroupPoll = structuredClone(msg.poll);
    for (const opt of nextPoll.options) {
      opt.votes = opt.votes.filter((id) => id !== this.host.selfId);
      if (chosen.includes(opt.id)) opt.votes.push(this.host.selfId);
    }
    await this.host.storage.put(groupMsgTable(g.id), pad10(msg.seq), { ...msg, poll: nextPoll });
    this.host.onMessagesChanged(g.id);
    await this.host.fanout(this.otherMemberIds(g), {
      op: 'vote',
      gid: g.id,
      cid: channelId,
      id: msgId,
      optionIds: chosen,
    });
  }

  async closePoll(groupId: string, channelId: string, msgId: string): Promise<void> {
    const g = this.requireGroup(groupId);
    const me = this.myMember(g);
    const msg = await this.findMessageById(g.id, msgId);
    if (!msg || msg.channelId !== channelId || !msg.poll || msg.poll.closed) return;
    if (msg.authorId !== this.host.selfId && !canManageGroup(me.role)) {
      throw new UserError('Solo chi ha creato il sondaggio o un admin può chiuderlo.');
    }
    const nextPoll: GroupPoll = { ...structuredClone(msg.poll), closed: true };
    await this.host.storage.put(groupMsgTable(g.id), pad10(msg.seq), { ...msg, poll: nextPoll });
    this.host.onMessagesChanged(g.id);
    await this.host.fanout(this.otherMemberIds(g), { op: 'close_poll', gid: g.id, cid: channelId, id: msgId });
  }

  async togglePin(groupId: string, channelId: string, msgId: string): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    const me = this.myMember(g);
    if (!canModerate(me.role)) throw new UserError('Solo moderatori e admin possono fissare messaggi.');
    const ch = g.channels.find((c) => c.id === channelId);
    if (!ch) throw new UserError('Canale non trovato.');
    const msg = await this.findMessageById(g.id, msgId);
    if (!msg || msg.channelId !== channelId || msg.deleted) return;
    const isPinned = ch.pinnedIds.includes(msgId);
    if (isPinned) {
      ch.pinnedIds = ch.pinnedIds.filter((id) => id !== msgId);
    } else {
      ch.pinnedIds = [msgId, ...ch.pinnedIds].slice(0, GROUP_LIMITS.maxPinsPerChannel);
    }
    await this.saveGroup(g);
    await this.host.fanout(this.otherMemberIds(g), { op: 'pin', gid: g.id, cid: channelId, id: msgId, on: !isPinned });
  }

  async markChannelRead(groupId: string, channelId: string): Promise<void> {
    const g0 = this.groups.get(groupId);
    if (!g0) return;
    const ch0 = g0.channels.find((c) => c.id === channelId);
    if (!ch0 || ch0.unread === 0) return;
    const g = structuredClone(g0);
    const ch = g.channels.find((c) => c.id === channelId)!;
    ch.unread = 0;
    g.unread = g.channels.reduce((acc, c) => acc + c.unread, 0);
    await this.saveGroup(g);
  }

  async setGroupMuted(groupId: string, muted: boolean): Promise<void> {
    const g = structuredClone(this.requireGroup(groupId));
    g.muted = muted;
    await this.saveGroup(g);
  }

  async leaveGroup(groupId: string): Promise<void> {
    const g = this.requireGroup(groupId);
    const recipients = this.otherMemberIds(g);
    if (recipients.length > 0) {
      await this.host.fanout(recipients, { op: 'leave', gid: g.id });
    }
    await this.deleteLocalGroup(g.id);
  }

  private async deleteLocalGroup(groupId: string): Promise<void> {
    await this.host.storage.clearTable(groupMsgTable(groupId));
    await this.host.storage.delete('group-img', groupId);
    await this.host.storage.delete('groups', groupId);
    this.groups.delete(groupId);
    this.host.onGroupsChanged();
    this.host.onMessagesChanged(groupId);
  }

  async onPacket(senderId: string, pkt: GroupPacket): Promise<void> {
    if (this.host.selfKind === 'guest') return;
    const senderContact = this.host.getContact(senderId);
    if (!senderContact || senderContact.state !== 'active' || senderContact.kind === 'guest') return;

    if (pkt.op === 'sync') {
      await this.handleSync(senderId, pkt);
      return;
    }

    const g0 = this.groups.get(pkt.gid);
    if (!g0) return;
    const sender = g0.members.find((m) => m.id === senderId);
    if (!sender) return;

    switch (pkt.op) {
      case 'msg': {
        const g = structuredClone(g0);
        const ch = g.channels.find((c) => c.id === pkt.cid);
        if (!ch) return;
        if (!canPostInChannel(sender.role, ch)) return;
        const existing = await this.findMessageById(g.id, pkt.id);
        if (existing) return;
        const poll: GroupPoll | undefined =
          pkt.kind === 'poll' && pkt.poll
            ? {
                question: cleanText(pkt.poll.question, GROUP_LIMITS.maxPollQuestionChars),
                options: pkt.poll.options.map((o) => ({
                  id: o.id,
                  text: cleanText(o.text, GROUP_LIMITS.maxPollOptionChars),
                  votes: [],
                })),
                multiple: pkt.poll.multiple,
                anonymous: pkt.poll.anonymous,
                closed: false,
              }
            : undefined;
        const text =
          pkt.kind === 'poll' && poll
            ? poll.question
            : cleanText(pkt.text, GROUP_LIMITS.maxMessageChars);
        if (!text) return;
        await this.appendMessage(
          g,
          ch,
          {
            id: pkt.id,
            channelId: ch.id,
            authorId: senderId,
            authorName: senderContact.alias || senderContact.name || sender.name,
            ts: pkt.ts,
            kind: pkt.kind,
            text,
            reactions: {},
            ...(pkt.replyTo ? { replyTo: pkt.replyTo } : {}),
            ...(poll ? { poll } : {}),
            ...(pkt.expiresAt !== undefined ? { expiresAt: pkt.expiresAt } : {}),
          },
          { countUnread: true },
        );
        return;
      }

      case 'edit': {
        const msg = await this.findMessageById(g0.id, pkt.id);
        if (!msg || msg.channelId !== pkt.cid || msg.deleted || msg.kind !== 'text') return;
        if (msg.authorId !== senderId) return;
        const text = cleanText(pkt.text, GROUP_LIMITS.maxMessageChars);
        if (!text) return;
        await this.host.storage.put(groupMsgTable(g0.id), pad10(msg.seq), { ...msg, text, editedAt: pkt.editedAt });
        this.host.onMessagesChanged(g0.id);
        return;
      }

      case 'del': {
        const msg = await this.findMessageById(g0.id, pkt.id);
        if (!msg || msg.channelId !== pkt.cid || msg.deleted) return;
        if (msg.authorId !== senderId && !canModerate(sender.role)) return;
        const g = structuredClone(g0);
        const ch = g.channels.find((c) => c.id === pkt.cid);
        if (ch) ch.pinnedIds = ch.pinnedIds.filter((x) => x !== pkt.id);
        const updated: GroupMessage = { ...msg, deleted: true, text: '', reactions: {} };
        delete updated.poll;
        await this.saveGroup(g, [{ table: groupMsgTable(g.id), id: pad10(msg.seq), value: updated }]);
        this.host.onMessagesChanged(g.id);
        return;
      }

      case 'react': {
        if (!isSafeReactionKey(pkt.emoji)) return;
        const msg = await this.findMessageById(g0.id, pkt.id);
        if (!msg || msg.channelId !== pkt.cid || msg.deleted) return;
        const nextReactions: Record<string, string[]> = structuredClone(msg.reactions);
        const list = Object.prototype.hasOwnProperty.call(nextReactions, pkt.emoji) ? nextReactions[pkt.emoji]! : [];
        if (pkt.on) {
          if (!list.includes(senderId)) {
            if (!Object.prototype.hasOwnProperty.call(nextReactions, pkt.emoji) && Object.keys(nextReactions).length >= GROUP_LIMITS.maxDistinctReactions) return;
            nextReactions[pkt.emoji] = [...list, senderId];
          }
        } else {
          const filtered = list.filter((id) => id !== senderId);
          if (filtered.length === 0) delete nextReactions[pkt.emoji];
          else nextReactions[pkt.emoji] = filtered;
        }
        await this.host.storage.put(groupMsgTable(g0.id), pad10(msg.seq), { ...msg, reactions: nextReactions });
        this.host.onMessagesChanged(g0.id);
        return;
      }

      case 'vote': {
        const msg = await this.findMessageById(g0.id, pkt.id);
        if (!msg || msg.channelId !== pkt.cid || msg.deleted || !msg.poll || msg.poll.closed) return;
        const validSet = new Set(msg.poll.options.map((o) => o.id));
        let chosen = [...new Set(pkt.optionIds.filter((id) => validSet.has(id)))];
        if (!msg.poll.multiple && chosen.length > 1) chosen = [chosen[0]!];
        const nextPoll: GroupPoll = structuredClone(msg.poll);
        for (const opt of nextPoll.options) {
          opt.votes = opt.votes.filter((id) => id !== senderId);
          if (chosen.includes(opt.id)) opt.votes.push(senderId);
        }
        await this.host.storage.put(groupMsgTable(g0.id), pad10(msg.seq), { ...msg, poll: nextPoll });
        this.host.onMessagesChanged(g0.id);
        return;
      }

      case 'close_poll': {
        const msg = await this.findMessageById(g0.id, pkt.id);
        if (!msg || msg.channelId !== pkt.cid || !msg.poll || msg.poll.closed) return;
        if (msg.authorId !== senderId && !canManageGroup(sender.role)) return;
        await this.host.storage.put(groupMsgTable(g0.id), pad10(msg.seq), {
          ...msg,
          poll: { ...structuredClone(msg.poll), closed: true },
        });
        this.host.onMessagesChanged(g0.id);
        return;
      }

      case 'pin': {
        if (!canModerate(sender.role)) return;
        const g = structuredClone(g0);
        const ch = g.channels.find((c) => c.id === pkt.cid);
        if (!ch) return;
        if (pkt.on) {
          if (!ch.pinnedIds.includes(pkt.id)) {
            ch.pinnedIds = [pkt.id, ...ch.pinnedIds].slice(0, GROUP_LIMITS.maxPinsPerChannel);
          }
        } else {
          ch.pinnedIds = ch.pinnedIds.filter((x) => x !== pkt.id);
        }
        await this.saveGroup(g);
        return;
      }

      case 'leave': {
        const g = structuredClone(g0);
        g.members = g.members.filter((m) => m.id !== senderId);
        const ch = g.channels.find((c) => c.id === g.defaultChannelId) ?? g.channels[0]!;
        await this.appendMessage(
          g,
          ch,
          {
            id: newId16().text,
            channelId: ch.id,
            authorId: senderId,
            authorName: senderContact.alias || senderContact.name || sender.name,
            ts: this.host.now(),
            kind: 'system',
            text: `${senderContact.alias || senderContact.name || sender.name} ha lasciato il gruppo.`,
            reactions: {},
          },
          { countUnread: false },
        );
        return;
      }
    }
  }

  private async handleSync(senderId: string, pkt: Extract<GroupPacket, { op: 'sync' }>): Promise<void> {
    const existing = this.groups.get(pkt.gid);
    const includesMe = pkt.members.some((m) => m.id === this.host.selfId);

    if (!existing) {
      if (!includesMe) return;
      const senderEntry = pkt.members.find((m) => m.id === senderId);
      if (!senderEntry || !canManageGroup(senderEntry.role)) return;
      const now = this.host.now();
      const channels: GroupChannel[] = pkt.channels.map((ch) => ({
        id: ch.id,
        name: sanitizeChannelSlug(ch.name),
        topic: cleanText(ch.topic, GROUP_LIMITS.maxTopicChars),
        kind: ch.kind,
        slowmodeSec: ch.slowmodeSec,
        ttlSec: ch.ttlSec,
        pinnedIds: [],
        unread: 0,
        lastPreview: '',
        lastActivityAt: now,
      }));
      const pic = pkt.pic && pkt.picMime ? decodePicture(pkt.pic, pkt.picMime) : null;
      const group: Group = {
        id: pkt.gid,
        name: cleanName(pkt.name, GROUP_LIMITS.maxNameChars) || 'Gruppo',
        description: cleanText(pkt.description, GROUP_LIMITS.maxDescChars),
        icon: pkt.icon || GROUP_ICONS[0],
        color: pkt.color,
        hasPic: pic !== null,
        createdAt: pkt.createdAt,
        rev: pkt.rev,
        members: pkt.members.map((m) => ({
          id: m.id,
          name: cleanName(m.name, 80) || 'Utente',
          role: m.role,
          joinedAt: m.joinedAt,
          ...(m.customRole ? { customRole: cleanName(m.customRole, GROUP_LIMITS.maxCustomRoleChars) } : {}),
        })),
        channels,
        defaultChannelId: pkt.defaultChannelId,
        lastActivityAt: now,
        lastPreview: 'Ti hanno aggiunto al gruppo',
        unread: 1,
        nextSeq: 1,
        muted: false,
      };
      const ch = group.channels.find((c) => c.id === group.defaultChannelId) ?? group.channels[0]!;
      ch.unread = 1;
      await this.saveGroup(
        group,
        pic ? [{ table: 'group-img', id: group.id, value: { mime: pic.mime, data: pic.data } }] : [],
      );
      this.host.onNotice('info', `Sei stato aggiunto al gruppo «${group.name}».`);
      return;
    }

    if (pkt.rev <= existing.rev) return;
    const senderNow = existing.members.find((m) => m.id === senderId);
    if (!senderNow || !canManageGroup(senderNow.role)) return;

    if (!includesMe) {
      await this.deleteLocalGroup(existing.id);
      this.host.onNotice('info', `Sei stato rimosso dal gruppo «${existing.name}».`);
      return;
    }

    const oldChMap = new Map(existing.channels.map((c) => [c.id, c]));
    const nextChannels: GroupChannel[] = pkt.channels.map((ch) => {
      const prev = oldChMap.get(ch.id);
      return {
        id: ch.id,
        name: sanitizeChannelSlug(ch.name),
        topic: cleanText(ch.topic, GROUP_LIMITS.maxTopicChars),
        kind: ch.kind,
        slowmodeSec: ch.slowmodeSec,
        ttlSec: ch.ttlSec,
        pinnedIds: prev?.pinnedIds ?? [],
        unread: prev?.unread ?? 0,
        lastPreview: prev?.lastPreview ?? '',
        lastActivityAt: prev?.lastActivityAt ?? this.host.now(),
      };
    });

    const extra: VaultOp[] = [];
    let hasPic = existing.hasPic === true;
    if (pkt.pic && pkt.picMime) {
      const pic = decodePicture(pkt.pic, pkt.picMime);
      if (pic) {
        hasPic = true;
        extra.push({ table: 'group-img', id: existing.id, value: { mime: pic.mime, data: pic.data } });
      }
    } else if (pkt.clearPic === true) {
      if (hasPic) extra.push({ table: 'group-img', id: existing.id, delete: true });
      hasPic = false;
    }

    const updated: Group = {
      ...structuredClone(existing),
      rev: pkt.rev,
      name: cleanName(pkt.name, GROUP_LIMITS.maxNameChars) || existing.name,
      description: cleanText(pkt.description, GROUP_LIMITS.maxDescChars),
      icon: pkt.icon || existing.icon,
      color: pkt.color,
      hasPic,
      defaultChannelId: pkt.defaultChannelId,
      channels: nextChannels,
      members: pkt.members.map((m) => ({
        id: m.id,
        name: cleanName(m.name, 80) || 'Utente',
        role: m.role,
        joinedAt: m.joinedAt,
        ...(m.customRole ? { customRole: cleanName(m.customRole, GROUP_LIMITS.maxCustomRoleChars) } : {}),
      })),
      unread: nextChannels.reduce((acc, c) => acc + c.unread, 0),
    };
    await this.saveGroup(updated, extra);
  }
}
