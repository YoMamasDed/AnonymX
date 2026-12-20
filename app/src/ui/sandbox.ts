export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; lang: string; code: string };

export interface SandboxLine {
  level: 'log' | 'info' | 'warn' | 'error';
  text: string;
}

export type SandboxPhase = 'compile' | 'run';

export const EXTRA_SANDBOX_LANGS = [
  'rust',
  'c',
  'java',
  'csharp',
  'go',
  'kotlin',
  'swift',
  'dart',
  'scala',
  'zig',
  'php',
  'lua',
  'markdown',
  'css',
  'html',
  'yaml',
  'toml',
  'sql',
  'asm',
  'ruby',
  'r',
  'perl',
  'elixir',
  'haskell',
] as const;

export type ExtraSandboxLang = (typeof EXTRA_SANDBOX_LANGS)[number];
export type ClosedSandboxLang = 'js' | 'ts' | 'json' | 'cpp' | 'py' | ExtraSandboxLang;

const EXTRA_LANG_ALIASES: Record<string, ExtraSandboxLang> = {
  rs: 'rust',
  golang: 'go',
  cs: 'csharp',
  'c#': 'csharp',
  md: 'markdown',
  htm: 'html',
  yml: 'yaml',
};
const COMPILED_SANDBOX_LANGS = new Set<string>([
  'ts',
  'cpp',
  'rust',
  'c',
  'java',
  'csharp',
  'go',
  'kotlin',
  'swift',
  'dart',
  'scala',
  'zig',
  'php',
]);
const INTERPRETED_SANDBOX_LANGS = new Set<string>([
  'lua',
  'markdown',
  'css',
  'html',
  'sql',
  'asm',
  'ruby',
  'r',
  'perl',
  'elixir',
  'haskell',
]);

export interface SandboxResult {
  ok: boolean;
  lines: SandboxLine[];
  result: string | null;
  error: string | null;
  phase?: SandboxPhase;
  timedOut?: boolean;
  durationMs: number;
}

export const TS_LIBS_URL = './ts/ts-libs.js';
export const TS_COMPILER_URL = './ts/typescript.js';
export const PYTHON_URL = './py/skulpt.min.js';
export const PYTHON_STDLIB_URL = './py/skulpt-stdlib.js';
export const LUA_URL = './lua/fengari-web.js';
const TS_TIMEOUT_MS = 20000;
const RESULT_MAX_CHARS = 8192;

const FENCE_RE = /```([A-Za-z0-9_+-]{0,20})[ \t]*\n([\s\S]*?)```/g;

export function parseMessageSegments(text: string): MessageSegment[] {
  if (!text.includes('```')) return [{ kind: 'text', text }];
  const out: MessageSegment[] = [];
  let last = 0;
  FENCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCE_RE.exec(text)) !== null) {
    if (m.index > last) {
      out.push({ kind: 'text', text: text.slice(last, m.index) });
    }
    const lang = (m[1] ?? '').toLowerCase() || 'text';
    const code = (m[2] ?? '').replace(/\n$/, '');
    out.push({ kind: 'code', lang, code });
    last = FENCE_RE.lastIndex;
  }
  if (last < text.length) {
    out.push({ kind: 'text', text: text.slice(last) });
  }
  return out.length > 0 ? out : [{ kind: 'text', text }];
}

export function formatCodeFence(lang: string, code: string): string {
  const safeLang = lang.toLowerCase().replace(/[^a-z0-9_+-]/g, '').slice(0, 16) || 'text';
  const safeCode = code.replace(/```/g, '`\u200b``').trimEnd();
  return `\`\`\`${safeLang}\n${safeCode}\n\`\`\``;
}

export function isJsLanguage(lang: string): boolean {
  const l = lang.toLowerCase();
  return l === 'js' || l === 'javascript' || l === 'mjs';
}

export function isShellLanguage(lang: string): boolean {
  const l = lang.toLowerCase();
  return l === 'sh' || l === 'bash' || l === 'shell' || l === 'terminal' || l === 'zsh';
}

export function isTsLanguage(lang: string): boolean {
  const l = lang.toLowerCase();
  return l === 'ts' || l === 'typescript' || l === 'mts' || l === 'cts';
}

export function isJsonLanguage(lang: string): boolean {
  return lang.toLowerCase() === 'json';
}

export function isCppLanguage(lang: string): boolean {
  const l = lang.toLowerCase();
  return l === 'cpp' || l === 'c++' || l === 'cc' || l === 'cxx' || l === 'hpp' || l === 'hh' || l === 'hxx' || l === 'cplusplus';
}

export function isPythonLanguage(lang: string): boolean {
  const l = lang.toLowerCase();
  return l === 'py' || l === 'python' || l === 'python3' || l === 'pyw' || l === 'pyi';
}

export function closedSandboxLang(lang: string): ClosedSandboxLang | null {
  if (isJsLanguage(lang)) return 'js';
  if (isTsLanguage(lang)) return 'ts';
  if (isJsonLanguage(lang)) return 'json';
  if (isCppLanguage(lang)) return 'cpp';
  if (isPythonLanguage(lang)) return 'py';
  const l = lang.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(EXTRA_LANG_ALIASES, l)) return EXTRA_LANG_ALIASES[l] ?? null;
  return (EXTRA_SANDBOX_LANGS as readonly string[]).includes(l) ? (l as ExtraSandboxLang) : null;
}

