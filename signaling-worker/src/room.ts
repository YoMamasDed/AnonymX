import type { Logger } from '../../signaling-server/src/logger.js';
import { KeyedLimiter, SessionLimiter } from '../../signaling-server/src/ratelimit.js';
import { SessionRegistry, type SessionHandle } from '../../signaling-server/src/registry.js';
import {
  encodeFrame,
  parseClientFrame,
  PROTOCOL_VERSION,
  type AccountKind,
  type AuthErrorCode,
  type AuthFrame,
  type ByeReason,
  type RelayErrorCode,
  type RelayFrame,
  type ServerFrame,
  type TurnCredentials,
} from '../../signaling-server/src/protocol.js';
import type { WorkerConfig } from './config.js';
import {
  buildAuthBlob,
  byteLength,
  fingerprintOf,
  fromB64url,
  generateChallenge,
  generateSessionId,
  hmacSha256B64url,
  makeTurnCredentials,
  randomBytes,
  toBase64Url,
  utf8,
  verifyEd25519,
} from './crypto-web.js';
import { networkOrigin } from './origin.js';

export interface Conn {
  readonly open: boolean;
  send(data: string): void;
  close(code: number, reason: string): void;
}

type SessionState = 'awaiting-auth' | 'authenticated' | 'closing';

interface Session {
  readonly id: string;
  readonly conn: Conn;
  readonly challenge: Uint8Array<ArrayBuffer>;
  readonly challengeExpiresAt: number;
  readonly originKey: string;
  state: SessionState;
  fingerprint: string | null;
  kind: AccountKind | null;
  acceptsGuests: boolean;
  limiter: SessionLimiter | null;
  lastSeenMs: number;
  preAuthFrames: number;
  pingLimiter: SessionLimiter;
  authTimer: ReturnType<typeof setTimeout> | null;
  counted: boolean;
}

export interface SignalingRoomOptions {
  config: WorkerConfig;
  logger: Logger;
}

export class SignalingRoom {
  private readonly config: WorkerConfig;
  private readonly log: Logger;
  private readonly registry = new SessionRegistry();
  private readonly authLimiter: KeyedLimiter;
  private readonly globalAuthLimiter: SessionLimiter;
  private readonly sessions = new Set<Session>();
  private readonly originConnections = new Map<string, number>();

