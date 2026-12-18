import { UserError } from '../domain/errors.js';
import type { AudioSession, DataLink, DataSession, IceConfig, RtcFactory, RtcRole } from '../domain/rtc.js';
import { RtcUnavailable } from '../domain/rtc.js';

export interface GatherOptions {
  graceMs: number;
  capMs: number;
}

const DEFAULT_GATHER: GatherOptions = { graceMs: 1800, capMs: 8000 };
const DISCONNECT_GRACE_MS = 6000;
const CHANNEL_LABEL = 'anonymx';
const HIGH_WATER = 1 << 20;
const LOW_WATER = 256 * 1024;
const MAX_BACKLOG_FRAMES = 256;
const MAX_BACKLOG_BYTES = 4 * 1024 * 1024;
const AUDIO_MAX_BITRATE = 32_000;

interface Waiter<T> {
  ok(value: T): void;
  fail(error: Error): void;
}

export class BrowserRtc implements RtcFactory {
  constructor(private readonly gather: GatherOptions = DEFAULT_GATHER) {}

  static supported(): boolean {
    return typeof RTCPeerConnection === 'function';
  }

  data(config: IceConfig, role: RtcRole): DataSession {
    if (!BrowserRtc.supported()) throw new RtcUnavailable('WebRTC non disponibile');
    return new BrowserDataSession(config, role, this.gather);
  }

  async audio(config: IceConfig, role: RtcRole): Promise<AudioSession> {
    if (!BrowserRtc.supported()) throw new RtcUnavailable('WebRTC non disponibile');
    const stream = await openMicrophone();
    try {
      return new BrowserAudioSession(config, role, this.gather, stream);
    } catch (e) {
      for (const t of stream.getTracks()) t.stop();
      throw e;
    }
  }
}

export async function openMicrophone(): Promise<MediaStream> {
  const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!devices?.getUserMedia) {
    throw new UserError('Il microfono non è disponibile: servono una connessione protetta (HTTPS) e un browser aggiornato.');
  }
  try {
    return await devices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false,
    });
  } catch (e) {
    const name = e instanceof DOMException || e instanceof Error ? e.name : '';
    switch (name) {
      case 'NotAllowedError':
      case 'SecurityError':
        throw new UserError('Per telefonare serve il permesso di usare il microfono: consentilo dalle impostazioni del sito.');
      case 'NotFoundError':
      case 'OverconstrainedError':
        throw new UserError('Non trovo nessun microfono su questo dispositivo.');
      case 'NotReadableError':
      case 'AbortError':
        throw new UserError('Il microfono è occupato o non risponde: chiudi le altre app che lo stanno usando.');
      default:
        throw new UserError('Impossibile usare il microfono.');
    }
  }
}

