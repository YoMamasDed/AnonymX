/**
 * Ciclo di vita del signaling server su Cloudflare Workers: port di
 * ../signaling-server/src/server.ts.
 *
 * Differenze di trasporto (la logica di sicurezza è la stessa, riga per riga):
 *  - al posto di `ws` c'è la WebSocketPair dei Durable Objects (`Conn` astrae
 *    send/close, così il nucleo resta testabile senza runtime Workers);
 *  - `node:crypto` è sostituito dalla Web Crypto API (`crypto-web.ts`), quindi
 *    le operazioni crittografiche sono asincrone e i messaggi di una connessione
 *    vengono serializzati da una coda (`enqueue`) per avere lo stesso ordine
 *    di eventi del server Node;
 *  - l'indirizzo del client arriva dall'header `CF-Connecting-IP` (impostato da
 *    Cloudflare, non falsificabile dall'esterno), l'Origin è già stato filtrato
 *    dal Worker prima di inoltrare la richiesta al Durable Object;
 *  - `bufferedAmount` non esiste nella API WebSocket dei Worker: il taglio dei
 *    client che non leggono (`maxBufferedBytes`) non è replicabile qui.
 *
 * Tutto lo stato (sessioni, registro, rate limit) vive SOLO nella memoria del
 * Durable Object: nessuna scrittura su storage, nessun dump, nessun log di
 * identificatori (la redazione è quella di logger.ts).
 */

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

