/**
 * Entrypoint del Worker Cloudflare per il signaling server di AnonymX.
 *
 *  - Richieste HTTP senza upgrade WebSocket → 426 (nessun health check, nessuna
 *    pagina: ogni endpoint in più è superficie d'attacco e fuga di metadati).
 *  - Origin non in elenco → 403 (igiene: impedisce che pagine arbitrarie usino il
 *    server come relay gratuito; l'autenticazione resta crittografica).
 *  - Upgrade WebSocket → inoltrato all'UNICA istanza del Durable Object
 *    `SignalingRoomDO`, che tiene in RAM sessioni, registro e rate limit. La
 *    stanza è un attore a thread singolo: stesso modello di concorrenza del
 *    server Node, ma senza processo da mantenere.
 */

import { DurableObject } from 'cloudflare:workers';

import { createLogger, type LogLevel } from '../../signaling-server/src/logger.js';
import { loadWorkerConfig, type Env } from './config.js';
import { isWebSocketUpgrade, SignalingRoom, upgradeRequired } from './room.js';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!isWebSocketUpgrade(request)) return upgradeRequired();

    const config = loadWorkerConfig(env);
    const origin = request.headers.get('Origin');
    if (config.allowedOrigins.length > 0 && (origin === null || !config.allowedOrigins.includes(origin))) {
      return new Response('Forbidden\n', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }

    const stub = env.SIGNALING.get(env.SIGNALING.idFromName('global'));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;

/**
 * La stanza di signaling: una sola istanza per tutto il deployment
 * (`idFromName('global')`), così due peer connessi allo stesso servizio si
 * trovano sempre nello stesso registro.
 */
export class SignalingRoomDO extends DurableObject<Env> {
  private readonly room: SignalingRoom;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const config = loadWorkerConfig(env);
    const level = (typeof env.ANONYMX_LOG_LEVEL === 'string' ? env.ANONYMX_LOG_LEVEL : 'info') as LogLevel;
    const logger = createLogger({
      level,
      // I log del Worker non vengono conservati di default (osservabilità
      // disattivata in wrangler.toml); restano visibili solo con `wrangler tail`.
      sink: (line) => console.log(line),
    });
    this.room = new SignalingRoom({ config, logger });
    this.room.start();
  }

  override fetch(request: Request): Response {
    return this.room.handleUpgrade(request);
  }
}
