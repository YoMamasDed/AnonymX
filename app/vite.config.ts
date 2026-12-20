import preact from '@preact/preset-vite';
import { build as esbuild } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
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

const require = createRequire(import.meta.url);
const tsLibDir = (): string => path.dirname(require.resolve('typescript'));
const TS_DIR = 'ts';
const TS_COMPILER_FILE = 'typescript.js';
const TS_LIBS_FILE = 'ts-libs.js';

let tsLibsSource: Promise<string> | null = null;

function tsLibsBundle(): Promise<string> {
  tsLibsSource ??= (async () => {
    const dir = tsLibDir();
    const names = (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isFile() && /^lib(\..+)?\.d\.ts$/.test(e.name))
      .map((e) => e.name)
      .sort();
    const libs: Record<string, string> = {};
    for (const name of names) libs[name] = await readFile(path.join(dir, name), 'utf8');
    return `window.__ANONYMX_TS_LIBS__ = ${JSON.stringify(libs)};\n`;
  })();
  return tsLibsSource;
}

async function emitTypeScriptAssets(outDir: string): Promise<void> {
  const target = path.join(outDir, TS_DIR);
  await mkdir(target, { recursive: true });
  await copyFile(path.join(tsLibDir(), TS_COMPILER_FILE), path.join(target, TS_COMPILER_FILE));
  await writeFile(path.join(target, TS_LIBS_FILE), await tsLibsBundle(), 'utf8');
}

function typescriptSandbox(): Plugin {
  return {
    name: 'anonymx-ts-sandbox',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        const file = url.startsWith(`/${TS_DIR}/`) ? path.basename(url) : '';
        if ((req.method !== 'GET' && req.method !== 'HEAD') || (file !== TS_COMPILER_FILE && file !== TS_LIBS_FILE)) {
          next();
          return;
        }
        void (async () => {
          try {
            const body =
              file === TS_LIBS_FILE
                ? await tsLibsBundle()
                : await readFile(path.join(tsLibDir(), TS_COMPILER_FILE), 'utf8');
            res.statusCode = 200;
            res.setHeader('content-type', 'text/javascript; charset=utf-8');
            res.setHeader('cache-control', 'no-cache');
            res.end(req.method === 'HEAD' ? undefined : body);
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            res.end(String(err));
          }
        })();
      });
    },
  };
}

const PY_DIR = 'py';
const PY_FILES = ['skulpt.min.js', 'skulpt-stdlib.js'];
const skulptDir = (): string => path.join(path.dirname(require.resolve('skulpt')), 'dist');

async function emitPythonAssets(outDir: string): Promise<void> {
  const target = path.join(outDir, PY_DIR);
  await mkdir(target, { recursive: true });
  for (const file of PY_FILES) {
    await copyFile(path.join(skulptDir(), file), path.join(target, file));
  }
}

function pythonSandbox(): Plugin {
  return {
    name: 'anonymx-py-sandbox',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        const file = url.startsWith(`/${PY_DIR}/`) ? path.basename(url) : '';
        if ((req.method !== 'GET' && req.method !== 'HEAD') || !PY_FILES.includes(file)) {
          next();
          return;
        }
        void (async () => {
          try {
            const body = await readFile(path.join(skulptDir(), file), 'utf8');
            res.statusCode = 200;
            res.setHeader('content-type', 'text/javascript; charset=utf-8');
            res.setHeader('cache-control', 'no-cache');
            res.end(req.method === 'HEAD' ? undefined : body);
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            res.end(String(err));
          }
        })();
      });
    },
  };
}

const LANGS_FILE = 'sandbox-langs.js';
const LUA_DIR = 'lua';
const LUA_FILE = 'fengari-web.js';
const fengariDir = (): string => path.join(path.dirname(require.resolve('fengari-web/package.json')), 'dist');
const langsEntry = (): string => fileURLToPath(new URL('./src/sandbox-langs/index.js', import.meta.url));

async function bundleLangs(): Promise<string> {
  const result = await esbuild({
    entryPoints: [langsEntry()],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__ANONYMX_SANDBOX_LANGS__',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    logLevel: 'warning',
  });
  return result.outputFiles?.[0]?.text ?? '';
}

async function emitLangAssets(outDir: string): Promise<void> {
  await writeFile(path.join(outDir, LANGS_FILE), await bundleLangs(), 'utf8');
  const target = path.join(outDir, LUA_DIR);
  await mkdir(target, { recursive: true });
  await copyFile(path.join(fengariDir(), LUA_FILE), path.join(target, LUA_FILE));
}

function langsSandbox(): Plugin {
  return {
    name: 'anonymx-langs-sandbox',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        const isLangs = url === `/${LANGS_FILE}`;
        const isLua = url === `/${LUA_DIR}/${LUA_FILE}`;
        if ((req.method !== 'GET' && req.method !== 'HEAD') || (!isLangs && !isLua)) {
          next();
          return;
        }
        void (async () => {
          try {
            const body = isLangs ? await bundleLangs() : await readFile(path.join(fengariDir(), LUA_FILE), 'utf8');
            res.statusCode = 200;
            res.setHeader('content-type', 'text/javascript; charset=utf-8');
            res.setHeader('cache-control', 'no-cache');
            res.end(req.method === 'HEAD' ? undefined : body);
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            res.end(String(err));
          }
        })();
      });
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
      await emitTypeScriptAssets(outDir);
      await emitPythonAssets(outDir);
      await emitLangAssets(outDir);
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
        if (file === 'sw.js' || file.endsWith('.map') || file.startsWith(`${TS_DIR}/`) || file.startsWith(`${PY_DIR}/`) || file.startsWith(`${LUA_DIR}/`)) continue;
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
  plugins: [stubMsrcrypto(), preact(), injectCsp(), typescriptSandbox(), pythonSandbox(), langsSandbox(), serviceWorker()],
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
