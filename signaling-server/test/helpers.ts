/**
 * Utilità di test: un client AnonymX minimo, sufficiente a esercitare
 * l'intero protocollo di signaling.
 */

import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import { WebSocket } from 'ws';

import { loadConfig, type Config } from '../src/config.js';
import { buildAuthBlob, fingerprintOf } from '../src/crypto.js';
import { createLogger, type Logger } from '../src/logger.js';
import { normalizeAudience, type AccountKind, type AuthFrame, type ServerFrame } from '../src/protocol.js';
import { SignalingServer } from '../src/server.js';

/**
 * Config di test: porta effimera, ritardi ridotti.
 *
 * Il rate limit sull'autenticazione e il tetto di connessioni sono alzati di
 * proposito: tutti i client di test provengono da 127.0.0.1 e condividono lo
 * stesso bucket per origine. Con i valori di produzione una suite un po' densa
 * lo esaurirebbe e i test fallirebbero per un motivo che non c'entra con ciò
 * che verificano. I test dedicati ai limiti li riabbassano.
 */
export function testConfig(overrides: Partial<Record<string, string>> = {}): Config {
  return loadConfig({
    ANONYMX_PORT: '0',
    ANONYMX_HOST: '127.0.0.1',
    ANONYMX_AUTH_BURST: '10000',
    ANONYMX_MAX_CONN_PER_ORIGIN: '1000',
    NODE_ENV: 'test',
    ...overrides,
  } as NodeJS.ProcessEnv);
}

/** Logger silenzioso che raccoglie le righe, per poterle ispezionare nei test. */
export function collectingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({
    level: 'debug',
    timestamps: false,
    sink: (line) => lines.push(line),
  });
  return { logger, lines };
}

export interface StartedServer {
  server: SignalingServer;
  port: number;
  lines: string[];
  stop(): Promise<void>;
}

export async function startServer(
  overrides: Partial<Record<string, string>> = {},
): Promise<StartedServer> {
  const { logger, lines } = collectingLogger();
  const server = new SignalingServer({ config: testConfig(overrides), logger });
  const port = await server.start();
  return { server, port, lines, stop: () => server.stop() };
}

/** Identità Ed25519 di test. */
export class TestIdentity {
  readonly publicKeyRaw: Buffer;
  readonly fingerprint: string;
  private readonly privateKey: KeyObject;

  constructor() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
    this.publicKeyRaw = spki.subarray(spki.length - 32);
    this.privateKey = privateKey;
    this.fingerprint = fingerprintOf(this.publicKeyRaw);
  }

  sign(message: Buffer): Buffer {
    return cryptoSign(null, message, this.privateKey);
  }
}

export interface ConnectOptions {
  headers?: Record<string, string>;
  origin?: string;
}

export interface AuthOptions {
  kind?: AccountKind;
  acceptsGuests?: boolean;
  /** Audience firmata e dichiarata. Default: quella del server a cui ci si è collegati. */
  aud?: string;
}

/**
 * Client di test.
 *
 * Accumula i frame ricevuti e permette di attenderne uno per tipo. Volutamente
 * semplice: se un test diventa difficile da scrivere con questo client, di
 * solito è il protocollo a essere troppo complicato.
 */
export class TestClient {
  readonly identity: TestIdentity;
  /** Audience che un client onesto ricaverebbe dall'URL a cui si è collegato. */
  audience = '';
  closeCode: number | null = null;
  private ws: WebSocket | null = null;
  private readonly received: ServerFrame[] = [];
  private readonly waiters: Array<{
    predicate: (f: ServerFrame) => boolean;
    resolve: (f: ServerFrame) => void;
    timer: NodeJS.Timeout;
  }> = [];
  private closeWaiters: Array<(code: number) => void> = [];

  constructor(identity: TestIdentity = new TestIdentity()) {
    this.identity = identity;
  }

  async connect(port: number, options: ConnectOptions = {}): Promise<void> {
    const url = `ws://127.0.0.1:${port}`;
    this.audience = normalizeAudience(url)!;
    const ws = new WebSocket(url, { headers: options.headers, origin: options.origin });
    this.ws = ws;

    ws.on('message', (data) => {
      const frame = JSON.parse(data.toString('utf8')) as ServerFrame;
      this.received.push(frame);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const waiter = this.waiters[i]!;
        if (waiter.predicate(frame)) {
          clearTimeout(waiter.timer);
          this.waiters.splice(i, 1);
          waiter.resolve(frame);
        }
      }
    });

    ws.on('close', (code: number) => {
      this.closeCode = code;
      for (const w of this.closeWaiters) w(code);
      this.closeWaiters = [];
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
      ws.once('close', () => reject(new Error('chiuso prima di aprirsi')));
    });
  }

  /** Attende il primo frame del tipo dato, o fallisce dopo `timeoutMs`. */
  waitFor<T extends ServerFrame['t']>(
    type: T,
    timeoutMs = 2000,
  ): Promise<Extract<ServerFrame, { t: T }>> {
    const existing = this.received.find((f) => f.t === type);
    if (existing !== undefined) {
      return Promise.resolve(existing as Extract<ServerFrame, { t: T }>);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(
          new Error(
            `timeout in attesa di ${type}; ricevuti: ${this.received.map((f) => f.t).join(',')}`,
          ),
        );
      }, timeoutMs);
      this.waiters.push({
        predicate: (f) => f.t === type,
        resolve: (f) => resolve(f as Extract<ServerFrame, { t: T }>),
        timer,
      });
    });
  }

  /** Dimentica i frame già ricevuti, così che un waitFor successivo attenda davvero. */
  clearReceived(): void {
    this.received.length = 0;
  }

  /** Risolve con il codice di chiusura WebSocket (subito, se il socket è già chiuso). */
  waitForClose(timeoutMs = 3000): Promise<number> {
    if (this.closeCode !== null) return Promise.resolve(this.closeCode);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout in attesa della chiusura')), timeoutMs);
      this.closeWaiters.push((code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }

  get frames(): readonly ServerFrame[] {
    return this.received;
  }

  /** Smette di leggere dal socket (come un client bloccato o malevolo): i dati si accumulano dall'altra parte. */
  pauseReading(): void {
    this.ws?.pause();
  }

  send(frame: unknown): void {
    this.ws?.send(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }

  /** Costruisce un frame AUTH firmato per il challenge dato. */
  makeAuthFrame(challengeB64: string, options: AuthOptions = {}): AuthFrame {
    const kind = options.kind ?? 'standard';
    const acceptsGuests = options.acceptsGuests ?? true;
    const aud = options.aud ?? this.audience;
    const blob = buildAuthBlob({
      publicKeyRaw: this.identity.publicKeyRaw,
      challenge: Buffer.from(challengeB64, 'base64url'),
      kind,
      acceptsGuests,
      audience: aud,
    });
    return {
      t: 'AUTH',
      fp: this.identity.fingerprint,
      pub: this.identity.publicKeyRaw.toString('base64url'),
      sig: this.identity.sign(blob).toString('base64url'),
      kind,
      acceptsGuests,
      aud,
    };
  }

  /** Esegue l'handshake completo: attende HELLO, firma il challenge, invia AUTH. */
  async authenticate(options: AuthOptions = {}): Promise<void> {
    const hello = await this.waitFor('HELLO');
    this.send(this.makeAuthFrame(hello.challenge, options));
  }

  async close(): Promise<void> {
    for (const waiter of this.waiters) clearTimeout(waiter.timer);
    this.waiters.length = 0;
    if (this.ws === null) return;
    const ws = this.ws;
    this.ws = null;
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
      setTimeout(resolve, 500).unref?.();
    });
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
