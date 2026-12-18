/**
 * WebRTC finto, in memoria, per i test del motore.
 *
 * Imita il contratto di `src/domain/rtc.ts`: due sessioni si "trovano" scambiandosi un SDP che
 * contiene un gettone; il canale dati è una coppia di code con ritardo configurabile. I
 * candidati presenti nell'SDP seguono la policy ICE richiesta (relay → solo `typ relay`),
 * così i test possono verificare che il motore scelga e controlli la policy giusta.
 */

import { UserError } from '../../src/domain/errors';
import type { AudioSession, DataLink, DataSession, IceConfig, RtcFactory, RtcRole } from '../../src/domain/rtc';

let counter = 0;

export function fakeSdp(kind: 'data' | 'audio', token: string, policy: 'relay' | 'all', extra: { candidates?: string[]; media?: string } = {}): string {
  const m = extra.media ?? (kind === 'data' ? 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel' : 'm=audio 9 UDP/TLS/RTP/SAVPF 111');
  const candidates =
    extra.candidates ??
    (policy === 'relay'
      ? ['a=candidate:1 1 udp 41885439 203.0.113.5 50000 typ relay raddr 0.0.0.0 rport 0']
      : ['a=candidate:2 1 udp 2122260223 192.168.1.20 40000 typ host', 'a=candidate:1 1 udp 41885439 203.0.113.5 50000 typ relay raddr 0.0.0.0 rport 0']);
  return [
    'v=0',
    'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    m,
    'c=IN IP4 0.0.0.0',
    'a=ice-ufrag:abcd',
    'a=ice-pwd:0123456789012345678901',
    'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    'a=setup:actpass',
    'a=mid:0',
    ...candidates,
    `a=fake:${token}`,
    '',
  ].join('\r\n');
}

/** Coppia di canali collegati. `latencyMs` simula la rete; `highWater` la contropressione. */
export function linkPair(options: { latencyMs?: number; highWater?: number } = {}): [FakeLink, FakeLink] {
  const a = new FakeLink(options);
  const b = new FakeLink(options);
  a.peer = b;
  b.peer = a;
  return [a, b];
}

export class FakeLink implements DataLink {
  peer: FakeLink | null = null;
  private msgHandler: ((d: Uint8Array) => void) | null = null;
  private closeHandler: (() => void) | null = null;
  private backlog: Uint8Array[] = [];
  private open = true;
  private closeNotified = false;
  sentFrames = 0;
  sentBytes = 0;
  /** Se impostato, scarta il N-esimo fotogramma inviato (per simulare un guasto). */
  corruptAt: number | null = null;
  /** Se impostato, chiude il canale dopo N fotogrammi inviati. */
  dieAfter: number | null = null;

  constructor(private readonly options: { latencyMs?: number; highWater?: number }) {}

  get isOpen(): boolean {
    return this.open;
  }

  async send(data: Uint8Array): Promise<void> {
    if (!this.open || !this.peer) throw new Error('canale chiuso');
    this.sentFrames++;
    this.sentBytes += data.length;
    if (this.dieAfter !== null && this.sentFrames > this.dieAfter) {
      void this.close();
      throw new Error('canale caduto');
    }
    let copy = new Uint8Array(data);
    if (this.corruptAt !== null && this.sentFrames === this.corruptAt && copy.length > 5) {
      copy = new Uint8Array(copy);
      copy[copy.length - 1] = copy[copy.length - 1]! ^ 0xff; // un bit-flip nel payload
    }
    const peer = this.peer;
    const deliver = () => peer.receive(copy);
    if (this.options.latencyMs) setTimeout(deliver, this.options.latencyMs);
    else queueMicrotask(deliver);
    // Contropressione: ogni tanto cede il passo al ciclo degli eventi.
    if (this.options.highWater && this.sentFrames % this.options.highWater === 0) await new Promise((r) => setTimeout(r, 0));
  }

  receive(d: Uint8Array): void {
    if (!this.open) return;
    if (this.msgHandler) this.msgHandler(d);
    else this.backlog.push(d);
  }

  onMessage(handler: (d: Uint8Array) => void): void {
    this.msgHandler = handler;
    const pending = this.backlog;
    this.backlog = [];
    for (const d of pending) handler(d);
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
    if (!this.open) this.notifyClose();
  }

  private notifyClose(): void {
    if (this.closeNotified || !this.closeHandler) return;
    this.closeNotified = true;
    this.closeHandler();
  }

  async close(): Promise<void> {
    if (!this.open) return;
    // Lascia arrivare ciò che è già in volo prima di avvisare l'altro capo.
    await new Promise((r) => setTimeout(r, (this.options.latencyMs ?? 0) + 2));
    this.open = false;
    this.notifyClose();
    this.peer?.remoteClosed();
  }

  remoteClosed(): void {
    if (!this.open) return;
    this.open = false;
    this.notifyClose();
  }
}

interface SessionRecord {
  kind: 'data' | 'audio';
  role: RtcRole;
  config: IceConfig;
  session: FakeSession;
}

/** Il "mondo" condiviso da tutte le fabbriche finte: qui le sessioni si trovano. */
export class FakeNet {
  readonly pending = new Map<string, FakeSession>();
  latencyMs = 0;
  readonly created: SessionRecord[] = [];
  /** Se vero, l'offerta contiene candidati NON relay anche con policy relay (browser "sbagliato"). */
  leakHostCandidates = false;
  /** Se vero, le sessioni non riescono mai a collegarsi. */
  neverConnect = false;
  /** Se impostato, `audio()` fallisce con questo messaggio (microfono negato). */
  micError: string | null = null;
  /** Ultimi link creati dal lato "offerer" e "answerer" (per ispezionare/guastare). */
  readonly links: FakeLink[] = [];
  /** Candidati personalizzati per la prossima offerta (per testare le policy). */
  nextCandidates: string[] | null = null;
  nextMedia: string | null = null;

  factory(): FakeRtcFactory {
    return new FakeRtcFactory(this);
  }

  token(): string {
    return `t${++counter}`;
  }
}

export class FakeRtcFactory implements RtcFactory {
  constructor(private readonly net: FakeNet) {}

  data(config: IceConfig, role: RtcRole): DataSession {
    const s = new FakeSession(this.net, 'data', role, config);
    this.net.created.push({ kind: 'data', role, config, session: s });
    return s;
  }

  async audio(config: IceConfig, role: RtcRole): Promise<AudioSession> {
    if (this.net.micError) throw new UserError(this.net.micError);
    const s = new FakeSession(this.net, 'audio', role, config);
    this.net.created.push({ kind: 'audio', role, config, session: s });
    return s;
  }
}

class FakeSession implements DataSession, AudioSession {
  private peer: FakeSession | null = null;
  private closed = false;
  private closedHandler: ((reason: string) => void) | null = null;
  private answered = false;
  private myLink: FakeLink | null = null;
  private linkWaiters: Array<{ ok: (l: FakeLink) => void; fail: (e: Error) => void }> = [];
  private connectWaiters: Array<{ ok: () => void; fail: (e: Error) => void }> = [];
  private connectedFlag = false;
  muted = false;
  readonly remoteStream: MediaStream | null = null;
  readonly token: string;
  offerSdp = '';
  answerSdp = '';

  constructor(
    private readonly net: FakeNet,
    private readonly kind: 'data' | 'audio',
    readonly role: RtcRole,
    readonly config: IceConfig,
  ) {
    this.token = net.token();
  }

  private sdp(): string {
    const policy = this.net.leakHostCandidates ? 'all' : this.config.policy;
    const custom = this.net.nextCandidates;
    const media = this.net.nextMedia;
    this.net.nextCandidates = null;
    this.net.nextMedia = null;
    return fakeSdp(this.kind, this.token, policy, { ...(custom ? { candidates: custom } : {}), ...(media ? { media } : {}) });
  }

  async createOffer(): Promise<string> {
    await new Promise((r) => setTimeout(r, this.net.latencyMs));
    this.net.pending.set(this.token, this);
    this.offerSdp = this.sdp();
    return this.offerSdp;
  }

  async acceptOffer(sdp: string): Promise<string> {
    const token = /a=fake:(\w+)/.exec(sdp)?.[1];
    const offerer = token ? this.net.pending.get(token) : undefined;
    if (!offerer) throw new Error('offerta sconosciuta');
    await new Promise((r) => setTimeout(r, this.net.latencyMs));
    this.peer = offerer;
    offerer.peer = this;
    this.answerSdp = this.sdp();
    return this.answerSdp;
  }

  async acceptAnswer(sdp: string): Promise<void> {
    if (!/a=fake:\w+/.test(sdp)) throw new Error('risposta non valida');
    this.answered = true;
    if (this.net.neverConnect) return;
    if (this.kind === 'data' && this.peer) {
      const [a, b] = linkPair({ latencyMs: this.net.latencyMs });
      this.net.links.push(a, b);
      this.myLink = a;
      this.peer.myLink = b;
    }
    this.markConnected();
    this.peer?.markConnected();
    for (const w of this.linkWaiters.splice(0)) if (this.myLink) w.ok(this.myLink);
    for (const w of this.peer?.linkWaiters.splice(0) ?? []) if (this.peer?.myLink) w.ok(this.peer.myLink);
  }

  private markConnected(): void {
    this.connectedFlag = true;
    for (const w of this.connectWaiters.splice(0)) w.ok();
  }

  connected(timeoutMs: number): Promise<void> {
    if (this.connectedFlag) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error('sessione chiusa'));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout del collegamento')), timeoutMs);
      this.connectWaiters.push({
        ok: () => {
          clearTimeout(t);
          resolve();
        },
        fail: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
    });
  }

  link(timeoutMs: number): Promise<DataLink> {
    if (this.myLink) return Promise.resolve(this.myLink);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout del canale dati')), timeoutMs);
      this.linkWaiters.push({
        ok: (l) => {
          clearTimeout(t);
          resolve(l);
        },
        fail: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
    });
  }

  onClosed(handler: (reason: string) => void): void {
    this.closedHandler = handler;
  }

  onRemoteStream(): void {
    // nessun flusso reale nei test
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.connectWaiters.splice(0)) w.fail(new Error('sessione chiusa'));
    for (const w of this.linkWaiters.splice(0)) w.fail(new Error('sessione chiusa'));
    void this.myLink?.close();
    this.closedHandler?.('chiusa');
    if (this.peer && !this.peer.closed) {
      // Il browser dell'altro se ne accorge dopo un attimo.
      const p = this.peer;
      setTimeout(() => p.remoteGone(), this.net.latencyMs + 5);
    }
  }

  private remoteGone(): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.connectWaiters.splice(0)) w.fail(new Error('sessione chiusa'));
    for (const w of this.linkWaiters.splice(0)) w.fail(new Error('sessione chiusa'));
    this.closedHandler?.('il collegamento è caduto');
  }

  get isAnswered(): boolean {
    return this.answered;
  }

  get wasClosed(): boolean {
    return this.closed;
  }
}

export type { FakeSession };
