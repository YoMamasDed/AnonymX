/**
 * Ciclo di vita del signaling server.
 *
 * Il file è volutamente lungo e senza astrazioni intermedie: è il punto in cui
 * si concentra tutta la logica di sicurezza, e va potuto leggere dall'inizio
 * alla fine senza saltare tra file.
 *
 * TLS: il processo parla WebSocket in chiaro e sta DIETRO un reverse proxy che
 * termina il TLS (Caddy, nginx). Il proxy fa parte della base di fiducia per la
 * riservatezza dei metadati di trasporto, non per il contenuto (E2EE).
 */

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
  authTimer: NodeJS.Timeout | null;
  /** True finché questa sessione è conteggiata in `originConnections`. */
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
  /** Verifiche di AUTH totali, per tutte le origini insieme (le origini singole si aggirano con molti indirizzi). */
  private readonly globalAuthLimiter: SessionLimiter;
  private readonly sessions = new Set<Session>();
  private readonly originConnections = new Map<string, number>();

  /**
   * Sale casuale per pseudonimizzare l'origine di rete.
   * Rigenerata a ogni avvio: due esecuzioni del processo non producono la
   * stessa chiave per lo stesso indirizzo, quindi nemmeno un dump di memoria
   * permette la correlazione storica.
   */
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

  // ───────────────────────────────── Avvio e arresto ────────────────────────────

  async start(): Promise<number> {
    // Nessun handler di richieste HTTP: il server risponde 426 a tutto ciò che
    // non è un upgrade WebSocket. Non espone health check, metriche o pagine:
    // ogni endpoint in più è superficie d'attacco e potenziale fuga di metadati.
    this.httpServer = createServer((_req, res) => {
      res.writeHead(426, { 'content-type': 'text/plain' });
      res.end('Upgrade Required\n');
    });

    const allowedOrigins = this.config.allowedOrigins;
    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: this.config.maxFrameBytes,
      // La compressione per-message è disattivata di proposito: comprimere
      // dati cifrati non serve a nulla e apre la porta ad attacchi di tipo
      // CRIME/BREACH sulla lunghezza dei frame.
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
      // Chi sta ancora completando l'handshake non è una sessione: lo chiudiamo a forza.
      for (const client of this.wss.clients) client.terminate();
      this.wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      if (this.httpServer === null) return resolve();
      this.httpServer.close(() => resolve());
      // Connessioni rimaste a metà (upgrade non concluso, keep-alive): niente attese di timeout.
      this.httpServer.closeAllConnections();
    });

    this.wss = null;
    this.httpServer = null;
  }

  /** Solo per metriche aggregate e per i test. Non espone alcun identificativo. */
  get activeSessions(): number {
    return this.registry.activeSessions;
  }

  // ──────────────────────────────── Connessioni ────────────────────────────────

  private onConnection(socket: WebSocket, req: IncomingMessage): void {
    const now = Date.now();
    const originKey = this.hashOrigin(networkOrigin(this.resolveRemote(req)));

    // Tetto GLOBALE: nessuna origine, per quanti indirizzi possa ruotare, porta il processo oltre questo limite.
    if (this.sessions.size >= this.config.maxConnections) {
      this.log.debug('connessione oltre il tetto globale');
      socket.close(1013, 'try again later');
      return;
    }

    // Tetto di connessioni simultanee per origine: senza, un singolo host può
    // aprire migliaia di socket non autenticati ed esaurire memoria e descrittori.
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

    // Chi non si autentica entro la finestra del challenge viene chiuso: un
    // socket non autenticato non deve poter occupare risorse a tempo indefinito.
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

  /**
   * Origine di rete da usare per i limiti.
   *
   * Dietro un reverse proxy fidato tutte le connessioni arrivano dal proxy:
   * l'indirizzo reale sta nell'ultimo valore di X-Forwarded-For, quello
   * aggiunto dal proxy stesso (i valori precedenti li ha scritti il client e
   * non valgono nulla). Senza `trustProxy` l'header viene ignorato: chiunque
   * potrebbe falsificarlo per aggirare i limiti.
   */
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

  /**
   * Pseudonimizza l'origine di rete.
   *
   * L'indirizzo IP è necessario per limitare i tentativi e le connessioni, ma
   * non deve mai essere conservato in chiaro né poter essere ricostruito. La
   * sale è casuale per esecuzione, quindi l'output non è correlabile nel tempo.
   */
  private hashOrigin(remoteAddress: string): string {
    return createHmac('sha256', this.originSalt).update(remoteAddress).digest('base64url');
  }

  // ────────────────────────────── Gestione messaggi ─────────────────────────────

  private async onMessage(session: Session, raw: string): Promise<void> {
    if (session.state === 'closing') return;
    session.lastSeenMs = Date.now();

    // Prima dell'autenticazione si ammettono pochissimi frame (AUTH, al più qualche PING): il resto è rumore.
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
        // Anche il PING è misurato: senza, basterebbe lui a tenere in vita (e a far lavorare) una connessione per sempre.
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

    // Limite globale prima di qualunque lavoro crittografico: la verifica Ed25519 è la parte costosa.
    if (!this.globalAuthLimiter.allow(now)) {
      this.sendAuthError(session, 'RATE_LIMITED');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    if (now > session.challengeExpiresAt) {
      // Il challenge è scaduto: non ha senso verificare la firma.
      this.sendAuthError(session, 'BAD_SIGNATURE');
      this.closeSession(session, 'PROTOCOL_ERROR');
      return;
    }

    // Controllo dell'audience PRIMA della verifica della firma: è economico e
    // dà all'operatore un errore diagnosticabile quando l'URL pubblico è sbagliato.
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

    // Il fingerprint dichiarato deve derivare dalla chiave dichiarata.
    // Senza questo controllo un client potrebbe registrarsi sul fingerprint
    // di qualcun altro pur firmando con la propria chiave.
    //
    // Il confronto NON è a tempo costante, ed è corretto così: entrambi i
    // valori sono pubblici e già noti al client (uno è l'hash della chiave che
    // ha appena inviato). Non c'è alcun segreto che possa trapelare dal tempo.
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

    // Log volutamente privo di identificatori: sapere QUANTE sessioni ci sono
    // è utile a chi gestisce il servizio, sapere CHI sono non lo è.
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
    // Stesso tetto dei RELAY: una richiesta TURN costa un gettone, così non diventa un modo di inondare il server.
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

    // Un client che instrada verso sé stesso sta sondando o sbagliando: la busta
    // si scarta senza risposta, come qualunque altra non consegnabile.
    if (frame.to === session.fingerprint) return;

    // L'esito della consegna NON viene comunicato: si consegna se possibile,
    // altrimenti si scarta in silenzio. Destinatario offline, destinatario che
    // rifiuta i guest, fingerprint mai esistito e auto-instradamento producono
    // tutti la stessa cosa — nessun frame — quindi il server non è un oracolo
    // di presenza. Il mittente onesto non ne ha bisogno: ritrasmette finché
    // non riceve l'ack applicativo cifrato dal destinatario (§10.3).
    this.registry.route(frame.to, session.kind, frame.payload);
  }

  /**
   * Credenziali TURN per questa sessione. Le ricevono anche i guest: la politica
   * ICE relay-only per i livelli bassi (ARCHITETTURA.md §3.2) rende il relay
   * indispensabile proprio per loro; negarlo li spingerebbe verso il P2P
   * diretto, cioè verso l'esposizione dell'IP.
   */
  private issueTurn(): TurnCredentials | null {
    if (this.config.turnSecret === null) return null;
    const { username, credential, ttl } = makeTurnCredentials({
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
        if (session.socket.readyState !== 1 || session.state === 'closing') return false;
        // Un destinatario che non legge non deve far crescere la memoria: lo si tronca e il mittente riceve il solito
        // esito uniforme «irraggiungibile». Il controllo viene PRIMA dell'invio: il frame non entra nemmeno in coda.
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

  /**
   * Un client che non legge (o legge troppo piano): taglio netto. `terminate()` distrugge il socket e libera subito
   * le code di `ws`; un `close()` educato aspetterebbe fino a 30 s la risposta di chi, per ipotesi, non ascolta.
   */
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
    // Azzeramento esplicito del challenge: non elimina ogni copia in memoria
    // (il GC di V8 non dà garanzie), ma riduce la finestra in cui un dump di
    // memoria lo troverebbe intatto.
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
