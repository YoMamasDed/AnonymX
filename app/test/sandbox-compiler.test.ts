import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const publicDir = path.dirname(require.resolve('../public/terminal-sandbox.js'));
const sandboxScript = readFileSync(path.join(publicDir, 'terminal-sandbox.js'), 'utf8');
const tsLibDir = path.dirname(require.resolve('typescript'));

interface WireMessage {
  token?: string;
  ok?: boolean;
  phase?: string;
  lines?: Array<{ level: string; text: string }>;
  result?: string | null;
  error?: string | null;
}

let cachedLibs: string | null = null;

function tsLibsBundle(): string {
  if (cachedLibs !== null) return cachedLibs;
  const libs: Record<string, string> = {};
  for (const name of readdirSync(tsLibDir).sort()) {
    if (/^lib(\..+)?\.d\.ts$/.test(name)) libs[name] = readFileSync(path.join(tsLibDir, name), 'utf8');
  }
  cachedLibs = `window.__ANONYMX_TS_LIBS__ = ${JSON.stringify(libs)};\n`;
  return cachedLibs;
}

function runSandbox(
  lang: 'js' | 'ts' | 'json',
  code: string,
  waitMs = 40000,
): Promise<{ msg: WireMessage; loaded: string[] }> {
  const token = 'a'.repeat(32);
  return new Promise((resolve, reject) => {
    const loaded: string[] = [];
    const listeners: Record<string, Array<(ev: unknown) => void>> = {};
    const timer = setTimeout(() => reject(new Error(`timeout: nessuna risposta dalla sandbox (${lang})`)), waitMs);

    const sandbox: Record<string, unknown> = {};
    const context = vm.createContext(sandbox);
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.console = console;
    sandbox.navigator = {};
    sandbox.addEventListener = (type: string, fn: (ev: unknown) => void) => {
      (listeners[type] ??= []).push(fn);
    };
    sandbox.parent = {
      postMessage: (msg: WireMessage) => {
        if (!msg || typeof msg !== 'object' || msg.token !== token) return;
        clearTimeout(timer);
        resolve({ msg, loaded });
      },
    };
    const loadIntoContext = (src: string) => {
      loaded.push(src);
      const source = src.endsWith('ts-libs.js') ? tsLibsBundle() : readFileSync(path.join(tsLibDir, 'typescript.js'), 'utf8');
      vm.runInContext(source, context, { filename: src });
    };
    sandbox.document = {
      createElement: () => ({ src: '', onload: null as null | (() => void), onerror: null as null | (() => void) }),
      head: {
        appendChild: (el: { src: string; onload: null | (() => void); onerror: null | (() => void) }) => {
          queueMicrotask(() => {
            try {
              loadIntoContext(el.src);
              el.onload?.();
            } catch {
              el.onerror?.();
            }
          });
        },
      },
    };

    vm.runInContext(sandboxScript, context, { filename: 'terminal-sandbox.js' });

    const fire = (data: Record<string, unknown>) => {
      for (const fn of listeners.message ?? []) fn({ source: sandbox.parent, data });
    };

    fire({ token, code, lang, libsUrl: './ts/ts-libs.js', compilerUrl: './ts/typescript.js' });
  });
}

const textOf = (msg: WireMessage): string => (msg.lines ?? []).map((l) => l.text).join('\n');

