import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

import * as sandboxLangs from '../src/sandbox-langs/index.js';

const require = createRequire(import.meta.url);
const publicDir = path.dirname(require.resolve('../public/terminal-sandbox.js'));
const sandboxScript = readFileSync(path.join(publicDir, 'terminal-sandbox.js'), 'utf8');
const tsLibDir = path.dirname(require.resolve('typescript'));

interface WireMessage {
  token?: string;
  ok?: boolean;
  phase?: string;
  progress?: boolean;
  inputRequest?: string;
  inputPrompt?: string;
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
  lang: string,
  code: string,
  waitMs = 40000,
  stdin = '',
  inputs: string[] = [],
): Promise<{ msg: WireMessage; loaded: string[]; asked: string[]; prompts: string[] }> {
  const token = 'a'.repeat(32);
  const pendingInputs = [...inputs];
  return new Promise((resolve, reject) => {
    const loaded: string[] = [];
    const asked: string[] = [];
    const prompts: string[] = [];
    const listeners: Record<string, Array<(ev: unknown) => void>> = {};
    const timer = setTimeout(() => reject(new Error(`timeout: nessuna risposta dalla sandbox (${lang})`)), waitMs);

    const sandbox: Record<string, unknown> = {};
    const context = vm.createContext(sandbox);
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.__ANONYMX_SANDBOX_LANGS__ = sandboxLangs;
    sandbox.console = console;
    sandbox.navigator = {};
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.addEventListener = (type: string, fn: (ev: unknown) => void) => {
      (listeners[type] ??= []).push(fn);
    };
    sandbox.parent = {
      postMessage: (msg: WireMessage) => {
        if (!msg || typeof msg !== 'object' || msg.token !== token) return;
        if (msg.progress === true && msg.ok === undefined) return;
        if (typeof msg.inputRequest === 'string') {
          asked.push(msg.inputRequest);
          prompts.push(msg.inputPrompt ?? '');
          const next = pendingInputs.length > 0 ? pendingInputs.shift()! : null;
          queueMicrotask(() => {
            for (const fn of listeners.message ?? []) {
              fn({
                source: sandbox.parent,
                data: next === null ? { token, inputCancel: true } : { token, inputValue: next },
              });
            }
          });
          return;
        }
        clearTimeout(timer);
        resolve({ msg, loaded, asked, prompts });
      },
    };
    const loadIntoContext = (src: string) => {
      loaded.push(src);
      if (src.endsWith('fengari-web.js')) {
        const fengariSource = readFileSync(
          path.join(path.dirname(require.resolve('fengari-web/package.json')), 'dist', 'fengari-web.js'),
          'utf8',
        );
        const mini: Record<string, unknown> = {};
        const miniContext = vm.createContext(mini);
        mini.window = mini;
        mini.self = mini;
        mini.console = console;
        vm.runInContext(fengariSource, miniContext, { filename: src });
        sandbox.fengari = mini.fengari;
        (globalThis as Record<string, unknown>).fengari = mini.fengari;
        return;
      }
      let source: string;
      if (src.endsWith('skulpt.min.js') || src.endsWith('skulpt-stdlib.js')) {
        source = readFileSync(path.join(path.dirname(require.resolve('skulpt')), 'dist', path.basename(src)), 'utf8');
      } else {
        source = src.endsWith('ts-libs.js') ? tsLibsBundle() : readFileSync(path.join(tsLibDir, 'typescript.js'), 'utf8');
      }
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

    fire({
      token,
      code,
      lang,
      stdin,
      libsUrl: './ts/ts-libs.js',
      compilerUrl: './ts/typescript.js',
      pythonUrl: './py/skulpt.min.js',
      pythonStdlibUrl: './py/skulpt-stdlib.js',
      luaUrl: './lua/fengari-web.js',
    });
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

  it('compila ed esegue C++ con cout, cin, cicli, funzioni e stringhe', async () => {
    const code = [
      '#include <iostream>',
      '#include <string>',
      'using namespace std;',
      'int doppio(int n) { return n * 2; }',
      'int main() {',
      '    string parola;',
      '    int n;',
      '    cin >> parola >> n;',
      '    cout << parola << " " << doppio(n) << endl;',
      '    int somma = 0;',
      '    for (int i = 1; i <= n; i++) { if (i % 2 == 0) { somma += i; } }',
      '    cout << "somma=" << somma << " " << (somma > 2 ? "grande" : "piccolo") << endl;',
      '    return 0;',
      '}',
    ].join('\n');
    const { msg, loaded } = await runSandbox('cpp', code, 40000, 'ciao 5');
    expect(msg.error).toBeNull();
    expect(msg.ok).toBe(true);
    expect(msg.phase).toBe('run');
    expect(loaded).toEqual([]);
    expect(textOf(msg)).toContain('C++ compilato in JavaScript');
    expect(textOf(msg)).toContain('ciao 10');
    expect(textOf(msg)).toContain('somma=6 grande');
  });

  it('esegue il programma C++ con due stringhe lette da cin', async () => {
    const code = [
      '#include <iostream>',
      '#include <string>',
      'using namespace std;',
      'int main() {',
      '    string a, b;',
      '    cin >> a;',
      '    cin >> b;',
      '    if (a == b) {',
      '        cout << "Password impostata con successo!" << endl;',
      '    } else {',
      '        cout << "La password non corrisponde, riprova." << endl;',
      '    }',
      '    return 0;',
      '}',
    ].join('\n');
    const ok = await runSandbox('cpp', code, 40000, 'segreta segreta');
    expect(ok.msg.ok).toBe(true);
    expect(textOf(ok.msg)).toContain('Password impostata con successo!');
    const bad = await runSandbox('cpp', code, 40000, 'segreta altra');
    expect(bad.msg.ok).toBe(true);
    expect(textOf(bad.msg)).toContain('La password non corrisponde, riprova.');
  });

  it('riporta gli errori C++ con riga e colonna e rifiuta i costrutti non supportati', async () => {
    const syntax = ['#include <iostream>', 'int main() {', '    cout << "x" << endl', '    return 0;', '}'].join('\n');
    const bad = await runSandbox('cpp', syntax);
    expect(bad.msg.ok).toBe(false);
    expect(bad.msg.phase).toBe('compile');
    expect(bad.msg.error).toContain('Compilazione C++ non riuscita');
    expect(textOf(bad.msg)).toMatch(/main\.cpp:4:\d+ errore: atteso ';'/);

    const noMain = await runSandbox('cpp', 'int foo() { return 1; }');
    expect(noMain.msg.ok).toBe(false);
    expect(noMain.msg.phase).toBe('compile');
    expect(textOf(noMain.msg)).toMatch(/main\.cpp:1:\d+ errore: manca la funzione main\(\)/);

    const unsupported = await runSandbox('cpp', 'int main() { switch (1) { } return 0; }');
    expect(unsupported.msg.ok).toBe(false);
    expect(unsupported.msg.phase).toBe('compile');
    expect(textOf(unsupported.msg)).toContain("'switch' non è supportato nella sandbox C++");
  });

  it('chiede i dati interattivamente quando cin non ne ha, e li accetta anche dal campo o in blocco', async () => {
    const needsInput = 'int main() { int a; cin >> a; cout << a << endl; return 0; }';
    const missing = await runSandbox('cpp', needsInput);
    expect(missing.msg.ok).toBe(false);
    expect(missing.msg.phase).toBe('run');
    expect(missing.asked).toEqual(['token']);
    expect(missing.msg.error).toContain('Input esaurito');
    expect(missing.msg.error).toContain('Esegui di nuovo');

    const given = await runSandbox('cpp', needsInput, 40000, '7');
    expect(given.msg.ok).toBe(true);
    expect(given.asked).toEqual([]);
    expect(textOf(given.msg)).toContain('7');

    const twice = 'int main() { string a, b; cin >> a; cin >> b; cout << a << "-" << b << endl; return 0; }';
    const both = await runSandbox('cpp', twice, 40000, '', ['uno', 'due']);
    expect(both.msg.ok).toBe(true);
    expect(both.asked).toEqual(['token', 'token']);
    expect(textOf(both.msg)).toContain('uno-due');

    const batch = await runSandbox('cpp', twice, 40000, '', ['uno due']);
    expect(batch.msg.ok).toBe(true);
    expect(batch.asked).toEqual(['token']);
    expect(textOf(batch.msg)).toContain('uno-due');

    const getline = 'int main() { string s; getline(cin, s); cout << "[" << s << "]" << endl; return 0; }';
    const line = await runSandbox('cpp', getline, 40000, '', ['ciao mondo']);
    expect(line.msg.ok).toBe(true);
    expect(line.asked).toEqual(['line']);
    expect(textOf(line.msg)).toContain('[ciao mondo]');

    const sys = await runSandbox('cpp', 'int main() { system("echo ciao"); return 0; }');
    expect(sys.msg.ok).toBe(false);
    expect(sys.msg.phase).toBe('run');
    expect(sys.msg.error).toContain('system is not defined');
  });

  it('esegue Python con Skulpt, input() interattivo e librerie standard', async () => {
    const code = [
      'nome = ""',
      'while nome == "":',
      '    print("Inserisci un nome valido!")',
      '    nome = input("Come ti chiami? ")',
      'print(f"Ciao, {nome}!")',
      'eta = input("Quanti anni hai? ")',
      'while not eta:',
      '    print("Inserisci un numero valido!")',
      '    eta = input("Quanti anni hai? ")',
      'eta = int(eta)',
      'print(f"Hai {eta} anni!")',
    ].join('\n');
    const run = await runSandbox('py', code, 40000, '', ['', 'Marco', '', '42']);
    expect(run.msg.error).toBeNull();
    expect(run.msg.ok).toBe(true);
    expect(run.msg.phase).toBe('run');
    expect(run.loaded).toEqual(['./py/skulpt.min.js', './py/skulpt-stdlib.js']);
    expect(run.asked).toEqual(['prompt', 'prompt', 'prompt', 'prompt']);
    expect(run.prompts).toEqual(['Come ti chiami? ', 'Come ti chiami? ', 'Quanti anni hai? ', 'Quanti anni hai? ']);
    expect(textOf(run.msg)).toContain('Ciao, Marco!');
    expect(textOf(run.msg)).toContain('Hai 42 anni!');
    expect(textOf(run.msg)).toContain('Inserisci un nome valido!');
    expect(textOf(run.msg)).toContain('Inserisci un numero valido!');

    const libs = await runSandbox('py', 'import math\nimport random\nprint(math.sqrt(16))\nprint(1 <= random.randint(1, 3) <= 3)\nprint("-".join(str(i) for i in range(3)))');
    expect(libs.msg.ok).toBe(true);
    expect(libs.asked).toEqual([]);
    const libsOut = textOf(libs.msg);
    expect(libsOut).toContain('4.0');
    expect(libsOut).toContain('True');
    expect(libsOut).toContain('0-1-2');

    const cancelled = await runSandbox('py', 'x = input("Nome? ")\nprint(x)');
    expect(cancelled.msg.ok).toBe(false);
    expect(cancelled.msg.error).toContain('Input esaurito');
    expect(cancelled.asked).toEqual(['prompt']);

    const division = await runSandbox('py', 'print("prima")\nx = 1 / 0\nprint("dopo")');
    expect(division.msg.ok).toBe(false);
    expect(division.msg.phase).toBe('run');
    expect(division.msg.error).toContain('ZeroDivisionError');
    expect(textOf(division.msg)).toContain('prima');

    const syntax = await runSandbox('py', 'print("ciao"');
    expect(syntax.msg.ok).toBe(false);
    expect(syntax.msg.phase).toBe('compile');
    expect(syntax.msg.error).toContain('SyntaxError');
  });

  it('chiude la sandbox Python a filesystem e moduli di sistema', async () => {
    const file = await runSandbox('py', 'print(open("/etc/passwd").read())');
    expect(file.msg.ok).toBe(false);
    expect(file.msg.error).toBeTruthy();
    expect(textOf(file.msg)).not.toContain('root:');
    const os = await runSandbox('py', 'import os\nprint(os.listdir("/"))');
    expect(os.msg.ok).toBe(false);
    expect(os.msg.error).toContain('NotImplementedError');
    const socket = await runSandbox('py', 'import socket');
    expect(socket.msg.ok).toBe(false);
    expect(socket.msg.error).toContain('NotImplementedError');
  });

  it('esegue le nuove lingue nella sandbox isolata (Rust, Lua, Haskell, Ruby, YAML)', async () => {
    const rust = await runSandbox('rust', 'fn main() {\n    let numeri = vec![1, 2, 3, 4];\n    let somma: i32 = numeri.iter().sum();\n    println!("Ciao dalla sandbox: {}", somma);\n}');
    expect(rust.msg.ok).toBe(true);
    expect(rust.msg.phase).toBe('run');
    expect(textOf(rust.msg)).toContain('Ciao dalla sandbox: 10');
    expect(rust.loaded).toEqual([]);

    const lua = await runSandbox('lua', 'local somma = 0\nfor i = 1, 5 do somma = somma + i end\nprint("somma=" .. somma)');
    expect(lua.msg.ok).toBe(true);
    expect(lua.msg.phase).toBe('run');
    expect(textOf(lua.msg)).toContain('somma=15');
    expect(lua.loaded).toEqual(['./lua/fengari-web.js']);

    const haskell = await runSandbox('haskell', 'main :: IO ()\nmain = putStrLn ("doppio=" ++ show (map (\\x -> x * 2) [1, 2, 3]))');
    expect(haskell.msg.ok).toBe(true);
    expect(textOf(haskell.msg)).toContain('doppio=[2, 4, 6]');

    const ruby = await runSandbox('ruby', 'numeri = [3, 1, 2]\nputs numeri.sort.join(", ")');
    expect(ruby.msg.ok).toBe(true);
    expect(textOf(ruby.msg)).toContain('1, 2, 3');

    const yaml = await runSandbox('yaml', 'nome: AnonymX\nvalori:\n  - 1\n  - 2\n');
    expect(yaml.msg.ok).toBe(true);
    expect(textOf(yaml.msg)).toContain('"nome": "AnonymX"');

    const input = await runSandbox('ruby', 'nome = gets.chomp\nputs "Ciao, #{nome}!"', 40000, 'Marco\n');
    expect(input.msg.ok).toBe(true);
    expect(textOf(input.msg)).toContain('Ciao, Marco!');

    const bad = await runSandbox('rust', 'fn main( { println!("x"); }');
    expect(bad.msg.ok).toBe(false);
    expect(bad.msg.phase).toBe('compile');
    expect(bad.msg.error).toBeTruthy();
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