export function isCompiledSandboxLanguage(lang: string): boolean {
  const kind = closedSandboxLang(lang);
  return kind !== null && COMPILED_SANDBOX_LANGS.has(kind);
}

export function isRunnableLanguage(lang: string): boolean {
  return closedSandboxLang(lang) !== null || isShellLanguage(lang);
}

const NO_STDIN_LANGS = new Set<string>(['markdown', 'css', 'html', 'yaml', 'toml']);

export function sandboxAcceptsStdin(lang: string): boolean {
  const kind = closedSandboxLang(lang);
  if (kind === null) return false;
  if (kind === 'cpp') return true;
  return (EXTRA_SANDBOX_LANGS as readonly string[]).includes(kind) && !NO_STDIN_LANGS.has(kind);
}

export function sandboxHeadline(res: SandboxResult, lang: string): string {
  if (res.timedOut) return 'Tempo scaduto';
  if (isJsonLanguage(lang)) return res.ok ? 'JSON valido' : 'JSON non valido';
  const kind = closedSandboxLang(lang);
  if (kind === 'yaml' || kind === 'toml') {
    const label = kind === 'yaml' ? 'YAML' : 'TOML';
    return res.ok ? `${label} valido` : `${label} non valido`;
  }
  if (kind !== null && INTERPRETED_SANDBOX_LANGS.has(kind)) {
    if (res.ok) return 'Esecuzione riuscita';
    return res.phase === 'compile' ? 'Errore di sintassi' : 'Errore in esecuzione';
  }
  if (res.phase === 'compile') {
    if (isPythonLanguage(lang)) return res.ok ? 'Esecuzione riuscita' : 'Errore di sintassi';
    return res.ok ? 'Compilazione riuscita' : 'Errore di compilazione';
  }
  if (res.phase === 'run') return res.ok ? 'Risultato sandbox' : 'Errore in esecuzione';
  return res.ok ? 'Risultato sandbox' : 'Errore sandbox';
}

export type SandboxInputKind = 'token' | 'line' | 'prompt';

export interface SandboxRunOptions {
  onInput?: (kind: SandboxInputKind, prompt: string) => Promise<string | null>;
  onProgress?: (lines: SandboxLine[]) => void;
}

export function runClosedCodeSandbox(code: string, lang: string, stdin = '', options: SandboxRunOptions = {}): Promise<SandboxResult> {
  if (closedSandboxLang(lang) === null && isShellLanguage(lang)) return Promise.resolve(runClosedShellSandbox(code));
  return runClosedJsSandbox(code, 2000, lang, stdin, options);
}

function randomToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function readLines(raw: unknown): SandboxLine[] {
  const rawLines = Array.isArray(raw) ? raw : [];
  return rawLines.slice(0, 200).map((entry) => {
    const rec = entry as Record<string, unknown>;
    const lvl = rec?.level;
    const level: SandboxLine['level'] = lvl === 'info' || lvl === 'warn' || lvl === 'error' ? lvl : 'log';
    return { level, text: typeof rec?.text === 'string' ? rec.text.slice(0, 1024) : '' };
  });
}

