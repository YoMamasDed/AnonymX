import { loadConfig, ConfigError } from './config.js';
import { createLogger, type LogLevel } from './logger.js';
import { SignalingServer } from './server.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configurazione non valida: ${err.message}\n`);
      process.exit(2);
    }
    throw err;
  }

  const logger = createLogger({
    level: (process.env.ANONYMX_LOG_LEVEL as LogLevel | undefined) ?? 'info',
  });

  const server = new SignalingServer({ config, logger });
  await server.start();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('arresto in corso', { signal });
    await server.stop();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  process.on('uncaughtException', (err) => {
    logger.error('eccezione non gestita, arresto', { message: err.message });
    process.exit(1);
  });
}

void main();
