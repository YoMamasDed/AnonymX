import { describe, expect, it } from 'vitest';

import { CONTENT_SECURITY_POLICY, TERMINAL_SANDBOX_CSP } from '../csp';
import { isSafeReactionKey, parseGroupPacket } from '../src/domain/groups';
import { formatCodeFence, parseMessageSegments, runClosedShellSandbox } from '../src/ui/sandbox';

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
