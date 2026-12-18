#!/usr/bin/env node
/**
 * Gateway di prova: serve l'app compilata (app/dist) e inoltra /ws al server di
 * segnalazione, come farebbe il reverse proxy in produzione. Così l'app vive su
 * UN solo origine e usa ws(s)://<host>/ws senza alcuna configurazione.
 *
 *   node tools/dev-gateway.mjs --port 8080 --signaling 127.0.0.1:8443
 *
 * NON è un server di produzione: niente TLS, niente ottimizzazioni. In produzione
 * usa deploy/Caddyfile. Non scrive log (nemmeno gli indirizzi IP).
 */

import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

/** Estrae le CSP dai <meta> della pagina compilata, così le intestazioni coincidono con ciò che è stato costruito. */
async function readCsp(root) {
  try {
    const html = await readFile(path.join(root, 'index.html'), 'utf8');
    const page = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
    const worker = /name="anonymx-plugin-worker-csp"\s+content="([^"]+)"/.exec(html);
    const sandbox = /name="anonymx-terminal-sandbox-csp"\s+content="([^"]+)"/.exec(html);
    return {
      page: page ? page[1] : null,
      worker: worker ? worker[1] : null,
      sandbox: sandbox ? sandbox[1] : null,
    };
  } catch {
    return { page: null, worker: null, sandbox: null };
  }
}

export async function startGateway({ dir, port = 8080, host = '127.0.0.1', signaling = '127.0.0.1:8443' }) {
  const root = path.resolve(dir);
  const [sigHost, sigPortText] = signaling.split(':');
  const sigPort = Number(sigPortText);
  const { page: csp, worker: workerCsp, sandbox: sandboxCsp } = await readCsp(root);

  const headers = {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'x-permitted-cross-domain-policies': 'none',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)',
    ...(csp ? { 'content-security-policy': `${csp}; frame-ancestors 'none'` } : {}),
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...headers, allow: 'GET, HEAD' }).end();
        return;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      let rel = decodeURIComponent(url.pathname);
      if (rel.includes('\0') || rel.includes('\\') || rel.split('/').some((seg) => seg.startsWith('.'))) {
        res.writeHead(403, headers).end();
        return;
      }
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.normalize(path.join(root, rel));
      if (file !== root && !file.startsWith(root + path.sep)) {
        res.writeHead(403, headers).end();
        return;
      }
      const info = await stat(file).catch(() => null);
      if (!info || !info.isFile()) {
        res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' }).end('Non trovato\n');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const posixFile = file.replace(/\\/g, '/');
      const immutable = /\/assets\//.test(posixFile) && /-[A-Za-z0-9_-]{8,}\./.test(path.basename(file));
      const base = path.basename(file);
      // CSP dedicate per il Worker dei plugin e per la sandbox terminale (niente rete, frame consentito solo da 'self').
      let perFile = {};
      if (workerCsp && base === 'plugin-worker.js') {
        perFile = { 'content-security-policy': workerCsp };
      } else if (sandboxCsp && base === 'terminal-sandbox.html') {
        perFile = {
          'content-security-policy': `${sandboxCsp}; frame-ancestors 'self'`,
          'x-frame-options': 'SAMEORIGIN',
        };
      }
      res.writeHead(200, {
        ...headers,
        ...perFile,
        'content-type': TYPES[ext] ?? 'application/octet-stream',
        'content-length': info.size,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      if (req.method === 'HEAD') res.end();
      else createReadStream(file).pipe(res);
    } catch {
      res.writeHead(400, headers).end();
    }
  });

  // Inoltro grezzo dell'upgrade WebSocket con controllo anti-CRLF/smuggling sugli header.
  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws' || req.rawHeaders.length > 100) {
      socket.destroy();
      return;
    }
    let raw = 'GET / HTTP/1.1\r\n';
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i] ?? '';
      const v = req.rawHeaders[i + 1] ?? '';
      if (/[\r\n\0]/.test(k) || /[\r\n\0]/.test(v) || !/^[A-Za-z0-9-]+$/.test(k)) {
        socket.destroy();
        return;
      }
      raw += `${k}: ${v}\r\n`;
    }
    const upstream = net.connect(sigPort, sigHost, () => {
      upstream.write(`${raw}\r\n`);
      if (head.length > 0) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    socket.setNoDelay(true);
    upstream.setNoDelay(true);
    const close = () => {
      socket.destroy();
      upstream.destroy();
    };
    upstream.on('error', close);
    socket.on('error', close);
    upstream.on('close', close);
    socket.on('close', close);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : port,
    host,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const gateway = await startGateway({
    dir: args.dir ?? path.join(here, '..', 'app', 'dist'),
    port: Number(args.port ?? 8080),
    host: args.host ?? '127.0.0.1',
    signaling: args.signaling ?? '127.0.0.1:8443',
  });
  process.stdout.write(`AnonymX: http://${gateway.host}:${gateway.port}/  (ws → ${args.signaling ?? '127.0.0.1:8443'})\n`);
  const stop = () => void gateway.stop().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
