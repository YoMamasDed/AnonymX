/**
 * Configurazione del signaling server su Cloudflare Workers.
 *
 * Stesse variabili `ANONYMX_*` del server Node (vedi ../signaling-server/src/config.ts),
 * lette da `env` (wrangler.toml [vars] oppure secret). Le regole di produzione restano:
 * l'audience è OBBLIGATORIA e deve usare wss://; una configurazione incoerente solleva
 * un errore invece di degradare in silenzio.
 */

import { normalizeAudience } from '../../signaling-server/src/protocol.js';

export interface WorkerConfig {
  /** Tetto rigido di dimensione per un singolo frame WebSocket (byte). */
  readonly maxFrameBytes: number;
  /** Tetto rigido per il campo `payload` di un RELAY, dopo decodifica base64. */
  readonly maxPayloadBytes: number;

  /** Secondi entro cui una connessione deve autenticarsi, poi viene chiusa. */
  readonly challengeTtlSec: number;
  /** Secondi senza traffico dopo i quali la sessione viene chiusa. */
  readonly heartbeatTimeoutSec: number;
  /** Intervallo di controllo dell'inattività. */
  readonly heartbeatIntervalSec: number;

  /** Token bucket: capacità e ricarica per sessione autenticata. */
  readonly relayBurst: number;
  readonly relayRefillPerSec: number;
  /** Token bucket: tentativi di AUTH per origine, prima dell'autenticazione. */
  readonly authBurst: number;
  readonly authRefillPerSec: number;
  /** Connessioni simultanee consentite per origine di rete (per gli IPv6: per prefisso /64). */
  readonly maxConnectionsPerOrigin: number;
  /** Tetto GLOBALE di connessioni simultanee (autenticate o no). */
  readonly maxConnections: number;
  /** Token bucket GLOBALE sulle verifiche di AUTH (ciascuna costa una verifica Ed25519). */
  readonly authGlobalBurst: number;
  readonly authGlobalRefillPerSec: number;
  /** Frame ammessi da una connessione PRIMA di autenticarsi: oltre, viene chiusa. */
  readonly maxPreAuthFrames: number;

  /** Segreto condiviso con coturn (TURN REST API). Se assente, il server non emette credenziali TURN. */
  readonly turnSecret: string | null;
  readonly turnUris: readonly string[];
  readonly turnTtlSec: number;

  /** Audience attesa nell'AUTH, es. "wss://anonymx-signaling.<sottodominio>.workers.dev". Obbligatoria. */
  readonly audience: string;
  /** Se non vuoto, l'header Origin dell'upgrade WebSocket deve essere in elenco. */
  readonly allowedOrigins: readonly string[];
}

/** Binding e variabili disponibili nel Worker (vedi wrangler.toml). */
export interface Env {
  SIGNALING: DurableObjectNamespace;
  ANONYMX_AUDIENCE?: string;
  ANONYMX_ALLOWED_ORIGINS?: string;
  ANONYMX_TURN_SECRET?: string;
  ANONYMX_TURN_URIS?: string;
  ANONYMX_TURN_TTL_SEC?: string;
  [key: string]: unknown;
}

