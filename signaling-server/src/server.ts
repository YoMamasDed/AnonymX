import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';

import type { Config } from './config.js';
import {
  buildAuthBlob,
  fingerprintOf,
  fromB64url,
  generateChallenge,
  generateSessionId,
  makeTurnCredentials,
  verifyEd25519,
} from './crypto.js';
import type { Logger } from './logger.js';
import {
  encodeFrame,
  parseClientFrame,
  PROTOCOL_VERSION,
  type AccountKind,
  type AuthErrorCode,
  type ByeReason,
  type RelayErrorCode,
  type ServerFrame,
  type TurnCredentials,
} from './protocol.js';
import { networkOrigin } from './origin.js';
import { KeyedLimiter, SessionLimiter } from './ratelimit.js';
import { SessionRegistry, type SessionHandle } from './registry.js';

type SessionState = 'awaiting-auth' | 'authenticated' | 'closing';

interface Session {
  readonly id: string;
  readonly socket: WebSocket;
  readonly challenge: Buffer;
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
  authTimer: NodeJS.Timeout | null;
  counted: boolean;
}

export interface SignalingServerOptions {
  config: Config;
  logger: Logger;
}

export class SignalingServer {
  private readonly config: Config;
  private readonly log: Logger;
  private readonly registry = new SessionRegistry();
  private readonly authLimiter: KeyedLimiter;
  private readonly globalAuthLimiter: SessionLimiter;
  private readonly sessions = new Set<Session>();
  private readonly originConnections = new Map<string, number>();

  private readonly originSalt = randomBytes(32);

  private httpServer: HttpServer | null = null;
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(options: SignalingServerOptions) {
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

  async start(): Promise<number> {
    this.httpServer = createServer((_req, res) => {
      res.writeHead(426, { 'content-type': 'text/plain' });
      res.end('Upgrade Required\n');
    });

    const allowedOrigins = this.config.allowedOrigins;
    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: this.config.maxFrameBytes,
      perMessageDeflate: false,
      verifyClient:
        allowedOrigins.length === 0
          ? undefined
          : (info, done) => {
              if (allowedOrigins.includes(info.origin)) done(true);
              else done(false, 403, 'Forbidden');
            },
    });

    this.wss.on('connection', (socket, req) => this.onConnection(socket, req));

    await new Promise<void>((resolve, reject) => {
      const server = this.httpServer!;
      server.once('error', reject);
      server.listen(this.config.port, this.config.host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    this.heartbeatTimer = setInterval(
      () => this.sweepHeartbeats(),
      this.config.heartbeatIntervalSec * 1000,
    );
    this.heartbeatTimer.unref();

    this.sweepTimer = setInterval(() => this.authLimiter.sweep(), 60_000);
    this.sweepTimer.unref();

    const address = this.httpServer.address();
    const port = typeof address === 'object' && address !== null ? address.port : this.config.port;

    this.log.info('signaling server in ascolto', {
      port,
      audience: this.config.audience ?? 'qualsiasi (solo sviluppo)',
      turn: this.config.turnSecret !== null,
      trustProxy: this.config.trustProxy,
    });

    return port;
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

    await new Promise<void>((resolve) => {
      if (this.wss === null) return resolve();
      for (const client of this.wss.clients) client.terminate();
      this.wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      if (this.httpServer === null) return resolve();
      this.httpServer.close(() => resolve());
      this.httpServer.closeAllConnections();
    });

    this.wss = null;
    this.httpServer = null;
  }

  get activeSessions(): number {
    return this.registry.activeSessions;
  }

  private onConnection(socket: WebSocket, req: IncomingMessage): void {
    const now = Date.now();
    const originKey = this.hashOrigin(networkOrigin(this.resolveRemote(req)));

    if (this.sessions.size >= this.config.maxConnections) {
      this.log.debug('connessione oltre il tetto globale');
      socket.close(1013, 'try again later');
      return;
    }

    const open = this.originConnections.get(originKey) ?? 0;
    if (open >= this.config.maxConnectionsPerOrigin) {
      this.log.debug('connessione oltre il tetto per origine');
      socket.close(1013, 'try again later');
      return;
    }
    this.originConnections.set(originKey, open + 1);

    const session: Session = {
      id: generateSessionId(),
      socket,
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
    session.authTimer.unref();

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        this.protocolViolation(session, 'frame binario');
        return;
      }
      void this.onMessage(session, data.toString('utf8'));
    });

    socket.on('close', () => this.cleanupSession(session));
    socket.on('error', () => this.cleanupSession(session));

    this.send(session, {
      t: 'HELLO',
      ver: PROTOCOL_VERSION,
      challenge: session.challenge.toString('base64url'),
      serverTime: now,
      minVer: PROTOCOL_VERSION,
    });
  }