  private originSalt: Uint8Array<ArrayBuffer> | null = null;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: SignalingRoomOptions) {
    this.config = options.config;
    this.log = options.logger;
    this.authLimiter = new KeyedLimiter({
      capacity: this.config.authBurst,
      refillPerSec: this.config.authRefillPerSec,
    });
    this.globalAuthLimiter = new SessionLimiter({
      capacity: this.config.authGlobalBurst,
      refillPerSec: this.config.authGlobalRefillPerSec,
    });
  }

  start(): void {
    this.heartbeatTimer = setInterval(() => this.sweepHeartbeats(), this.config.heartbeatIntervalSec * 1000);
    this.sweepTimer = setInterval(() => this.authLimiter.sweep(), 60_000);
    this.log.info('signaling room avviata', {
      audience: this.config.audience,
      turn: this.config.turnSecret !== null,
    });
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    if (this.sweepTimer !== null) clearInterval(this.sweepTimer);
    this.heartbeatTimer = null;
    this.sweepTimer = null;

    this.registry.closeAll('SERVER_SHUTDOWN');
    for (const session of [...this.sessions]) {
      this.closeSession(session, 'SERVER_SHUTDOWN');
    }
    await this.chain;
  }

  get activeSessions(): number {
    return this.registry.activeSessions;
  }

  get openConnections(): number {
    return this.sessions.size;
  }

  handleUpgrade(request: Request): Response {
    if (!isWebSocketUpgrade(request)) {
      return upgradeRequired();
    }

    const pair = new WebSocketPair();
    const client = pair[0]!;
    const server = pair[1]!;
    server.accept();

    const conn = connOf(server);
    let session: Session | null = null;
    const early: Array<string | ArrayBuffer> = [];
    let deliver: ((data: string | ArrayBuffer) => void) | null = null;

    server.addEventListener('message', (event) => {
      const data = (event as MessageEvent).data as string | ArrayBuffer;
      if (deliver !== null) deliver(data);
      else early.push(data);
    });
    server.addEventListener('close', () => {
      this.enqueue(() => {
        if (session !== null) this.cleanupSession(session);
      });
    });
    server.addEventListener('error', () => {
      this.enqueue(() => {
        if (session !== null) this.cleanupSession(session);
      });
    });

    const remote = request.headers.get('CF-Connecting-IP') ?? '';
    const now = Date.now();
    this.enqueue(async () => {
      const created = await this.createSession(conn, remote, now);
      if (created === null) return;
      session = created;
      deliver = (data: string | ArrayBuffer) => {
        this.enqueue(() => this.onSocketData(created, data));
      };
      for (const d of early.splice(0)) deliver(d);
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  private async createSession(conn: Conn, remoteAddress: string, now: number): Promise<Session | null> {
    if (this.originSalt === null) this.originSalt = randomBytes(32);
    const originKey = await hmacSha256B64url(this.originSalt, utf8(networkOrigin(remoteAddress)));

    if (this.sessions.size >= this.config.maxConnections) {
      this.log.debug('connessione oltre il tetto globale');
      conn.close(1013, 'try again later');
      return null;
    }

    const open = this.originConnections.get(originKey) ?? 0;
    if (open >= this.config.maxConnectionsPerOrigin) {
      this.log.debug('connessione oltre il tetto per origine');
      conn.close(1013, 'try again later');
      return null;
    }
    this.originConnections.set(originKey, open + 1);

    const session: Session = {
      id: generateSessionId(),
      conn,
      challenge: generateChallenge(),
      challengeExpiresAt: now + this.config.challengeTtlSec * 1000,
      originKey,
      state: 'awaiting-auth',
      fingerprint: null,
      kind: null,
      acceptsGuests: true,
      limiter: null,
      lastSeenMs: now,
      preAuthFrames: 0,
      pingLimiter: new SessionLimiter({ capacity: 5, refillPerSec: 0.5 }, now),
      authTimer: null,
      counted: true,
    };

    this.sessions.add(session);

    session.authTimer = setTimeout(() => {
      if (session.state === 'awaiting-auth') this.closeSession(session, 'IDLE_TIMEOUT');
    }, this.config.challengeTtlSec * 1000);

    this.send(session, {
      t: 'HELLO',
      ver: PROTOCOL_VERSION,
      challenge: toBase64Url(session.challenge),
      serverTime: now,
      minVer: PROTOCOL_VERSION,
    });

    return session;
  }

  private onSocketData(session: Session, data: string | ArrayBuffer): void {
    if (typeof data !== 'string') {
      this.protocolViolation(session, 'frame binario');
      return;
    }
    if (byteLength(data) > this.config.maxFrameBytes) {
      this.protocolViolation(session, 'frame oltre il limite');
      return;
    }
    this.onMessage(session, data);
  }

  private enqueue(task: () => void | Promise<void>): void {
    this.chain = this.chain.then(task).catch((err: unknown) => {
      this.log.error('errore interno', { message: err instanceof Error ? err.message : String(err) });
    });
  }

  private async onMessage(session: Session, raw: string): Promise<void> {
    if (session.state === 'closing') return;
    session.lastSeenMs = Date.now();

    if (session.state === 'awaiting-auth' && ++session.preAuthFrames > this.config.maxPreAuthFrames) {
      this.protocolViolation(session, "troppi frame prima dell'autenticazione");
      return;
    }

    const parsed = parseClientFrame(raw, this.config.maxPayloadBytes);
    if (!parsed.ok) {
      this.protocolViolation(session, parsed.reason);
      return;
    }

    switch (parsed.frame.t) {
      case 'AUTH':
        await this.handleAuth(session, parsed.frame);
        return;
      case 'RELAY':
        this.handleRelay(session, parsed.frame);
        return;
      case 'PING':
        if (!session.pingLimiter.allow()) {
          this.protocolViolation(session, 'PING troppo frequenti');
          return;
        }
        this.send(session, { t: 'PONG' });
        return;
      case 'TURN':
        await this.handleTurnRequest(session);
        return;
    }
  }

  private async handleAuth(session: Session, frame: AuthFrame): Promise<void> {
    if (session.state === 'authenticated') {
      this.sendAuthError(session, 'ALREADY_AUTHENTICATED');
      return;
    }

    const now = Date.now();

    if (!this.authLimiter.allow(session.originKey, now)) {
      this.sendAuthError(session, 'RATE_LIMITED');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    if (!this.globalAuthLimiter.allow(now)) {
      this.sendAuthError(session, 'RATE_LIMITED');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    if (now > session.challengeExpiresAt) {
      this.sendAuthError(session, 'BAD_SIGNATURE');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    if (frame.aud !== this.config.audience) {
      this.sendAuthError(session, 'BAD_AUDIENCE');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    const publicKeyRaw = fromB64url(frame.pub);
    const signature = fromB64url(frame.sig);
    if (publicKeyRaw === null || signature === null || publicKeyRaw.length !== 32 || signature.length !== 64) {
      this.sendAuthError(session, 'BAD_FRAME');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    const expectedFingerprint = await fingerprintOf(publicKeyRaw);
    if (expectedFingerprint !== frame.fp) {
      this.sendAuthError(session, 'BAD_FINGERPRINT');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    const blob = buildAuthBlob({
      publicKeyRaw,
      challenge: session.challenge,
      kind: frame.kind,
      acceptsGuests: frame.acceptsGuests,
      audience: frame.aud,
    });

    if (!(await verifyEd25519(publicKeyRaw, blob, signature))) {
      this.sendAuthError(session, 'BAD_SIGNATURE');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    if (session.authTimer !== null) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }

    session.state = 'authenticated';
    session.fingerprint = frame.fp;
    session.kind = frame.kind;
    session.acceptsGuests = frame.acceptsGuests;
    session.limiter = new SessionLimiter(
      { capacity: this.config.relayBurst, refillPerSec: this.config.relayRefillPerSec },
      now,
    );

    this.registry.register(this.toHandle(session));

    this.log.info('sessione autenticata', {
      kind: frame.kind,
      active: this.registry.activeSessions,
    });

    this.send(session, {
      t: 'AUTH_OK',
      sessionId: session.id,
      turn: await this.issueTurn(),
    });
  }

  private async handleTurnRequest(session: Session): Promise<void> {
    if (session.state !== 'authenticated') {
      this.protocolViolation(session, "TURN prima dell'autenticazione");
      return;
    }
    if (session.limiter !== null && !session.limiter.allow()) return;
    this.send(session, { t: 'TURN_OK', turn: await this.issueTurn() });
  }

  private handleRelay(session: Session, frame: RelayFrame): void {
    if (session.state !== 'authenticated' || session.fingerprint === null || session.kind === null) {
      this.sendRelayError(session, 'NOT_AUTHENTICATED', frame.cid);
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    if (session.limiter !== null && !session.limiter.allow()) {
      this.sendRelayError(session, 'RATE_LIMITED', frame.cid);
      return;
    }

    if (frame.to === session.fingerprint) return;

    this.registry.route(frame.to, session.kind, frame.payload);
  }

  private async issueTurn(): Promise<TurnCredentials | null> {
    if (this.config.turnSecret === null) return null;
    const { username, credential, ttl } = await makeTurnCredentials({
      sharedSecret: this.config.turnSecret,
      ttlSec: this.config.turnTtlSec,
    });
    return { uris: this.config.turnUris, username, credential, ttl };
  }

  private toHandle(session: Session): SessionHandle {
    return {
      sessionId: session.id,
      fingerprint: session.fingerprint!,
      kind: session.kind!,
      acceptsGuests: session.acceptsGuests,
      deliver: (payload: string) => {
        if (!session.conn.open || session.state === 'closing') return false;
        this.send(session, { t: 'DELIVER', payload });
        return true;
      },
      close: (reason) => this.closeSession(session, reason),
    };
  }

  private send(session: Session, frame: ServerFrame): void {
    if (!session.conn.open) return;
    try {
      session.conn.send(encodeFrame(frame));
    } catch {
    }
  }

  private sendAuthError(session: Session, code: AuthErrorCode): void {
    this.send(session, { t: 'AUTH_ERR', code });
  }

  private sendRelayError(session: Session, code: RelayErrorCode, cid?: string): void {
    this.send(session, cid === undefined ? { t: 'RELAY_ERR', code } : { t: 'RELAY_ERR', code, cid });
  }

  private protocolViolation(session: Session, reason: string): void {
    this.log.debug('violazione di protocollo', { reason });
    this.closeSession(session, 'PROTOCOL_ERROR');
  }

  private closeSession(session: Session, reason: ByeReason): void {
    if (session.state === 'closing') return;
    session.state = 'closing';
    this.send(session, { t: 'BYE', reason });
    try {
      session.conn.close(1000, reason);
    } catch {
    }
    this.cleanupSession(session);
  }

  private cleanupSession(session: Session): void {
    if (session.fingerprint !== null) {
      this.registry.unregister(session.fingerprint, session.id);
    }
    if (session.authTimer !== null) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }
    if (session.counted) {
      session.counted = false;
      const remaining = (this.originConnections.get(session.originKey) ?? 1) - 1;
      if (remaining <= 0) this.originConnections.delete(session.originKey);
      else this.originConnections.set(session.originKey, remaining);
    }
    session.challenge.fill(0);
    this.sessions.delete(session);
  }

  private sweepHeartbeats(): void {
    const now = Date.now();
    const timeoutMs = this.config.heartbeatTimeoutSec * 1000;
    for (const session of [...this.sessions]) {
      if (now - session.lastSeenMs > timeoutMs) {
        this.closeSession(session, 'IDLE_TIMEOUT');
      }
    }
  }
}

export function connOf(ws: WebSocket): Conn {
  return {
    get open(): boolean {
 return ws.readyState === 1;
    },
    send(data: string): void {
      ws.send(data);
    },
    close(code: number, reason: string): void {
      try {
        ws.close(code, reason);
      } catch {
        try {
          ws.close();
        } catch {
        }
      }
    },
  };
}

export function isWebSocketUpgrade(request: Request): boolean {
  return (request.headers.get('Upgrade') ?? '').toLowerCase() === 'websocket';
}

export function upgradeRequired(): Response {
  return new Response('Upgrade Required\n', {
    status: 426,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
