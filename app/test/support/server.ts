/**
 * Avvia il server di signaling REALE (compilato da ../signaling-server) dentro il
 * processo di test, su una porta effimera. I test di integrazione non usano
 * simulazioni del server: se il protocollo diverge, falliscono.
 */

const base = new URL('../../../signaling-server/dist/src/', import.meta.url);

export interface RunningServer {
  port: number;
  url: string;
  lines: string[];
  stop(): Promise<void>;
}

export async function startRealServer(overrides: Record<string, string> = {}): Promise<RunningServer> {
  const [{ loadConfig }, { SignalingServer }, { createLogger }] = await Promise.all([
    import(/* @vite-ignore */ new URL('config.js', base).href),
    import(/* @vite-ignore */ new URL('server.js', base).href),
    import(/* @vite-ignore */ new URL('logger.js', base).href),
  ]);
  const lines: string[] = [];
  const logger = createLogger({ level: 'debug', timestamps: false, sink: (l: string) => lines.push(l) });
  const config = loadConfig({
    ANONYMX_PORT: '0',
    ANONYMX_HOST: '127.0.0.1',
    ANONYMX_UNIFORM_ERROR_DELAY_MS: '20',
    ANONYMX_AUTH_BURST: '100000',
    ANONYMX_MAX_CONN_PER_ORIGIN: '10000',
    ANONYMX_RELAY_BURST: '1000',
    ANONYMX_RELAY_REFILL_PER_SEC: '1000',
    NODE_ENV: 'test',
    ...overrides,
  });
  const server = new SignalingServer({ config, logger });
  const port: number = await server.start();
  return { port, url: `ws://127.0.0.1:${port}`, lines, stop: () => server.stop() };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Attende finché `predicate` è vera, o fallisce con un messaggio utile. */
export async function waitUntil(predicate: () => boolean | Promise<boolean>, what: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout in attesa di: ${what}`);
    await sleep(15);
  }
}