  private resolveRemote(req: IncomingMessage): string {
    if (this.config.trustProxy) {
      const header = req.headers['x-forwarded-for'];
      const raw = Array.isArray(header) ? header.join(',') : header;
      if (raw !== undefined && raw.length > 0) {
        const last = raw.split(',').pop()?.trim();
        if (last !== undefined && last.length > 0) return last;
      }
    }
    return req.socket.remoteAddress ?? '';
  }

  private hashOrigin(remoteAddress: string): string {
    return createHmac('sha256', this.originSalt).update(remoteAddress).digest('base64url');
  }

  private async onMessage(session: Session, raw: string): Promise<void> {
    if (session.state === 'closing') return;
    session.lastSeenMs = Date.now();

    if (session.state === 'awaiting-auth' && ++session.preAuthFrames > this.config.maxPreAuthFrames) {
      this.protocolViolation(session, 'troppi frame prima dell\'autenticazione');
      return;
    }

    const parsed = parseClientFrame(raw, this.config.maxPayloadBytes);
    if (!parsed.ok) {
      this.protocolViolation(session, parsed.reason);
      return;
    }

    switch (parsed.frame.t) {
      case 'AUTH':
        this.handleAuth(session, parsed.frame);
        return;
      case 'RELAY':
        await this.handleRelay(session, parsed.frame);
        return;
      case 'PING':
        if (!session.pingLimiter.allow()) {
          this.protocolViolation(session, 'PING troppo frequenti');
          return;
        }
        this.send(session, { t: 'PONG' });
        return;
      case 'TURN':
        this.handleTurnRequest(session);
        return;
    }
  }

  private handleAuth(
    session: Session,
    frame: {
      fp: string;
      pub: string;
      sig: string;
      kind: AccountKind;
      acceptsGuests: boolean;
      aud: string;
    },
  ): void {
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

    if (this.config.audience !== null && frame.aud !== this.config.audience) {
      this.sendAuthError(session, 'BAD_AUDIENCE');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    const publicKeyRaw = fromB64url(frame.pub);
    const signature = fromB64url(frame.sig);

    if (publicKeyRaw.length !== 32 || signature.length !== 64) {
      this.sendAuthError(session, 'BAD_FRAME');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    const expectedFingerprint = fingerprintOf(publicKeyRaw);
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

    if (!verifyEd25519(publicKeyRaw, blob, signature)) {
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
      turn: this.issueTurn(),
    });
  }

  private handleTurnRequest(session: Session): void {
    if (session.state !== 'authenticated') {
      this.protocolViolation(session, 'TURN prima dell\'autenticazione');
      return;
    }
    if (session.limiter !== null && !session.limiter.allow()) return;
    this.send(session, { t: 'TURN_OK', turn: this.issueTurn() });
  }

  private async handleRelay(session: Session, frame: { to: string; payload: string; cid?: string }): Promise<void> {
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

  private issueTurn(): TurnCredentials | null {
    if (this.config.turnSecret === null) return null;
    const { username, credential, ttl } = makeTurnCredentials({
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
        if (session.socket.readyState !== 1 || session.state === 'closing') return false;
        if (this.isOverBuffered(session)) {
          this.dropSlowReader(session);
          return false;
        }
        this.send(session, { t: 'DELIVER', payload });
        return true;
      },
      close: (reason) => this.closeSession(session, reason),
    };
  }

  private send(session: Session, frame: ServerFrame): void {
    if (session.socket.readyState !== 1) return;
    if (this.isOverBuffered(session)) {
      this.dropSlowReader(session);
      return;
    }
    session.socket.send(encodeFrame(frame));
  }

  private isOverBuffered(session: Session): boolean {
    return session.socket.bufferedAmount > this.config.maxBufferedBytes;
  }

  private dropSlowReader(session: Session): void {
    if (session.state === 'closing') return;
    session.state = 'closing';
    this.log.debug('connessione troncata: il client non legge');
    session.socket.terminate();
    this.cleanupSession(session);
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
    session.socket.close(1000, reason);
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