abstract class BrowserSession {
  protected readonly pc: RTCPeerConnection;
  private closed = false;
  private connectedFlag = false;
  private closeHandler: ((reason: string) => void) | null = null;
  private closeNotified = false;
  private readonly connectWaiters = new Set<Waiter<void>>();
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    config: IceConfig,
    protected readonly role: RtcRole,
    private readonly gather: GatherOptions,
  ) {
    this.pc = new RTCPeerConnection({
      iceServers: config.servers.map((s) => ({ urls: s.urls, username: s.username, credential: s.credential })),
      iceTransportPolicy: config.policy,
      bundlePolicy: 'max-bundle',
      iceCandidatePoolSize: 0,
    });
    this.pc.addEventListener('connectionstatechange', () => this.onState());
  }

  protected abstract prepareOffer(): void;
  protected abstract prepareAnswer(): void;
  protected abstract release(): void;
  protected abstract failPending(error: Error): void;
  protected onConnected(): void {}

  async createOffer(): Promise<string> {
    this.prepareOffer();
    await this.pc.setLocalDescription(await this.pc.createOffer());
    return this.gathered();
  }

  async acceptOffer(sdp: string): Promise<string> {
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    this.prepareAnswer();
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    return this.gathered();
  }

  async acceptAnswer(sdp: string): Promise<void> {
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
  }

  connected(timeoutMs: number): Promise<void> {
    if (this.connectedFlag) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error('sessione chiusa'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.connectWaiters.delete(waiter);
        reject(new Error('timeout del collegamento'));
      }, timeoutMs);
      const waiter: Waiter<void> = {
        ok: () => {
          clearTimeout(timer);
          resolve();
        },
        fail: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.connectWaiters.add(waiter);
    });
  }

  onClosed(handler: (reason: string) => void): void {
    this.closeHandler = handler;
    if (this.closed) this.notifyClosed('chiusa');
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearDisconnectTimer();
    this.fail(new Error('sessione chiusa'));
    this.release();
    try {
      this.pc.close();
    } catch {
    }
    this.notifyClosed('chiusa');
  }

  private fail(error: Error): void {
    for (const w of [...this.connectWaiters]) w.fail(error);
    this.connectWaiters.clear();
    this.failPending(error);
  }

  private notifyClosed(reason: string): void {
    if (this.closeNotified || !this.closeHandler) return;
    this.closeNotified = true;
    this.closeHandler(reason);
  }

  private clearDisconnectTimer(): void {
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
    this.disconnectTimer = null;
  }

  private onState(): void {
    if (this.closed) return;
    switch (this.pc.connectionState) {
      case 'connected':
        this.clearDisconnectTimer();
        if (!this.connectedFlag) {
          this.connectedFlag = true;
          for (const w of [...this.connectWaiters]) w.ok();
          this.connectWaiters.clear();
          this.onConnected();
        }
        return;
      case 'disconnected':
        if (!this.disconnectTimer) this.disconnectTimer = setTimeout(() => this.drop('il collegamento si è interrotto'), DISCONNECT_GRACE_MS);
        return;
      case 'failed':
        this.drop('collegamento non riuscito');
        return;
      case 'closed':
        this.drop('chiuso');
        return;
      default:
        return;
    }
  }

  private drop(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.clearDisconnectTimer();
    this.fail(new Error(reason));
    this.release();
    try {
      this.pc.close();
    } catch {
    }
    this.notifyClosed(reason);
  }

  private async gathered(): Promise<string> {
    const pc = this.pc;
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        let grace: ReturnType<typeof setTimeout> | null = null;
        let cap: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          pc.removeEventListener('icecandidate', onCandidate);
          pc.removeEventListener('icegatheringstatechange', onGathering);
          if (grace) clearTimeout(grace);
          if (cap) clearTimeout(cap);
          resolve();
        };
        const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
          if (ev.candidate === null) return finish();
          grace ??= setTimeout(finish, this.gather.graceMs);
        };
        const onGathering = () => {
          if (pc.iceGatheringState === 'complete') finish();
        };
        cap = setTimeout(finish, this.gather.capMs);
        pc.addEventListener('icecandidate', onCandidate);
        pc.addEventListener('icegatheringstatechange', onGathering);
      });
    }
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new Error('descrizione locale mancante');
    return sdp;
  }
}

class BrowserDataSession extends BrowserSession implements DataSession {
  private channel: RTCDataChannel | null = null;
  private linkValue: BrowserLink | null = null;
  private linkReady = false;
  private readonly linkWaiters = new Set<Waiter<DataLink>>();

  constructor(config: IceConfig, role: RtcRole, gather: GatherOptions) {
    super(config, role, gather);
    if (role === 'answerer') {
      this.pc.addEventListener('datachannel', (ev) => {
        if (this.channel || ev.channel.label !== CHANNEL_LABEL) {
          ev.channel.close();
          return;
        }
        this.adopt(ev.channel);
      });
    }
  }

  protected prepareOffer(): void {
    this.adopt(this.pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
  }

  protected prepareAnswer(): void {
  }

  private adopt(dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = LOW_WATER;
    this.channel = dc;
    const link = new BrowserLink(dc);
    this.linkValue = link;
    const opened = () => {
      this.linkReady = true;
      for (const w of [...this.linkWaiters]) w.ok(link);
      this.linkWaiters.clear();
    };
    if (dc.readyState === 'open') opened();
    else dc.addEventListener('open', opened, { once: true });
  }

  link(timeoutMs: number): Promise<DataLink> {
    if (this.linkReady && this.linkValue) return Promise.resolve(this.linkValue);
    return new Promise<DataLink>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.linkWaiters.delete(waiter);
        reject(new Error('timeout del canale dati'));
      }, timeoutMs);
      const waiter: Waiter<DataLink> = {
        ok: (l) => {
          clearTimeout(timer);
          resolve(l);
        },
        fail: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.linkWaiters.add(waiter);
    });
  }

  protected release(): void {
    try {
      this.channel?.close();
    } catch {
    }
  }

  protected failPending(error: Error): void {
    for (const w of [...this.linkWaiters]) w.fail(error);
    this.linkWaiters.clear();
  }
}

