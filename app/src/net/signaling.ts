import { b64, b64u, concat, fromB64, fromB64u, u16be, utf8, type Bytes } from '../core/bytes.js';
import { signMessage, type Identity } from '../core/identity.js';
import { normalizeAudience } from './audience.js';

export const PROTOCOL_VERSION = 2;
const AUTH_DOMAIN = utf8('ANONYMX-AUTH-v2');

export type AccountKind = 'standard' | 'guest';

export type ConnectionState =
 | 'idle'
  | 'connecting'
  | 'authenticating'
  | 'online'
 | 'offline'
 | 'replaced'
 | 'rejected';

export interface TurnCredentials {
  uris: string[];
  username: string;
  credential: string;
  ttl: number;
}

export type RelayErrorCode = 'UNREACHABLE' | 'TOO_LARGE' | 'RATE_LIMITED' | 'NOT_AUTHENTICATED';

export interface SignalingEvents {
  state: (state: ConnectionState, detail?: string) => void;
  deliver: (payload: Bytes) => void;
  relayError: (code: RelayErrorCode, cid: string | undefined) => void;
  turn: (credentials: TurnCredentials | null) => void;
}

export interface SignalingOptions {
  url: string;
  identity: Identity;
  kind: AccountKind;
  acceptsGuests: () => boolean;
  WebSocketImpl?: typeof WebSocket;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  random?: () => number;
  now?: () => number;
}

export function buildAuthBlob(params: {
  publicKey: Uint8Array;
  challenge: Uint8Array;
  kind: AccountKind;
  acceptsGuests: boolean;
  audience: string;
}): Bytes {
  const aud = utf8(params.audience);
  return concat(
    AUTH_DOMAIN,
    Uint8Array.of(0x00),
    Uint8Array.of(params.kind === 'standard' ? 0x01 : 0x02),
    Uint8Array.of(params.acceptsGuests ? 0x01 : 0x00),
    params.publicKey,
    params.challenge,
    u16be(aud.length),
    aud,
  );
}

type Listener<K extends keyof SignalingEvents> = SignalingEvents[K];

export class SignalingClient {
  private ws: WebSocket | null = null;
  private currentState: ConnectionState = 'idle';
  private wanted = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners: { [K in keyof SignalingEvents]: Set<Listener<K>> } = {
    state: new Set(),
    deliver: new Set(),
    relayError: new Set(),
    turn: new Set(),
  };
  private turnCredentials: TurnCredentials | null = null;
  private turnIssuedAt = 0;
  private readonly turnWaiters = new Set<() => void>();
  readonly audience: string;

  constructor(private readonly options: SignalingOptions) {
    const audience = normalizeAudience(options.url);
    if (audience === null) throw new Error(`URL del server non valido: ${options.url}`);
    this.audience = audience;
  }

  get state(): ConnectionState {
    return this.currentState;
  }

  get turn(): TurnCredentials | null {
    return this.turnCredentials;
  }

  private nowMs(): number {
    return (this.options.now ?? Date.now)();
  }

  turnExpiresInMs(): number {
    if (!this.turnCredentials) return 0;
    return Math.max(0, this.turnIssuedAt + this.turnCredentials.ttl * 1000 - this.nowMs());
  }

