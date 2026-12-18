import { deferred } from './async.js';
import { UserError } from './errors.js';
import { allowed } from './permissions.js';
import type { AudioSession } from './rtc.js';
import type { RtcHost } from './rtc-host.js';
import { checkLocalSdp, checkRemoteSdp } from './sdp.js';
import type { Contact } from './types.js';
import { newId16, type RtcMessage, type RtcReason } from './wire.js';

export interface CallHost extends RtcHost {
  readonly selfFingerprint: string;
  isOnline(): boolean;
  logCall(contactId: string, text: string, options?: { missed?: boolean }): Promise<void>;
  ringMs?: number;
  connectMs?: number;
}

export type CallState = 'starting' | 'calling' | 'ringing' | 'connecting' | 'active';

export interface CallInfo {
  sid: string;
  contactId: string;
  dir: 'in' | 'out';
  state: CallState;
  activeSince?: number;
  muted: boolean;
}

type Outcome = 'hangup' | 'missed' | 'declined-by-me' | 'declined-by-them' | 'cancelled' | 'no-answer' | 'busy' | 'denied' | 'unreachable' | 'failed' | 'glare' | 'silent';

interface Call extends CallInfo {
  session: AudioSession | null;
  remoteOffer: string | undefined;
  timer: ReturnType<typeof setTimeout> | null;
  ended: boolean;
  everConnected: boolean;
}

