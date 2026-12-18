import preact from '@preact/preset-vite';
import { build as esbuild } from 'esbuild';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

import { CONTENT_SECURITY_POLICY, PLUGIN_WORKER_CSP, PLUGIN_WORKER_FILE, TERMINAL_SANDBOX_CSP } from './csp';

const msrcryptoStub = fileURLToPath(new URL('./src/stubs/msrcrypto.ts', import.meta.url));
const isSignalLib = (importer: string | undefined) => !!importer && importer.includes('libsignal-protocol-typescript');
const isMsrcrypto = (source: string) => /(^|\/)msrcrypto(\.js)?$/.test(source);

function stubMsrcrypto(): Plugin {
  return {
    name: 'anonymx-stub-msrcrypto',
    enforce: 'pre',
    resolveId(source, importer) {
      return isMsrcrypto(source) && isSignalLib(importer) ? msrcryptoStub : null;
    },
  };
}

function injectCsp(): Plugin {
  return {
    name: 'anonymx-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) =>
        html.replace(
          /(<meta charset="utf-8"\s*\/?>)/i,
          `$1\n    <meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />\n    <meta name="anonymx-plugin-worker-csp" content="${PLUGIN_WORKER_CSP}" />\n    <meta name="anonymx-terminal-sandbox-csp" content="${TERMINAL_SANDBOX_CSP}" />`,
        ),
    },
  };
}

async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'anonymx-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      await esbuild({
        entryPoints: [fileURLToPath(new URL('./src/plugins/worker/worker.ts', import.meta.url))],
        outfile: path.join(outDir, PLUGIN_WORKER_FILE),
        bundle: true,
        minify: true,
        format: 'iife',
        target: 'es2022',
        legalComments: 'none',
        logLevel: 'warning',
      });
      const entries: Array<[string, string]> = [];
      for (const file of await listFiles(outDir)) {
        if (file === 'sw.js' || file.endsWith('.map')) continue;
        const hash = createHash('sha256').update(await readFile(path.join(outDir, file))).digest('hex').slice(0, 16);
        entries.push([file, hash]);
      }
      const cacheName = `ax-shell-${createHash('sha256').update(JSON.stringify(entries)).digest('hex').slice(0, 16)}`;
      await esbuild({
        entryPoints: [fileURLToPath(new URL('./src/sw/sw.ts', import.meta.url))],
        outfile: path.join(outDir, 'sw.js'),
        bundle: true,
        minify: true,
        format: 'iife',
        target: 'es2022',
        legalComments: 'none',
        define: { __PRECACHE__: JSON.stringify(entries), __CACHE_NAME__: JSON.stringify(cacheName) },
        logLevel: 'warning',
      });
    },
  };
}

export default defineConfig({
  plugins: [stubMsrcrypto(), preact(), injectCsp(), serviceWorker()],
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
      },
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      plugins: [
        {
          name: 'anonymx-stub-msrcrypto-dev',
          setup(build) {
            build.onResolve({ filter: /msrcrypto(\.js)?$/ }, (args) =>
              isSignalLib(args.importer) ? { path: msrcryptoStub } : undefined,
            );
          },
        },
      ],
    },
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: false },
  preview: { host: '127.0.0.1', port: 4173, strictPort: false },
});