export function runClosedJsSandbox(code: string, timeoutMs = 2000, lang = 'js', stdin = '', options: SandboxRunOptions = {}): Promise<SandboxResult> {
  const started = performance.now();
  const kind: ClosedSandboxLang = closedSandboxLang(lang) ?? 'js';
  const limit = kind === 'js' || kind === 'json' ? timeoutMs : Math.max(timeoutMs, TS_TIMEOUT_MS);
  const input = String(stdin ?? '').slice(0, 4000);
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve({ ok: false, lines: [], result: null, error: 'Sandbox non disponibile in questo ambiente.', durationMs: 0 });
      return;
    }

    const token = randomToken();
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.src = './terminal-sandbox.html';

    let settled = false;
    let sent = false;
    let timer: number | null = null;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      if (timer !== null) clearTimeout(timer);
      timer = null;
      iframe.remove();
    };

    const finish = (res: Omit<SandboxResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ...res, durationMs: Math.max(1, Math.round(performance.now() - started)) });
    };

    const armTimer = () => {
      if (timer !== null) clearTimeout(timer);
      timer = window.setTimeout(() => {
        finish({
          ok: false,
          lines: [],
          result: null,
          error: `Esecuzione interrotta dopo ${limit}ms (loop infinito o tempo scaduto).`,
          timedOut: true,
        });
      }, limit);
    };

    const reply = (value: string | null) => {
      if (settled) return;
      if (value === null) iframe.contentWindow?.postMessage({ token, inputCancel: true }, '*');
      else iframe.contentWindow?.postMessage({ token, inputValue: String(value).slice(0, 4000) }, '*');
      armTimer();
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframe.contentWindow) return;
      if (ev.origin !== 'null') return;
      const data = ev.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;

      if (data.ready === true && !sent) {
        sent = true;
        iframe.contentWindow?.postMessage(
          {
            token,
            code,
            lang: kind,
            libsUrl: TS_LIBS_URL,
            compilerUrl: TS_COMPILER_URL,
            pythonUrl: PYTHON_URL,
            pythonStdlibUrl: PYTHON_STDLIB_URL,
            luaUrl: LUA_URL,
            stdin: input,
          },
          '*',
        );
        armTimer();
        return;
      }

      if (data.token !== token) return;

      if (data.progress === true && data.ok === undefined) {
        try {
          options.onProgress?.(readLines(data.lines));
        } catch {
        }
        return;
      }

      if (typeof data.inputRequest === 'string') {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (!options.onInput) {
          reply(null);
          return;
        }
        const askKind: SandboxInputKind =
          data.inputRequest === 'line' ? 'line' : data.inputRequest === 'prompt' ? 'prompt' : 'token';
        const askPrompt = typeof data.inputPrompt === 'string' ? data.inputPrompt.slice(0, 200) : '';
        let answer: Promise<string | null>;
        try {
          answer = Promise.resolve(options.onInput(askKind, askPrompt));
        } catch {
          answer = Promise.resolve(null);
        }
        void answer.then(
          (value) => reply(typeof value === 'string' ? value : null),
          () => reply(null),
        );
        return;
      }

      const lines = readLines(data.lines);
      const phase = data.phase === 'compile' || data.phase === 'run' ? data.phase : undefined;
      finish({
        ok: data.ok === true,
        lines,
        result: typeof data.result === 'string' ? data.result.slice(0, RESULT_MAX_CHARS) : null,
        error: typeof data.error === 'string' ? data.error.slice(0, 1024) : null,
        ...(phase ? { phase } : {}),
      });
    };

    window.addEventListener('message', onMessage);
    document.body.appendChild(iframe);
    armTimer();
  });
}

const VIRTUAL_FS: Record<string, string> = {
  'README.txt': 'AnonymX Closed Virtual Terminal\nNo network, no host filesystem, no OS access.\n',
  'sandbox.info': 'isolation=strict\nnetwork=none\nhost_fs=blocked\n',
};

export function runClosedShellSandbox(script: string): SandboxResult {
  const started = performance.now();
  const lines: SandboxLine[] = [];
  const rawLines = script.split('\n').slice(0, 60);

  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    lines.push({ level: 'info', text: `$ ${line}` });

    if (/[`|;&<>]|\$\(/.test(line)) {
      lines.push({ level: 'warn', text: 'sandbox: shell operators (|, ;, &&, >, $()) are disabled in closed mode.' });
      continue;
    }

    const parts = line.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
    const cmd = (parts[0] ?? '').toLowerCase();
    const args = parts.slice(1).map((a) => a.replace(/^(['"])(.*)\1$/, '$2'));

    switch (cmd) {
      case 'help':
        lines.push({ level: 'log', text: 'Closed virtual commands: help, echo, pwd, ls, cat, whoami, uname, date, env' });
        break;
      case 'echo':
        lines.push({ level: 'log', text: args.join(' ') });
        break;
      case 'pwd':
        lines.push({ level: 'log', text: '/sandbox/virtual' });
        break;
      case 'ls':
        lines.push({ level: 'log', text: Object.keys(VIRTUAL_FS).join('  ') });
        break;
      case 'cat': {
        const target = args[0] ?? '';
        if (Object.prototype.hasOwnProperty.call(VIRTUAL_FS, target)) {
          lines.push({ level: 'log', text: VIRTUAL_FS[target]!.trimEnd() });
        } else {
          lines.push({ level: 'error', text: `cat: ${target || '(missing)'}: No such virtual file` });
        }
        break;
      }
      case 'whoami':
        lines.push({ level: 'log', text: 'sandbox-user' });
        break;
      case 'uname':
        lines.push({ level: 'log', text: 'AnonymX-Closed-Sandbox 1.0 (isolated)' });
        break;
      case 'date':
        lines.push({ level: 'log', text: new Date().toISOString() });
        break;
      case 'env':
        lines.push({ level: 'log', text: 'SANDBOX=closed\nNETWORK=disabled\nHOST_ACCESS=none' });
        break;
      default:
        lines.push({ level: 'error', text: `sandbox: '${cmd}' is blocked in closed terminal (no OS execution).` });
        break;
    }
  }

  return {
    ok: true,
    lines,
    result: null,
    error: null,
    durationMs: Math.max(1, Math.round(performance.now() - started)),
  };
}