class BrowserLink implements DataLink {
  private handler: ((d: Uint8Array) => void) | null = null;
  private backlog: Uint8Array[] = [];
  private backlogBytes = 0;
  private closeHandler: (() => void) | null = null;
  private closeNotified = false;
  private wakers: Array<() => void> = [];

  constructor(private readonly dc: RTCDataChannel) {
    dc.addEventListener('message', (ev: MessageEvent) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const data = new Uint8Array(ev.data);
      if (this.handler) {
        this.handler(data);
        return;
      }
      this.backlog.push(data);
      this.backlogBytes += data.length;
      if (this.backlog.length > MAX_BACKLOG_FRAMES || this.backlogBytes > MAX_BACKLOG_BYTES) {
        this.backlog = [];
        dc.close();
      }
    });
    dc.addEventListener('bufferedamountlow', () => this.wake());
    dc.addEventListener('close', () => {
      this.wake();
      this.notifyClose();
    });
  }

  get isOpen(): boolean {
    return this.dc.readyState === 'open';
  }

  private wake(): void {
    const w = this.wakers;
    this.wakers = [];
    for (const f of w) f();
  }

  private notifyClose(): void {
    if (this.closeNotified || !this.closeHandler) return;
    this.closeNotified = true;
    this.closeHandler();
  }

  private nextTick(): Promise<void> {
    return new Promise<void>((resolve) => {
      const t = setTimeout(done, 200);
      function done() {
        clearTimeout(t);
        resolve();
      }
      this.wakers.push(done);
    });
  }

  async send(data: Uint8Array): Promise<void> {
    while (this.dc.readyState === 'open' && this.dc.bufferedAmount > HIGH_WATER) await this.nextTick();
    if (this.dc.readyState !== 'open') throw new Error('canale chiuso');
    this.dc.send(data as Uint8Array<ArrayBuffer>);
  }

  onMessage(handler: (data: Uint8Array) => void): void {
    this.handler = handler;
    const pending = this.backlog;
    this.backlog = [];
    this.backlogBytes = 0;
    for (const d of pending) handler(d);
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
    if (this.dc.readyState === 'closed') this.notifyClose();
  }

  async close(): Promise<void> {
    const deadline = Date.now() + 5000;
    while (this.dc.readyState === 'open' && this.dc.bufferedAmount > 0 && Date.now() < deadline) await this.nextTick();
    if (this.dc.readyState === 'open') await new Promise((r) => setTimeout(r, 120));
    try {
      this.dc.close();
    } catch {
    }
  }
}

class BrowserAudioSession extends BrowserSession implements AudioSession {
  private mutedValue = false;
  private remote: MediaStream | null = null;
  private remoteHandler: ((s: MediaStream) => void) | null = null;
  private sender: RTCRtpSender | null = null;

  constructor(
    config: IceConfig,
    role: RtcRole,
    gather: GatherOptions,
    private readonly local: MediaStream,
  ) {
    super(config, role, gather);
    this.pc.addEventListener('track', (ev: RTCTrackEvent) => {
      if (ev.track.kind !== 'audio') return;
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.remote = stream;
      this.remoteHandler?.(stream);
    });
  }

  get muted(): boolean {
    return this.mutedValue;
  }

  get remoteStream(): MediaStream | null {
    return this.remote;
  }

  onRemoteStream(handler: (stream: MediaStream) => void): void {
    this.remoteHandler = handler;
    if (this.remote) handler(this.remote);
  }

  setMuted(muted: boolean): void {
    this.mutedValue = muted;
    for (const t of this.local.getAudioTracks()) t.enabled = !muted;
  }

  private addLocalTrack(): void {
    const track = this.local.getAudioTracks()[0];
    if (!track) throw new UserError('Non trovo nessun microfono su questo dispositivo.');
    track.enabled = !this.mutedValue;
    this.sender = this.pc.addTrack(track, this.local);
  }

  protected prepareOffer(): void {
    this.addLocalTrack();
  }

  protected prepareAnswer(): void {
    this.addLocalTrack();
  }

  protected override onConnected(): void {
    const sender = this.sender;
    if (!sender) return;
    void (async () => {
      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        params.encodings[0]!.maxBitrate = AUDIO_MAX_BITRATE;
        await sender.setParameters(params);
      } catch {
      }
    })();
  }

  protected release(): void {
    for (const t of this.local.getTracks()) t.stop();
  }

  protected failPending(): void {
  }
}