  refreshTurn(timeoutMs = 5000): Promise<TurnCredentials | null> {
    const ws = this.ws;
    if (!ws || this.currentState !== 'online') return Promise.resolve(this.turnCredentials);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.turnWaiters.delete(done);
        resolve(this.turnCredentials);
      };
      const timer = setTimeout(done, timeoutMs);
      this.turnWaiters.add(done);
      try {
        ws.send(JSON.stringify({ t: 'TURN' }));
      } catch {
        done();
      }
    });
  }

  on<K extends keyof SignalingEvents>(event: K, handler: SignalingEvents[K]): () => void {
    this.listeners[event].add(handler);
    return () => this.listeners[event].delete(handler);
  }

  private emit<K extends keyof SignalingEvents>(event: K, ...args: Parameters<SignalingEvents[K]>): void {
    for (const h of this.listeners[event]) {
      try {
        (h as (...a: unknown[]) => void)(...args);
      } catch {
      }
    }
  }

  private setState(state: ConnectionState, detail?: string): void {
    if (this.currentState === state && detail === undefined) return;
    this.currentState = state;
    this.emit('state', state, detail);
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.attempt = 0;
    this.open();
  }

  stop(): void {
    this.wanted = false;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close(1000);
      } catch {
      }
    }
    this.setState('idle');
  }

  reconnectNow(): void {
    if (!this.wanted || this.currentState === 'online' || this.currentState === 'replaced' || this.currentState === 'rejected') return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) this.dropSocket();
    this.open();
  }

  reauthenticate(): void {
    if (!this.wanted) return;
    if (this.currentState === 'replaced' || this.currentState === 'rejected') return;
    this.dropSocket();
    this.attempt = 0;
    this.open();
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.reconnectTimer = this.pingTimer = this.pongTimer = null;
  }

  private dropSocket(): void {
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
      }
    }
  }

  private open(): void {
    const Impl = this.options.WebSocketImpl ?? globalThis.WebSocket;
    if (!Impl) throw new Error('WebSocket non disponibile in questo ambiente');
    this.setState('connecting');
    let ws: WebSocket;
    try {
      ws = new Impl(this.options.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onmessage = (ev) => this.onMessage(ws, ev.data);
    ws.onclose = () => this.onClose(ws);
    ws.onerror = () => {
    };
  }

  private onClose(ws: WebSocket): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.clearTimers();
    if (!this.wanted) return;
    if (this.currentState === 'replaced' || this.currentState === 'rejected') return;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.wanted) return;
    this.setState('offline');
    const min = this.options.backoffMinMs ?? 1000;
    const max = this.options.backoffMaxMs ?? 30_000;
    const rnd = this.options.random ?? Math.random;
    const base = Math.min(max, min * 2 ** Math.min(this.attempt, 16));
    const delay = Math.round(base / 2 + (rnd() * base) / 2);
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.wanted) this.open();
    }, delay);
  }

  private onMessage(ws: WebSocket, data: unknown): void {
    if (this.ws !== ws || typeof data !== 'string') return;
    let frame: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      frame = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    switch (frame.t) {
      case 'HELLO':
        this.onHello(ws, frame);
        return;
      case 'AUTH_OK':
        this.onAuthOk(ws, frame);
        return;
      case 'AUTH_ERR':
        this.onAuthErr(frame);
        return;
      case 'DELIVER':
        if (typeof frame.payload === 'string') {
          try {
            this.emit('deliver', fromB64(frame.payload));
          } catch {
          }
        }
        return;
      case 'RELAY_ERR':
        if (typeof frame.code === 'string') {
          this.emit(
            'relayError',
            frame.code as RelayErrorCode,
            typeof frame.cid === 'string' ? frame.cid : undefined,
          );
        }
        return;
      case 'PONG':
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = null;
        return;
      case 'TURN_OK':
        this.storeTurn(frame.turn);
        for (const w of [...this.turnWaiters]) w();
        return;
      case 'BYE':
        if (frame.reason === 'REPLACED') {
          this.setState('replaced');
          this.dropSocket();
        }
        return;
      default:
        return;
    }
  }

  private onHello(ws: WebSocket, frame: Record<string, unknown>): void {
    const { challenge, minVer } = frame;
    if (typeof challenge !== 'string' || typeof minVer !== 'number') return;
    if (minVer > PROTOCOL_VERSION) {
      this.setState('rejected', 'UNSUPPORTED_VERSION');
      this.dropSocket();
      return;
    }
    let challengeBytes: Bytes;
    try {
      challengeBytes = fromB64u(challenge);
    } catch {
      return;
    }
    if (challengeBytes.length !== 32) return;

    const { identity, kind } = this.options;
    const acceptsGuests = this.options.acceptsGuests();
    const blob = buildAuthBlob({
      publicKey: identity.publicKey,
      challenge: challengeBytes,
      kind,
      acceptsGuests,
      audience: this.audience,
    });
    this.setState('authenticating');
    ws.send(
      JSON.stringify({
        t: 'AUTH',
        fp: identity.fingerprint,
        pub: b64u(identity.publicKey),
        sig: b64u(signMessage(identity, blob)),
        kind,
        acceptsGuests,
        aud: this.audience,
      }),
    );
  }

  private onAuthOk(ws: WebSocket, frame: Record<string, unknown>): void {
    this.attempt = 0;
    this.storeTurn(frame.turn);
    this.setState('online');
    this.startHeartbeat(ws);
  }

  private storeTurn(turn: unknown): void {
    this.turnCredentials = null;
    this.turnIssuedAt = 0;
    if (typeof turn === 'object' && turn !== null) {
      const t = turn as Record<string, unknown>;
      if (Array.isArray(t.uris) && typeof t.username === 'string' && typeof t.credential === 'string' && typeof t.ttl === 'number' && t.ttl > 0) {
        this.turnCredentials = {
          uris: t.uris.filter((u): u is string => typeof u === 'string'),
          username: t.username,
          credential: t.credential,
          ttl: t.ttl,
        };
        this.turnIssuedAt = this.nowMs();
      }
    }
    this.emit('turn', this.turnCredentials);
  }

  private onAuthErr(frame: Record<string, unknown>): void {
    const code = typeof frame.code === 'string' ? frame.code : 'UNKNOWN';
    if (code === 'RATE_LIMITED') {
      return;
    }
    this.setState('rejected', code);
    this.dropSocket();
  }

  private startHeartbeat(ws: WebSocket): void {
    const interval = this.options.pingIntervalMs ?? 25_000;
    const timeout = this.options.pongTimeoutMs ?? 10_000;
    this.pingTimer = setInterval(() => {
      if (this.ws !== ws) return;
      try {
        ws.send(JSON.stringify({ t: 'PING' }));
      } catch {
        return;
      }
      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        if (this.ws === ws) {
          this.dropSocket();
          this.scheduleReconnect();
        }
      }, timeout);
    }, interval);
  }

  send(toFingerprint: string, payload: Uint8Array, cid?: string): boolean {
    const ws = this.ws;
    if (!ws || this.currentState !== 'online') return false;
    try {
      ws.send(JSON.stringify(cid === undefined ? { t: 'RELAY', to: toFingerprint, payload: b64(payload) } : { t: 'RELAY', to: toFingerprint, payload: b64(payload), cid }));
      return true;
    } catch {
      return false;
    }
  }
}
