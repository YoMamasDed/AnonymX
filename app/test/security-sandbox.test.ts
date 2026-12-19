import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { CONTENT_SECURITY_POLICY, TERMINAL_SANDBOX_CSP } from '../csp';
import { isSafeReactionKey, parseGroupPacket } from '../src/domain/groups';
import {
  closedSandboxLang,
  formatCodeFence,
  isPythonLanguage,
  isRunnableLanguage,
  parseMessageSegments,
  PYTHON_STDLIB_URL,
  PYTHON_URL,
  runClosedShellSandbox,
  sandboxHeadline,
  TS_COMPILER_URL,
  TS_LIBS_URL,
  type SandboxResult,
} from '../src/ui/sandbox';

describe('hardening sicurezza e sandbox chiusa', () => {
  it('blocca chiavi prototipo (prototype pollution / crash DoS) nelle reazioni di gruppo', () => {
    for (const bad of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(isSafeReactionKey(bad)).toBe(false);
      const parsed = parseGroupPacket({
        op: 'react',
        gid: 'grp_12345678',
        cid: 'ch_12345678',
        id: 'msg_12345678',
        emoji: bad,
        on: true,
      });
      expect(parsed).toBeNull();
    }
    expect(isSafeReactionKey('🔥')).toBe(true);
  });

  it('rimuove caratteri bidirezionali RLO dai pacchetti di gruppo (anti-spoofing)', () => {
    const rlo = '\u202E';
    const pkt = parseGroupPacket({
      op: 'msg',
      gid: 'grp_12345678',
      cid: 'ch_12345678',
      id: 'msg_12345678',
      ts: Date.now(),
      kind: 'text',
      text: 'ok',
      replyTo: { id: 'msg_00000001', authorName: `Alice${rlo}txt`, text: `test${rlo}fake` },
    });
    expect(pkt).not.toBeNull();
    if (pkt && pkt.op === 'msg') {
      expect(pkt.replyTo?.authorName).toBe('Alicetxt');
      expect(pkt.replyTo?.text).toBe('testfake');
    }
  });

  it('CSP pagina principale senza unsafe-inline/unsafe-eval e sandbox terminale senza rete', () => {
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-inline');
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval');
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self'");

    expect(TERMINAL_SANDBOX_CSP).toContain("connect-src 'none'");
    expect(TERMINAL_SANDBOX_CSP).toContain("img-src 'none'");
    expect(TERMINAL_SANDBOX_CSP).toContain("frame-src 'none'");
    expect(TERMINAL_SANDBOX_CSP).toContain("worker-src 'none'");
    expect(TERMINAL_SANDBOX_CSP).toContain("object-src 'none'");
  });

  it('parser e formatter di blocchi codice gestiscono correttamente i backtick', () => {
    const fenced = formatCodeFence('js', 'console.log("```");\nreturn 42;');
    const segs = parseMessageSegments(`Ecco lo snippet:\n${fenced}\nFine.`);
    expect(segs).toHaveLength(3);
    expect(segs[0]).toEqual({ kind: 'text', text: 'Ecco lo snippet:\n' });
    expect(segs[1]?.kind).toBe('code');
    if (segs[1]?.kind === 'code') {
      expect(segs[1].lang).toBe('js');
      expect(segs[1].code).toContain('return 42;');
    }
  });

  it('JavaScript, TypeScript, C++, Python e JSON usano la sandbox isolata; Shell resta la mini-shell virtuale', () => {
    expect(closedSandboxLang('js')).toBe('js');
    expect(closedSandboxLang('javascript')).toBe('js');
    expect(closedSandboxLang('ts')).toBe('ts');
    expect(closedSandboxLang('TypeScript')).toBe('ts');
    expect(closedSandboxLang('json')).toBe('json');
    expect(closedSandboxLang('cpp')).toBe('cpp');
    expect(closedSandboxLang('c++')).toBe('cpp');
    expect(closedSandboxLang('CXX')).toBe('cpp');
    expect(closedSandboxLang('hpp')).toBe('cpp');
    expect(closedSandboxLang('python')).toBe('py');
    expect(closedSandboxLang('py')).toBe('py');
    expect(closedSandboxLang('Python3')).toBe('py');
    expect(isPythonLanguage('python')).toBe(true);
    expect(isPythonLanguage('c')).toBe(false);
    expect(closedSandboxLang('bash')).toBeNull();
    for (const lang of ['js', 'ts', 'typescript', 'json', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'hh', 'py', 'python', 'python3', 'sh', 'bash']) {
      expect(isRunnableLanguage(lang)).toBe(true);
    }
    for (const lang of ['java', 'rust', 'text', 'html', 'c']) expect(isRunnableLanguage(lang)).toBe(false);
    expect(sandboxHeadline({ lines: [], durationMs: 5, ok: false, result: null, error: 'x', phase: 'compile' }, 'cpp')).toBe(
      'Errore di compilazione',
    );
    expect(TS_LIBS_URL).toBe('./ts/ts-libs.js');
    expect(TS_COMPILER_URL).toBe('./ts/typescript.js');
    expect(PYTHON_URL).toBe('./py/skulpt.min.js');
    expect(PYTHON_STDLIB_URL).toBe('./py/skulpt-stdlib.js');
    const pyBase: Omit<SandboxResult, 'ok' | 'phase' | 'error' | 'result'> = { lines: [], durationMs: 9 };
    expect(sandboxHeadline({ ...pyBase, ok: false, result: null, error: 'x', phase: 'compile' }, 'python')).toBe('Errore di sintassi');
    expect(sandboxHeadline({ ...pyBase, ok: true, result: null, error: null, phase: 'run' }, 'python')).toBe('Risultato sandbox');
    expect(sandboxHeadline({ ...pyBase, ok: false, result: null, error: 'x', phase: 'run' }, 'py')).toBe('Errore in esecuzione');

    const base: Omit<SandboxResult, 'ok' | 'phase' | 'error' | 'result'> = { lines: [], durationMs: 12 };
    expect(sandboxHeadline({ ...base, ok: true, result: '1', error: null, phase: 'run' }, 'ts')).toBe('Risultato sandbox');
    expect(sandboxHeadline({ ...base, ok: false, result: null, error: 'x', phase: 'compile' }, 'ts')).toBe(
      'Errore di compilazione',
    );
    expect(sandboxHeadline({ ...base, ok: true, result: '{}', error: null, phase: 'compile' }, 'json')).toBe('JSON valido');
    expect(sandboxHeadline({ ...base, ok: false, result: null, error: 'x', phase: 'compile' }, 'json')).toBe(
      'JSON non valido',
    );
    expect(sandboxHeadline({ ...base, ok: false, result: null, error: 'x', timedOut: true }, 'js')).toBe('Tempo scaduto');
  });

  it('la sandbox terminale pubblicata non contiene eval diretto e usa il compilatore caricato da file locali', async () => {
    const html = await readFile(fileURLToPath(new URL('../public/terminal-sandbox.html', import.meta.url)), 'utf8');
    const js = await readFile(fileURLToPath(new URL('../public/terminal-sandbox.js', import.meta.url)), 'utf8');
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("script-src 'self' 'unsafe-eval'");
    expect(html).toContain('<script src="./terminal-sandbox.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(js).not.toMatch(/[^.\w]eval\s*\(/);
    expect(js).not.toMatch(/https?:\/\//);
    expect(js).toContain('__ANONYMX_TS_LIBS__');
    expect(js).toContain('createProgram');
    expect(js).toContain('importMainWithBody');
    expect(js).not.toMatch(/https?:\/\//);
  });

  it('la mini-shell virtuale chiusa blocca comandi OS e operatori shell pericolosi', () => {
    const res = runClosedShellSandbox([
      'pwd',
      'whoami',
      'echo ciao sandbox',
      'rm -rf /',
      'curl https://evil.example',
      'echo ok && cat /etc/passwd',
      'cat /etc/passwd',
    ].join('\n'));

    expect(res.ok).toBe(true);
    const joined = res.lines.map((l) => l.text).join('\n');
    expect(joined).toContain('/sandbox/virtual');
    expect(joined).toContain('sandbox-user');
    expect(joined).toContain('ciao sandbox');
    expect(joined).toContain("'rm' is blocked");
    expect(joined).toContain("'curl' is blocked");
    expect(joined).toContain('shell operators');
    expect(joined).toContain('No such virtual file');
  });
});
