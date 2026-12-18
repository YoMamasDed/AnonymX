#!/usr/bin/env node

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rustDist = path.join(root, 'app-rs', 'dist');
const tsDist = path.join(root, 'app', 'dist');
const serverDist = path.join(root, 'signaling-server', 'dist', 'src');

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const portIndex = args.indexOf('--port');
const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 8080;
if (!Number.isInteger(port) || port < 1 || port > 65535) fail('--port deve essere un numero tra 1 e 65535.');

const distIndex = args.indexOf('--dist');
const appDist = distIndex >= 0
  ? path.resolve(process.cwd(), args[distIndex + 1] ?? '')
  : existsSync(path.join(rustDist, 'index.html'))
    ? rustDist
    : tsDist;
const isRust = appDist !== tsDist;

if (Number(process.versions.node.split('.')[0]) < 22) fail(`Serve Node.js 22 o più recente (hai la ${process.versions.node}).`);
if (!args[distIndex + 1] && distIndex >= 0) fail('--dist richiede il percorso della cartella compilata.');
if (!existsSync(path.join(appDist, 'index.html'))) {
  fail(
    'Manca la versione compilata dell\'app. Per la versione Rust/WASM:  cd app-rs && trunk build --release\n' +
      'Per la vecchia app TypeScript:  cd app && npm ci && npm run build',
  );
}
if (!existsSync(path.join(serverDist, 'index.js'))) fail('Manca la versione compilata del server. Esegui prima:  cd signaling-server && npm ci && npm run build');

const load = (file) => import(pathToFileURL(file).href);
const [{ loadConfig, ConfigError }, { SignalingServer }, { createLogger }, { startGateway }] = await Promise.all([
  load(path.join(serverDist, 'config.js')),
  load(path.join(serverDist, 'server.js')),
  load(path.join(serverDist, 'logger.js')),
  load(path.join(root, 'tools', 'dev-gateway.mjs')),
]);

let config;
try {
  config = loadConfig({ ...process.env, NODE_ENV: 'development', ANONYMX_HOST: '127.0.0.1', ANONYMX_PORT: '0', ANONYMX_AUDIENCE: '' });
} catch (e) {
  if (e instanceof ConfigError) fail(`Configurazione non valida: ${e.message}`);
  throw e;
}

const server = new SignalingServer({ config, logger: createLogger({ level: 'error' }) });
const signalingPort = await server.start();
let gateway;
try {
  gateway = await startGateway({ dir: appDist, port, signaling: `127.0.0.1:${signalingPort}` });
} catch (e) {
  await server.stop();
  fail(e && e.code === 'EADDRINUSE' ? `La porta ${port} è già occupata. Usa un'altra porta:  node tools/local.mjs --port ${port + 1}` : String(e));
}

process.stdout.write(
  [
    '',
    '  AnonymX è in funzione.',
    '',
    `  Apri nel browser:  http://localhost:${gateway.port}/`,
    `  Frontend servito: ${isRust ? 'Rust/WASM (anteprima: onboarding, archivio locale cifrato, impostazioni)' : 'TypeScript 0.3.0'} — ${path.relative(root, appDist)}`,
    '  (Chrome o Edge: menu → «Installa AnonymX» per usarla come app.)',
    '',
    config.turnSecret ? '  Relay TURN: configurato.' : '  Relay TURN: non configurato (foto, video e chiamate con un semplice «Amico» non partono).',
    '  Tutto è in memoria: chiudendo questo programma il server dimentica ogni cosa.',
    '  Per fermarlo premi Ctrl+C.',
    '',
  ].join('\n'),
);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void gateway.stop().then(() => server.stop()).then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
