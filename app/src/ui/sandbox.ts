/**
 * Parser per blocchi codice/terminale e runner per la sandbox chiusa.
 *
 * La sandbox JavaScript gira in un `<iframe sandbox="allow-scripts">` (origin opaco `null`,
 * nessun accesso a DOM padre, localStorage, IndexedDB, chiavi, cookie o rete) con CSP HTTP
 * dedicata `connect-src 'none'`, nonce crittografico monouso e timeout rigido anti-freeze.
 *
 * La sandbox shell (`bash`/`sh`/`terminal`) è un interprete virtuale 100% in memoria
 * senza alcun accesso al sistema operativo reale.
 */

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; lang: string; code: string };

export interface SandboxLine {
  level: 'log' | 'info' | 'warn' | 'error';
  text: string;
}

export interface SandboxResult {
  ok: boolean;
  lines: SandboxLine[];
  result: string | null;
  error: string | null;
  timedOut?: boolean;
  durationMs: number;
}

const FENCE_RE = /```([A-Za-z0-9_+-]{0,20})[ \t]*\n([\s\S]*?)```/g;

/** Divide un messaggio in testo normale e blocchi di codice ```lang ... ```. */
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
  // Evita che il codice chiuda prematuramente il blocco.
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

export function isRunnableLanguage(lang: string): boolean {
  return isJsLanguage(lang) || isShellLanguage(lang);
}

function randomToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Esegue codice JavaScript in un iframe sandboxato completamente chiuso
 * (`sandbox="allow-scripts"`, senza `allow-same-origin`, senza rete, timeout rigido).
 */
export function runClosedJsSandbox(code: string, timeoutMs = 2000): Promise<SandboxResult> {
  const started = performance.now();
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve({ ok: false, lines: [], result: null, error: 'Browser sandbox unavailable.', durationMs: 0 });
      return;
    }

    const token = randomToken();
    const iframe = document.createElement('iframe');
    // MAI allow-same-origin, MAI allow-top-navigation, MAI allow-popups, MAI allow-forms.
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.src = './terminal-sandbox.html';

    let settled = false;
    let sent = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      iframe.remove();
    };

    const finish = (res: Omit<SandboxResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ...res, durationMs: Math.max(1, Math.round(performance.now() - started)) });
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframe.contentWindow) return;
      // L'iframe sandboxato senza allow-same-origin ha sempre origin opaco "null".
      if (ev.origin !== 'null') return;
      const data = ev.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;

      if (data.ready === true && !sent) {
        sent = true;
        iframe.contentWindow?.postMessage({ token, code }, '*');
        return;
      }

      if (data.token !== token) return;
      const rawLines = Array.isArray(data.lines) ? data.lines : [];
      const lines: SandboxLine[] = rawLines.slice(0, 200).map((entry) => {
        const rec = entry as Record<string, unknown>;
        const lvl = rec?.level;
        const level: SandboxLine['level'] =
          lvl === 'info' || lvl === 'warn' || lvl === 'error' ? lvl : 'log';
        return { level, text: typeof rec?.text === 'string' ? rec.text.slice(0, 1024) : '' };
      });
      finish({
        ok: data.ok === true,
        lines,
        result: typeof data.result === 'string' ? data.result.slice(0, 2048) : null,
        error: typeof data.error === 'string' ? data.error.slice(0, 1024) : null,
      });
    };

    const timer = window.setTimeout(() => {
      finish({
        ok: false,
        lines: [],
        result: null,
        error: `Execution stopped after ${timeoutMs}ms (infinite loop or timeout protection).`,
        timedOut: true,
      });
    }, timeoutMs);

    window.addEventListener('message', onMessage);
    document.body.appendChild(iframe);
  });
}

const VIRTUAL_FS: Record<string, string> = {
  'README.txt': 'AnonymX Closed Virtual Terminal\nNo network, no host filesystem, no OS access.\n',
  'sandbox.info': 'isolation=strict\nnetwork=none\nhost_fs=blocked\n',
};

/**
 * Mini-shell virtuale 100% chiusa in memoria per snippet `bash`/`sh`/`terminal`.
 * Non tocca MAI il sistema operativo, la rete o i file del dispositivo.
 */
export function runClosedShellSandbox(script: string): SandboxResult {
  const started = performance.now();
  const lines: SandboxLine[] = [];
  const rawLines = script.split('\n').slice(0, 60);

  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    lines.push({ level: 'info', text: `$ ${line}` });

    // Blocca pipe/redirect/subshell pericolosi o non supportati nella mini-shell chiusa.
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
