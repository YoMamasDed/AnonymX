/**
 * Il Caddyfile ripete (come intestazioni HTTP) le due CSP definite in csp.ts. Se divergono, l'app pubblicata ha regole
 * diverse da quelle provate in sviluppo e nei test E2E: peggio, il Worker dei plugin potrebbe perdere `connect-src 'none'`.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CONTENT_SECURITY_POLICY, PLUGIN_WORKER_CSP, PLUGIN_WORKER_FILE } from '../csp';

const caddyfile = readFileSync(fileURLToPath(new URL('../../deploy/Caddyfile', import.meta.url)), 'utf8');
const withoutComments = caddyfile
  .split('\n')
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n');

/** Il contenuto di ogni `header Content-Security-Policy "..."`, nell'ordine in cui compare. */
const cspHeaders = [...withoutComments.matchAll(/header Content-Security-Policy "([^"]+)"/g)].map((m) => m[1]!);

/** Il blocco `handle <matcher> { ... }` (parentesi graffe bilanciate). */
function handleBlock(matcher: string): string {
  const start = withoutComments.indexOf(`handle ${matcher} {`);
  if (start < 0) throw new Error(`handle ${matcher} non trovato`);
  let depth = 0;
  for (let i = withoutComments.indexOf('{', start); i < withoutComments.length; i++) {
    const c = withoutComments[i];
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return withoutComments.slice(start, i + 1);
  }
  throw new Error('blocco non chiuso');
}

describe('deploy/Caddyfile e app/csp.ts', () => {
  it('la CSP del Worker dei plugin è identica, parola per parola', () => {
    expect(handleBlock(`/${PLUGIN_WORKER_FILE}`)).toContain(`header Content-Security-Policy "${PLUGIN_WORKER_CSP}"`);
  });

  it('la CSP della pagina è identica, con in più frame-ancestors (che in un <meta> non funziona)', () => {
    const page = cspHeaders.find((h) => h.includes("script-src 'self'"));
    expect(page).toBe(`${CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`);
  });

  it('ci sono esattamente due CSP, ciascuna su un percorso diverso (due intestazioni sullo stesso file si sommano restringendosi)', () => {
    expect(cspHeaders).toHaveLength(2);
    expect(handleBlock('/ws')).not.toContain('Content-Security-Policy');
    // Il blocco generale non serve il file del Worker: ci pensa il blocco dedicato, prima nell'ordine.
    expect(withoutComments.indexOf(`handle /${PLUGIN_WORKER_FILE}`)).toBeLessThan(withoutComments.lastIndexOf('handle {'));
  });

  it('solo il Worker può compilare WebAssembly, e solo il Worker è senza rete', () => {
    expect(PLUGIN_WORKER_CSP).toContain("'wasm-unsafe-eval'");
    expect(PLUGIN_WORKER_CSP).toContain("connect-src 'none'");
    expect(CONTENT_SECURITY_POLICY).not.toContain('wasm-unsafe-eval');
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-inline'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'");
  });

  it('il service worker non finisce mai in cache e i file con impronta sono immutabili', () => {
    expect(withoutComments).toMatch(/@hashed path \/assets\/\*/);
    expect(withoutComments).toMatch(/header @hashed Cache-Control "public, max-age=31536000, immutable"/);
    expect(withoutComments).toMatch(/@fresh not path \/assets\/\*/);
    expect(withoutComments).toMatch(/header @fresh Cache-Control "no-cache"/);
  });

  it('il microfono è consentito alla sola pagina; fotocamera, posizione e altro restano spenti', () => {
    expect(withoutComments).toContain('microphone=(self)');
    for (const feature of ['camera', 'geolocation', 'payment', 'usb']) expect(withoutComments).toContain(`${feature}=()`);
  });
});