function intFromEnv(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${key} deve essere un intero non negativo, ricevuto: ${String(raw)}`);
  }
  return parsed;
}

function listFromEnv(env: Env, key: string): string[] {
  return String(env[key] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function stringFromEnv(env: Env, key: string): string | null {
  const raw = env[key];
  if (raw === undefined || raw === null || raw === '') return null;
  return String(raw);
}

export function loadWorkerConfig(env: Env): WorkerConfig {
  const rawAudience = stringFromEnv(env, 'ANONYMX_AUDIENCE');
  if (rawAudience === null) {
    throw new Error(
      'ANONYMX_AUDIENCE è obbligatoria: senza, una firma di autenticazione catturata presso un altro server sarebbe valida qui.',
    );
  }
  const audience = normalizeAudience(rawAudience);
  if (audience === null) {
    throw new Error(`ANONYMX_AUDIENCE non è un URL ws/wss valido: ${rawAudience}`);
  }
  if (audience !== rawAudience.replace(/\/+$/, '')) {
    throw new Error(
      `ANONYMX_AUDIENCE deve essere già normalizzata (schema://host[:porta], senza percorso): usa ${audience}`,
    );
  }
  if (!audience.startsWith('wss://')) {
    throw new Error('ANONYMX_AUDIENCE deve usare wss://: il Worker è raggiungibile solo in TLS.');
  }

  const turnSecret = stringFromEnv(env, 'ANONYMX_TURN_SECRET');
  const turnUris = listFromEnv(env, 'ANONYMX_TURN_URIS');
  if (turnSecret !== null && turnSecret.length < 32) {
    throw new Error('ANONYMX_TURN_SECRET deve essere lungo almeno 32 caratteri');
  }
  if (turnSecret !== null && turnUris.length === 0) {
    throw new Error('ANONYMX_TURN_SECRET impostato ma ANONYMX_TURN_URIS è vuoto');
  }

  const config: WorkerConfig = {
    maxFrameBytes: intFromEnv(env, 'ANONYMX_MAX_FRAME_BYTES', 96 * 1024),
    maxPayloadBytes: intFromEnv(env, 'ANONYMX_MAX_PAYLOAD_BYTES', 64 * 1024),

    challengeTtlSec: intFromEnv(env, 'ANONYMX_CHALLENGE_TTL_SEC', 30),
    heartbeatTimeoutSec: intFromEnv(env, 'ANONYMX_HEARTBEAT_TIMEOUT_SEC', 90),
    heartbeatIntervalSec: intFromEnv(env, 'ANONYMX_HEARTBEAT_INTERVAL_SEC', 30),

    relayBurst: intFromEnv(env, 'ANONYMX_RELAY_BURST', 40),
    relayRefillPerSec: intFromEnv(env, 'ANONYMX_RELAY_REFILL_PER_SEC', 10),
    authBurst: intFromEnv(env, 'ANONYMX_AUTH_BURST', 10),
    authRefillPerSec: intFromEnv(env, 'ANONYMX_AUTH_REFILL_PER_SEC', 1),
    maxConnectionsPerOrigin: intFromEnv(env, 'ANONYMX_MAX_CONN_PER_ORIGIN', 16),
    maxConnections: intFromEnv(env, 'ANONYMX_MAX_CONNECTIONS', 20_000),
    authGlobalBurst: intFromEnv(env, 'ANONYMX_AUTH_GLOBAL_BURST', 200),
    authGlobalRefillPerSec: intFromEnv(env, 'ANONYMX_AUTH_GLOBAL_REFILL_PER_SEC', 100),
    maxPreAuthFrames: intFromEnv(env, 'ANONYMX_MAX_PREAUTH_FRAMES', 4),

    turnSecret,
    turnUris,
    turnTtlSec: intFromEnv(env, 'ANONYMX_TURN_TTL_SEC', 3600),

    audience,
    allowedOrigins: listFromEnv(env, 'ANONYMX_ALLOWED_ORIGINS'),
  };

  if (config.maxPayloadBytes >= config.maxFrameBytes) {
    throw new Error('ANONYMX_MAX_PAYLOAD_BYTES deve essere minore di ANONYMX_MAX_FRAME_BYTES');
  }
  if (config.maxConnectionsPerOrigin < 1) {
    throw new Error('ANONYMX_MAX_CONN_PER_ORIGIN deve essere almeno 1');
  }
  if (config.maxConnections < 1) {
    throw new Error('ANONYMX_MAX_CONNECTIONS deve essere almeno 1');
  }
  if (config.authGlobalBurst < 1 || config.authGlobalRefillPerSec < 1) {
    throw new Error('ANONYMX_AUTH_GLOBAL_BURST e ANONYMX_AUTH_GLOBAL_REFILL_PER_SEC devono essere almeno 1');
  }
  if (config.maxPreAuthFrames < 1) {
    throw new Error('ANONYMX_MAX_PREAUTH_FRAMES deve essere almeno 1');
  }

  return config;
}
