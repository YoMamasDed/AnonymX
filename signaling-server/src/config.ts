import { normalizeAudience } from './protocol.js';

export interface Config {
  readonly port: number;
  readonly host: string;

  readonly maxFrameBytes: number;
  readonly maxPayloadBytes: number;

  readonly challengeTtlSec: number;
  readonly heartbeatTimeoutSec: number;
  readonly heartbeatIntervalSec: number;

  readonly relayBurst: number;
  readonly relayRefillPerSec: number;
  readonly authBurst: number;
  readonly authRefillPerSec: number;
  readonly maxConnectionsPerOrigin: number;
  readonly maxConnections: number;
  readonly authGlobalBurst: number;
  readonly authGlobalRefillPerSec: number;
  readonly maxPreAuthFrames: number;
  readonly maxBufferedBytes: number;

  readonly turnSecret: string | null;
  readonly turnUris: readonly string[];
  readonly turnTtlSec: number;

  readonly audience: string | null;

  readonly trustProxy: boolean;

  readonly allowedOrigins: readonly string[];
}

class ConfigError extends Error {}

function intFromEnv(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ConfigError(`${key} deve essere un intero non negativo, ricevuto: ${raw}`);
  }
  return parsed;
}

function boolFromEnv(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new ConfigError(`${key} deve essere true/false, ricevuto: ${raw}`);
}

function listFromEnv(env: NodeJS.ProcessEnv, key: string): string[] {
  return (env[key] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const isProduction = env.NODE_ENV === 'production';

  const turnSecret = env.ANONYMX_TURN_SECRET ?? null;
  const turnUris = listFromEnv(env, 'ANONYMX_TURN_URIS');
  if (turnSecret !== null && turnSecret.length < 32) {
    throw new ConfigError('ANONYMX_TURN_SECRET deve essere lungo almeno 32 caratteri');
  }
  if (turnSecret !== null && turnUris.length === 0) {
    throw new ConfigError('ANONYMX_TURN_SECRET impostato ma ANONYMX_TURN_URIS è vuoto');
  }

  let audience: string | null = null;
  const rawAudience = env.ANONYMX_AUDIENCE;
  if (rawAudience !== undefined && rawAudience !== '') {
    audience = normalizeAudience(rawAudience);
    if (audience === null) {
      throw new ConfigError(`ANONYMX_AUDIENCE non è un URL ws/wss valido: ${rawAudience}`);
    }
    if (audience !== rawAudience.replace(/\/+$/, '')) {
      throw new ConfigError(
        `ANONYMX_AUDIENCE deve essere già normalizzata (schema://host[:porta], senza percorso): ` +
          `usa ${audience}`,
      );
    }
  }
  if (isProduction) {
    if (audience === null) {
      throw new ConfigError(
        'ANONYMX_AUDIENCE è obbligatoria con NODE_ENV=production: senza, una firma di ' +
          'autenticazione catturata presso un altro server sarebbe valida qui.',
      );
    }
    if (!audience.startsWith('wss://')) {
      throw new ConfigError('Con NODE_ENV=production ANONYMX_AUDIENCE deve usare wss://');
    }
  }

  const config: Config = {
    port: intFromEnv(env, 'ANONYMX_PORT', 8443),
    host: env.ANONYMX_HOST ?? '127.0.0.1',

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
    maxBufferedBytes: intFromEnv(env, 'ANONYMX_MAX_BUFFERED_BYTES', 1024 * 1024),

    turnSecret,
    turnUris,
    turnTtlSec: intFromEnv(env, 'ANONYMX_TURN_TTL_SEC', 3600),

    audience,
    trustProxy: boolFromEnv(env, 'ANONYMX_TRUST_PROXY', false),
    allowedOrigins: listFromEnv(env, 'ANONYMX_ALLOWED_ORIGINS'),
  };

  if (config.maxPayloadBytes >= config.maxFrameBytes) {
    throw new ConfigError('ANONYMX_MAX_PAYLOAD_BYTES deve essere minore di ANONYMX_MAX_FRAME_BYTES');
  }
  if (config.maxConnectionsPerOrigin < 1) {
    throw new ConfigError('ANONYMX_MAX_CONN_PER_ORIGIN deve essere almeno 1');
  }
  if (config.maxConnections < 1) {
    throw new ConfigError('ANONYMX_MAX_CONNECTIONS deve essere almeno 1');
  }
  if (config.authGlobalBurst < 1 || config.authGlobalRefillPerSec < 1) {
    throw new ConfigError('ANONYMX_AUTH_GLOBAL_BURST e ANONYMX_AUTH_GLOBAL_REFILL_PER_SEC devono essere almeno 1');
  }
  if (config.maxPreAuthFrames < 1) {
    throw new ConfigError('ANONYMX_MAX_PREAUTH_FRAMES deve essere almeno 1');
  }
  if (config.maxBufferedBytes < 2 * config.maxFrameBytes) {
    throw new ConfigError('ANONYMX_MAX_BUFFERED_BYTES deve essere almeno il doppio di ANONYMX_MAX_FRAME_BYTES');
  }

  return config;
}

export { ConfigError };