/** Astrazione minima su una WebSocket lato server (Workers oppure finto nei test). */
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
  /** HMAC dell'origine di rete. Usata solo per i limiti pre-auth e il tetto di connessioni. */
  readonly originKey: string;
  state: SessionState;
  fingerprint: string | null;
  kind: AccountKind | null;
  acceptsGuests: boolean;
  limiter: SessionLimiter | null;
  lastSeenMs: number;
  /** Frame ricevuti prima dell'autenticazione (tetto: `maxPreAuthFrames`). */
  preAuthFrames: number;
  /** Limite di PING: un client onesto ne manda uno ogni ~25 s. */
  pingLimiter: SessionLimiter;
  authTimer: ReturnType<typeof setTimeout> | null;
  /** True finché questa sessione è conteggiata in `originConnections`. */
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
  /** Verifiche di AUTH totali, per tutte le origini insieme. */
  private readonly globalAuthLimiter: SessionLimiter;
  private readonly sessions = new Set<Session>();
  private readonly originConnections = new Map<string, number>();

  /**
   * Sale casuale per pseudonimizzare l'origine di rete. Rigenerata a ogni
   * istanza del Durable Object (cioè a ogni riavvio): due esecuzioni non
   * producono la stessa chiave per lo stesso indirizzo.
   */
  private originSalt: Uint8Array<ArrayBuffer> | null = null;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** Coda unica: i messaggi vengono trattati uno alla volta, come nel server Node. */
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

  // ───────────────────────────────── Avvio e arresto ────────────────────────────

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

  /** Solo per metriche aggregate e per i test. Non espone alcun identificativo. */
  get activeSessions(): number {
    return this.registry.activeSessions;
  }

  /** Numero di connessioni aperte (autenticate o no). */
  get openConnections(): number {
    return this.sessions.size;
  }

  // ─────────────────────────────── Connessioni (Workers) ───────────────────────────────

  /**
   * Accetta un upgrade WebSocket (entry del Durable Object). Ritorna la risposta
   * 101 con il lato client; il lato server resta in carico alla stanza.
   */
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

    // I listener vanno agganciati SUBITO, prima dell'await che calcola l'hash
    // dell'origine: i frame che arrivano nel frattempo restano in `early`.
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

  /** Apre una sessione su una connessione già accettata. Null se oltre i tetti. */
  private async createSession(conn: Conn, remoteAddress: string, now: number): Promise<Session | null> {
    if (this.originSalt === null) this.originSalt = randomBytes(32);
    const originKey = await hmacSha256B64url(this.originSalt, utf8(networkOrigin(remoteAddress)));

    // Tetto GLOBALE: nessuna origine porta la stanza oltre questo limite.
    if (this.sessions.size >= this.config.maxConnections) {
      this.log.debug('connessione oltre il tetto globale');
      conn.close(1013, 'try again later');
      return null;
    }

    // Tetto di connessioni simultanee per origine.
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

    // Chi non si autentica entro la finestra del challenge viene chiuso.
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

  /** Un frame dal socket. I frame binari sono una violazione di protocollo. */
  private onSocketData(session: Session, data: string | ArrayBuffer): void {
    if (typeof data !== 'string') {
      this.protocolViolation(session, 'frame binario');
      return;
    }
    // Tetto sul frame in byte (il runtime dei Worker non ha `maxPayload` sull'upgrade).
    if (byteLength(data) > this.config.maxFrameBytes) {
      this.protocolViolation(session, 'frame oltre il limite');
      return;
    }
    this.onMessage(session, data);
  }

  // ────────────────────────────── Gestione messaggi ─────────────────────────────

  /** Serializza un compito sulla coda della stanza. */
  private enqueue(task: () => void | Promise<void>): void {
    this.chain = this.chain.then(task).catch((err: unknown) => {
      this.log.error('errore interno', { message: err instanceof Error ? err.message : String(err) });
    });
  }

  private async onMessage(session: Session, raw: string): Promise<void> {
    if (session.state === 'closing') return;
    session.lastSeenMs = Date.now();

    // Prima dell'autenticazione si ammettono pochissimi frame (AUTH, al più qualche PING).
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
        // Anche il PING è misurato: non deve poter tenere in vita una connessione per sempre.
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

    // Limite globale prima di qualunque lavoro crittografico.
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

    // Controllo dell'audience PRIMA della verifica della firma: è economico e
    // dà all'operatore un errore diagnosticabile quando l'URL pubblico è sbagliato.
    if (frame.aud !== this.config.audience) {
      this.sendAuthError(session, 'BAD_AUDIENCE');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    // I frame sono già stati validati da parseClientFrame (base64url, 43/86 caratteri).
    const publicKeyRaw = fromB64url(frame.pub);
    const signature = fromB64url(frame.sig);
    if (publicKeyRaw === null || signature === null || publicKeyRaw.length !== 32 || signature.length !== 64) {
      this.sendAuthError(session, 'BAD_FRAME');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    // Il fingerprint dichiarato deve derivare dalla chiave dichiarata.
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

    // Log volutamente privo di identificatori.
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
    // Stesso tetto dei RELAY: una richiesta TURN costa un gettone.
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

    // Instradamento verso sé stessi: la busta si scarta senza risposta.
    if (frame.to === session.fingerprint) return;

    // L'esito della consegna NON viene comunicato: si consegna se possibile,
    // altrimenti si scarta in silenzio (nessun oracolo di presenza).
    this.registry.route(frame.to, session.kind, frame.payload);
  }

  /** Credenziali TURN per questa sessione (anche per i guest: vedi server.ts). */
  private async issueTurn(): Promise<TurnCredentials | null> {
    if (this.config.turnSecret === null) return null;
    const { username, credential, ttl } = await makeTurnCredentials({
      sharedSecret: this.config.turnSecret,
      ttlSec: this.config.turnTtlSec,
    });
    return { uris: this.config.turnUris, username, credential, ttl };
  }

  // ────────────────────────────────── Utilità ──────────────────────────────────

  private toHandle(session: Session): SessionHandle {
    return {
      sessionId: session.id,
      fingerprint: session.fingerprint!,
      kind: session.kind!,
      acceptsGuests: session.acceptsGuests,
      deliver: (payload: string) => {
        if (!session.conn.open || session.state === 'closing') return false;
        // Nota: su Workers non esiste `bufferedAmount`; la protezione dai client
        // che non leggono resta affidata al runtime (vedi intestazione del file).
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
      // Socket chiuso nel frattempo: la pulizia arriva dall'evento di chiusura.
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
      // niente: il socket è già andato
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
    // Azzeramento esplicito del challenge (riduce la finestra di esposizione in memoria).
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

/** Adatta una WebSocket dei Workers all'interfaccia `Conn`. */
export function connOf(ws: WebSocket): Conn {
  return {
    get open(): boolean {
      return ws.readyState === 1; // WebSocket.OPEN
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
          // già chiusa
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