describe('compilatore isolato nella sandbox', () => {
  it('esegue JavaScript e riporta il valore di ritorno', async () => {
    const { msg, loaded } = await runSandbox('js', "console.log('ciao', 42);\nreturn 'fatto';");
    expect(msg.ok).toBe(true);
    expect(msg.phase).toBe('run');
    expect(msg.result).toBe('fatto');
    expect(textOf(msg)).toContain('ciao 42');
    expect(loaded).toEqual([]);
    expect(sandboxScript).not.toContain('eval(');
  });

  it('compila TypeScript con il compilatore ufficiale e lo esegue', async () => {
    const code = [
      'interface Punto { x: number; y: number }',
      'const somma = (a: number, b: number): number => a + b;',
      'const p: Punto = { x: somma(20, 22), y: 1 };',
      'console.log("risultato", p.x);',
    ].join('\n');
    const { msg, loaded } = await runSandbox('ts', code);
    expect(msg.error).toBeNull();
    expect(msg.ok).toBe(true);
    expect(msg.phase).toBe('run');
    expect(textOf(msg)).toContain('risultato 42');
    expect(textOf(msg)).toContain('TypeScript compilato in JavaScript');
    expect(loaded).toEqual(['./ts/ts-libs.js', './ts/typescript.js']);
  });

  it('riporta le diagnosi di tipo con file, riga e colonna', async () => {
    const { msg } = await runSandbox('ts', 'const n: number = "testo";\nconsole.log(n);');
    expect(msg.ok).toBe(false);
    expect(msg.phase).toBe('compile');
    expect(textOf(msg)).toMatch(/main\.ts:1:\d+ TS2322/);
    expect(msg.error).toContain('Compilazione TypeScript non riuscita');
  });

  it('blocca require e rete dentro il codice TypeScript', async () => {
    const { msg } = await runSandbox(
      'ts',
      "declare const require: (name: string) => unknown;\nconst fs = require('fs');\nconsole.log(fs);",
    );
    expect(msg.ok).toBe(false);
    expect(msg.phase).toBe('run');
    expect(msg.error).toContain('require("fs") non è disponibile');
    const unknownName = await runSandbox('ts', 'console.log(nomeCheNonEsiste);');
    expect(unknownName.msg.ok).toBe(false);
    expect(unknownName.msg.phase).toBe('compile');
    expect(textOf(unknownName.msg)).toContain('TS2304');
    const net = await runSandbox('ts', 'console.log(typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof document);');
    expect(net.msg.ok).toBe(true);
    expect(textOf(net.msg)).toContain('undefined undefined undefined undefined');
  });

  it('valida e formatta il JSON', async () => {
    const ok = await runSandbox('json', '{"a":[1,2],"b":{"c":true}}');
    expect(ok.msg.ok).toBe(true);
    expect(ok.msg.phase).toBe('compile');
    expect(ok.msg.result).toBe('{\n  "a": [\n    1,\n    2\n  ],\n  "b": {\n    "c": true\n  }\n}');
    expect(ok.loaded).toEqual([]);
    const bad = await runSandbox('json', '{"a": }');
    expect(bad.msg.ok).toBe(false);
    expect(bad.msg.error).toContain('JSON non valido');
  });

  it('rifiuta token corti, fonti estranee e codice oltre il limite', () => {
    const listeners: Array<(ev: unknown) => void> = [];
    const sent: WireMessage[] = [];
    const sandbox: Record<string, unknown> = {};
    const context = vm.createContext(sandbox);
    sandbox.window = sandbox;
    sandbox.navigator = {};
    sandbox.addEventListener = (type: string, fn: (ev: unknown) => void) => {
      if (type === 'message') listeners.push(fn);
    };
    sandbox.parent = { postMessage: (m: WireMessage) => sent.push(m) };
    vm.runInContext(sandboxScript, context, { filename: 'terminal-sandbox.js' });
    expect(listeners).toHaveLength(1);
    const send = (source: unknown, data: Record<string, unknown>) => listeners[0]!({ source, data });

    send(sandbox.parent, { token: 'corto', code: 'console.log(1)' });
    expect(sent.filter((m) => m.token !== undefined)).toHaveLength(0);

    send(sandbox.parent, { token: 'b'.repeat(32), code: 'x'.repeat(48001), lang: 'ts' });
    expect(sent.filter((m) => m.token !== undefined)).toHaveLength(1);
    expect(sent[1]?.token).toBe('b'.repeat(32));
    expect(sent[1]?.error).toContain('dimensione massima');
    expect(sent[1]?.phase).toBe('compile');

    send({}, { token: 'c'.repeat(32), code: '1 + 1' });
    expect(sent.filter((m) => m.token !== undefined)).toHaveLength(1);
  });
});
