/**
 * Infrastruttura per i test end-to-end nel browser vero:
 * server di segnalazione REALE + gateway statico/WebSocket + Chromium (Playwright).
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

export const CHROMIUM = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

export async function startStack({ dist = path.join(root, 'app', 'dist'), signalingEnv = {} } = {}) {
  const base = pathToFileURL(path.join(root, 'signaling-server', 'dist', 'src') + path.sep);
  const [{ loadConfig }, { SignalingServer }, { createLogger }, { startGateway }] = await Promise.all([
    import(new URL('config.js', base).href),
    import(new URL('server.js', base).href),
    import(new URL('logger.js', base).href),
    import(pathToFileURL(path.join(root, 'tools', 'dev-gateway.mjs')).href),
  ]);
  const lines = [];
  const logger = createLogger({ level: 'debug', timestamps: false, sink: (l) => lines.push(l) });
  const config = loadConfig({
    ANONYMX_PORT: '0',
    ANONYMX_HOST: '127.0.0.1',
    ANONYMX_UNIFORM_ERROR_DELAY_MS: '40',
    ANONYMX_AUTH_BURST: '1000',
    ANONYMX_MAX_CONN_PER_ORIGIN: '1000',
    NODE_ENV: 'test',
    ...signalingEnv,
  });
  const server = new SignalingServer({ config, logger });
  const signalingPort = await server.start();
  const gateway = await startGateway({ dir: dist, port: 0, signaling: `127.0.0.1:${signalingPort}` });
  return {
    url: `http://127.0.0.1:${gateway.port}/`,
    signalingPort,
    serverLog: lines,
    async stop() {
      await gateway.stop();
      await server.stop();
    },
  };
}

export async function launch(extraArgs = []) {
  return chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', ...extraArgs],
  });
}

/** Un contesto con console/pageerror raccolti: gli errori di pagina fanno fallire la prova. */
export async function newClient(browser, url, options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1280, height: 800 },
    deviceScaleFactor: options.scale ?? 1,
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
    ...(options.contextOptions ?? {}),
  });
  for (const script of options.initScripts ?? []) await context.addInitScript(script);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`console.${m.type()}: ${m.text()}`);
  });
  page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText ?? ''}`));
  await page.goto(url);
  return { context, page, problems, name: options.name ?? 'client' };
}