const DEFAULT_RING_MS = 45_000;
const DEFAULT_CONNECT_MS = 20_000;
const SIGNAL_TTL_MS = 60_000;
const OFFERS_PER_MINUTE = 6;

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export class CallService {
  private current: Call | null = null;
  private readonly offerTimes = new Map<string, number[]>();
  private closed = false;

  constructor(private readonly host: CallHost) {}

  info(): CallInfo | null {
    const c = this.current;
    if (!c || c.ended) return null;
    const { sid, contactId, dir, state, activeSince, muted } = c;
    return { sid, contactId, dir, state, muted, ...(activeSince !== undefined ? { activeSince } : {}) };
  }

  remoteStream(): MediaStream | null {
    return this.current?.session?.remoteStream ?? null;
  }

  private get ringMs(): number {
    return this.host.ringMs ?? DEFAULT_RING_MS;
  }

  private get connectMs(): number {
    return this.host.connectMs ?? DEFAULT_CONNECT_MS;
  }

  private changed(): void {
    this.host.emit({ type: 'call' });
  }

  async start(contactId: string): Promise<void> {
    const h = this.host;
    if (this.closed) throw new UserError('Chiamate non disponibili.');
    if (this.current) throw new UserError('Sei già in una chiamata.');
    const c = h.contact(contactId);
    if (!c || c.state !== 'active') throw new UserError('Contatto non disponibile.');
    if (!h.rtc) throw new UserError('Le chiamate non sono supportate su questo dispositivo.');
    if (!h.isOnline()) throw new UserError('Sei offline: riprova tra poco.');
    if (!allowed('voiceCall', c.levelTheyGive, c.kind, h.selfKind)) {
      throw new UserError('Questo contatto non ti permette le chiamate: serve almeno il livello Amico.');
    }
    const call: Call = {
      sid: newId16().text,
      contactId,
      dir: 'out',
      state: 'starting',
      muted: false,
      session: null,
      remoteOffer: undefined,
      timer: null,
      ended: false,
      everConnected: false,
    };
    this.current = call;
    this.changed();
    try {
      const ice = await h.iceConfig(c.levelIGive);
      const session = await h.rtc.audio(ice, 'offerer');
      if (call.ended) {
        session.close();
        return;
      }
      this.attach(call, session);
      const offer = await session.createOffer();
      if (call.ended) return;
      const bad = checkLocalSdp(offer, ice.policy);
      if (bad) throw new UserError(`Chiamata annullata: ${bad}.`);
      call.state = 'calling';
      call.timer = setTimeout(() => this.finish(call, 'no-answer', 'timeout'), this.ringMs);
      this.changed();
      await h.sendRtc(contactId, { k: 'rtc', sid: call.sid, p: 'call', op: 'offer', sdp: offer }, SIGNAL_TTL_MS, () => this.finish(call, 'unreachable'));
    } catch (e) {
      this.finish(call, 'silent');
      throw e instanceof UserError ? e : new UserError('Impossibile avviare la chiamata. Controlla la connessione e riprova.');
    }
  }

  async accept(): Promise<void> {
    const h = this.host;
    const call = this.current;
    if (!call || call.dir !== 'in' || call.state !== 'ringing' || !call.remoteOffer) throw new UserError('Nessuna chiamata da accettare.');
    const c = h.contact(call.contactId);
    if (!c || c.state !== 'active' || !h.rtc) {
      this.finish(call, 'failed', 'failed');
      throw new UserError('Impossibile rispondere.');
    }
    const offer = call.remoteOffer;
    call.state = 'connecting';
    this.clearTimer(call);
    this.changed();
    try {
      const ice = await h.iceConfig(c.levelIGive);
      const session = await h.rtc.audio(ice, 'answerer');
      if (call.ended) {
        session.close();
        return;
      }
      this.attach(call, session);
      const answer = await session.acceptOffer(offer);
      if (call.ended) return;
      const bad = checkLocalSdp(answer, ice.policy);
      if (bad) throw new UserError(`Risposta annullata: ${bad}.`);
      call.remoteOffer = undefined;
      await h.sendRtc(call.contactId, { k: 'rtc', sid: call.sid, p: 'call', op: 'answer', sdp: answer }, SIGNAL_TTL_MS);
      await this.waitConnected(call);
    } catch (e) {
      this.finish(call, 'failed', 'failed');
      throw e instanceof UserError ? e : new UserError('Impossibile rispondere. Controlla la connessione e riprova.');
    }
  }

  decline(): void {
    const call = this.current;
    if (call?.dir === 'in' && call.state === 'ringing') this.finish(call, 'declined-by-me', 'declined');
  }

  hangup(): void {
    const call = this.current;
    if (!call) return;
    if (call.dir === 'in' && call.state === 'ringing') return void this.finish(call, 'declined-by-me', 'declined');
    this.finish(call, call.everConnected ? 'hangup' : call.dir === 'out' ? 'cancelled' : 'failed', 'hangup');
  }

  setMuted(muted: boolean): void {
    const call = this.current;
    if (!call || call.ended) return;
    call.muted = muted;
    call.session?.setMuted(muted);
    this.changed();
  }

  onRtc(contactId: string, msg: RtcMessage): void {
    if (this.closed) return;
    if (msg.op === 'offer') return this.onOffer(contactId, msg);
    const call = this.current;
    if (!call || call.ended || call.sid !== msg.sid || call.contactId !== contactId) return;
    switch (msg.op) {
      case 'ring':
        if (call.dir === 'out' && call.state === 'calling') {
          call.state = 'ringing';
          this.changed();
        }
        return;
      case 'answer':
        if (call.dir === 'out' && (call.state === 'calling' || call.state === 'ringing') && msg.sdp) void this.onAnswer(call, msg.sdp);
        return;
      case 'end':
        this.onRemoteEnd(call, msg.why);
        return;
      default:
        return;
    }
  }

  private offerAllowed(contactId: string): boolean {
    const now = Date.now();
    const recent = (this.offerTimes.get(contactId) ?? []).filter((t) => now - t < 60_000);
    const ok = recent.length < OFFERS_PER_MINUTE;
    if (ok) recent.push(now);
    this.offerTimes.set(contactId, recent);
    return ok;
  }

  private onOffer(contactId: string, msg: RtcMessage): void {
    const h = this.host;
    const c = h.contact(contactId);
    if (!c || c.state !== 'active' || !msg.sdp) return;
    const reply = (why: RtcReason) => {
      void h.sendRtc(contactId, { k: 'rtc', sid: msg.sid, p: 'call', op: 'end', why }, 15_000).catch(() => undefined);
    };
 if (!this.offerAllowed(contactId)) return;
 if (checkRemoteSdp(msg.sdp, 'call') !== null) return;
    if (!allowed('voiceCall', c.levelIGive, c.kind, h.selfKind)) return reply('denied');
    if (!h.rtc) return reply('failed');

    const cur = this.current;
    if (cur && !cur.ended) {
 if (cur.sid === msg.sid) return;
      const calling = cur.contactId === contactId && cur.dir === 'out' && (cur.state === 'starting' || cur.state === 'calling' || cur.state === 'ringing');
      if (!calling) {
        reply('busy');
        void h.logCall(contactId, 'Chiamata persa', { missed: true }).catch(() => undefined);
        return;
      }
 if (h.selfFingerprint < c.id) return;
 this.finish(cur, 'glare');
    }

    const call: Call = {
      sid: msg.sid,
      contactId,
      dir: 'in',
      state: 'ringing',
      muted: false,
      session: null,
      remoteOffer: msg.sdp,
      timer: null,
      ended: false,
      everConnected: false,
    };
    this.current = call;
    call.timer = setTimeout(() => this.finish(call, 'missed', 'timeout'), this.ringMs);
    void h.sendRtc(contactId, { k: 'rtc', sid: call.sid, p: 'call', op: 'ring' }, 15_000).catch(() => undefined);
    this.changed();
  }

  private async onAnswer(call: Call, sdp: string): Promise<void> {
    if (!call.session || call.ended) return;
    if (checkRemoteSdp(sdp, 'call') !== null) return this.finish(call, 'failed', 'failed');
    this.clearTimer(call);
    call.state = 'connecting';
    this.changed();
    try {
      await call.session.acceptAnswer(sdp);
      await this.waitConnected(call);
    } catch {
      this.finish(call, 'failed', 'failed');
    }
  }

  private onRemoteEnd(call: Call, why: RtcReason | undefined): void {
    if (call.dir === 'in' && call.state === 'ringing') return this.finish(call, 'missed');
    if (call.everConnected) return this.finish(call, 'hangup');
    switch (why) {
      case 'declined':
        return this.finish(call, 'declined-by-them');
      case 'busy':
        return this.finish(call, 'busy');
      case 'denied':
        return this.finish(call, 'denied');
      case 'timeout':
        return this.finish(call, call.dir === 'out' ? 'no-answer' : 'missed');
      default:
        return this.finish(call, 'failed');
    }
  }

  private attach(call: Call, session: AudioSession): void {
    call.session = session;
    session.onRemoteStream(() => this.changed());
    session.onClosed(() => {
      if (!call.ended) this.finish(call, call.everConnected ? 'hangup' : 'failed', call.everConnected ? undefined : 'failed');
    });
    if (call.muted) session.setMuted(true);
  }

  private async waitConnected(call: Call): Promise<void> {
    const session = call.session;
    if (!session) throw new Error('nessuna sessione');
    const timer = deferred<never>();
    const t = setTimeout(() => timer.reject(new Error('collegamento audio non riuscito')), this.connectMs + 1000);
    try {
      await Promise.race([session.connected(this.connectMs), timer.promise]);
    } finally {
      clearTimeout(t);
    }
    if (call.ended) return;
    call.state = 'active';
    call.everConnected = true;
    call.activeSince = this.host.now();
    this.changed();
  }

  private clearTimer(call: Call): void {
    if (call.timer) clearTimeout(call.timer);
    call.timer = null;
  }

  private finish(call: Call, outcome: Outcome, notify?: RtcReason): void {
    if (call.ended) return;
    call.ended = true;
    this.clearTimer(call);
    const h = this.host;
    if (this.current === call) this.current = null;
    if (notify) void h.sendRtc(call.contactId, { k: 'rtc', sid: call.sid, p: 'call', op: 'end', why: notify }, 15_000).catch(() => undefined);
    call.session?.close();
    call.remoteOffer = undefined;

    const duration = call.activeSince !== undefined ? h.now() - call.activeSince : 0;
    let text: string | null = null;
    let missed = false;
    let notice: string | null = null;
    switch (outcome) {
      case 'hangup':
        text = call.everConnected ? `Chiamata vocale · ${formatDuration(duration)}` : 'Chiamata terminata';
        break;
      case 'missed':
        text = 'Chiamata persa';
        missed = true;
        break;
      case 'declined-by-me':
        text = 'Chiamata rifiutata';
        break;
      case 'declined-by-them':
        text = 'Chiamata rifiutata dal contatto';
        notice = 'Il contatto ha rifiutato la chiamata.';
        break;
      case 'cancelled':
        text = 'Chiamata annullata';
        break;
      case 'no-answer':
        text = 'Chiamata senza risposta';
        notice = 'Nessuna risposta.';
        break;
      case 'busy':
        text = 'Il contatto era in un’altra chiamata';
        notice = 'Il contatto è occupato in un’altra chiamata.';
        break;
      case 'denied':
        text = 'Chiamata non consentita dal contatto';
        notice = 'Il contatto non accetta chiamate da te.';
        break;
      case 'unreachable':
        text = 'Chiamata non riuscita: contatto non raggiungibile';
        notice = 'Il contatto non è raggiungibile ora: deve avere AnonymX aperto.';
        break;
      case 'failed':
        text = 'Chiamata non riuscita';
        notice = 'Collegamento audio non riuscito. Controlla la connessione e riprova.';
        break;
      case 'glare':
      case 'silent':
        break;
    }
    if (text) void h.logCall(call.contactId, text, missed ? { missed: true } : undefined).catch(() => undefined);
    if (notice) h.emit({ type: 'notice', level: 'warn', text: notice });
    this.changed();
  }

  abortContact(contactId: string): void {
    const call = this.current;
    if (call && call.contactId === contactId) this.finish(call, 'silent', 'hangup');
  }

  shutdown(): void {
    this.closed = true;
    const call = this.current;
    if (call) this.finish(call, 'silent', 'hangup');
  }
}

export function callPeer(contacts: Contact[], info: CallInfo | null): Contact | undefined {
  return info ? contacts.find((c) => c.id === info.contactId) : undefined;
}
