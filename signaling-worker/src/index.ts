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

export class SignalingRoomDO extends DurableObject<Env> {
  private readonly room: SignalingRoom;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const config = loadWorkerConfig(env);
    const level = (typeof env.ANONYMX_LOG_LEVEL === 'string' ? env.ANONYMX_LOG_LEVEL : 'info') as LogLevel;
    const logger = createLogger({
      level,
      sink: (line) => console.log(line),
    });
    this.room = new SignalingRoom({ config, logger });
    this.room.start();
  }

  override fetch(request: Request): Response {
    return this.room.handleUpgrade(request);
  }
}
