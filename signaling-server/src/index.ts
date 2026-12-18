/**
 * Punto di ingresso.
 *
 * Il processo parla WebSocket in chiaro su loopback e sta DIETRO un reverse
 * proxy che termina il TLS (vedi deploy/Caddyfile). Questo ha tre conseguenze
 * che l'operatore deve conoscere:
 *
 *  1. Il proxy vede tutto il traffico di signaling in chiaro (non il contenuto
 *     dei messaggi, che è cifrato E2EE): va gestito con la stessa cura del server.
 *  2. Il proxy non deve tenere access log con indirizzi IP: la policy zero-log
 *     dichiarata agli utenti vale per l'intera catena, non solo per questo processo.
 *  3. ANONYMX_TRUST_PROXY=true va attivato, altrimenti tutti i client sembrano
 *     provenire dal proxy e condividono gli stessi limiti di frequenza.
 *
 * L'autenticazione NON dipende dal TLS: è legata all'audience (ANONYMX_AUDIENCE),
 * perché un browser non permette di leggere il certificato del server.
 */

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

  // Un'eccezione non gestita in un server che tiene sessioni in RAM non va
  // assorbita: meglio morire e ripartire pulito che proseguire in uno stato
  // che non sappiamo descrivere.
  process.on('uncaughtException', (err) => {
    logger.error('eccezione non gestita, arresto', { message: err.message });
    process.exit(1);
  });
}

void main();
