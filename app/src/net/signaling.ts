/**
 * Client del server di signaling (protocollo v2).
 *
 * Responsabilità: aprire il WebSocket, autenticarsi firmando la sfida (con
 * audience), tenere viva la connessione, riconnettersi con backoff e consegnare
 * al resto dell'app le buste in arrivo. Non sa nulla di cosa contengano.
 *
 * Il server non conferma gli invii riusciti: segnala solo i fallimenti
 * (`RELAY_ERR`, con il `cid` dell'invio). La consegna si verifica con un ack
 * applicativo cifrato.
 */

import { b64, b64u, concat, fromB64, fromB64u, u16be, utf8, type Bytes } from '../core/bytes.js';
import { signMessage, type Identity } from '../core/identity.js';
import { normalizeAudience } from './audience.js';

export const PROTOCOL_VERSION = 2;
const AUTH_DOMAIN = utf8('ANONYMX-AUTH-v2');

export type AccountKind = 'standard' | 'guest';

export type ConnectionState =
  | 'idle' // non avviato o fermato
  | 'connecting'
  | 'authenticating'
  | 'online'
  | 'offline' // caduto, riprova tra poco
  | 'replaced' // la stessa identità si è collegata altrove
  | 'rejected'; // il server rifiuta l'autenticazione: errore di configurazione, non si riprova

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
  /** Letta a ogni connessione: la policy "accetta ospiti" viaggia nell'AUTH. */
  acceptsGuests: () => boolean;
  WebSocketImpl?: typeof WebSocket;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  random?: () => number;
  /** Orologio (solo per scadenza delle credenziali TURN); di norma `Date.now`. */
  now?: () => number;
}

/** Blob firmato in AUTH. DEVE restare identico a signaling-server/src/crypto.ts. */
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

  /** Millisecondi di validità rimasti alle credenziali TURN (0 se non ce ne sono o sono scadute). */
  turnExpiresInMs(): number {
    if (!this.turnCredentials) return 0;
    return Math.max(0, this.turnIssuedAt + this.turnCredentials.ttl * 1000 - this.nowMs());
  }

  /**
   * Chiede al server credenziali TURN nuove senza ricollegarsi. Ritorna quelle attuali se il
   * server non risponde in tempo (meglio vecchie che niente: potrebbero valere ancora).
   */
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
        // Un ascoltatore difettoso non deve far cadere la connessione.
      }
    }
  }

  private setState(state: ConnectionState, detail?: string): void {
    if (this.currentState === state && detail === undefined) return;
    this.currentState = state;
    this.emit('state', state, detail);
  }

  // ───────────── ciclo di vita ─────────────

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
        // già chiuso
      }
    }
    this.setState('idle');
  }

  /** Riparte subito (rete tornata, schermata riaccesa) invece di attendere il backoff. */
  reconnectNow(): void {
    if (!this.wanted || this.currentState === 'online' || this.currentState === 'replaced' || this.currentState === 'rejected') return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) this.dropSocket();
    this.open();
  }

  /** Cambia la policy anti-guest: la policy sta nell'AUTH, quindi si riautentica con una nuova connessione. */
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
        // già chiuso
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
      // L'evento `close` segue sempre: la gestione sta lì.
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
    // Jitter pieno: evita che tutti i client si riconnettano nello stesso istante dopo un riavvio del server.
    const delay = Math.round(base / 2 + (rnd() * base) / 2);
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.wanted) this.open();
    }, delay);
  }

  // ───────────── protocollo ─────────────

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
            // base64 non valido: scartato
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

  /** Legge le credenziali TURN di un frame AUTH_OK / TURN_OK (nulle se assenti o malformate). */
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
      // Il server chiude: si riprova col backoff normale.
      return;
    }
    // Firma, audience, versione: riprovare uguale darebbe lo stesso errore.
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
        // Nessuna risposta: la connessione è morta senza che nessuno se ne sia accorto.
        if (this.ws === ws) {
          this.dropSocket();
          this.scheduleReconnect();
        }
      }, timeout);
    }, interval);
  }

  // ───────────── invio ─────────────

  /** `false` se non si è online: il chiamante tiene il messaggio in coda. */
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
