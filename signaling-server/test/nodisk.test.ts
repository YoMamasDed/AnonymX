/**
 * Verifica della policy Zero-Log.
 *
 * "Il server non scrive nulla su disco" è la promessa centrale di AnonymX, ed è
 * anche la più facile da rompere per sbaglio: basta un `console.log` rediretto
 * su file, una dipendenza che apre una cache, un middleware di metriche.
 *
 * Cosa questi test garantiscono davvero:
 *  ✅ Il codice in `src/` non importa `fs` in nessuna forma.
 *  ✅ Nessuna funzione di scrittura di `fs` viene chiamata durante una sessione.
 *  ✅ Nessun file nuovo compare nella working directory o in /tmp.
 *  ✅ Il logger redige IP e identificatori prima dell'output.
 *
 * Cosa NON garantiscono:
 *  ❌ Che il sistema operativo non finisca in swap la memoria del processo.
 *  ❌ Che l'operatore non rediriga stderr su un file.
 *  ❌ Che il reverse proxy davanti al server non tenga un access log.
 * I primi due si affrontano in deploy (swap disabilitato, journald senza
 * storage persistente); il terzo va verificato sulla configurazione del proxy.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createLogger, redact } from '../src/logger.js';
import { startServer, TestClient } from './helpers.js';

const SRC_DIR = fileURLToPath(new URL('../../src/', import.meta.url));

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('zero-log: analisi statica del sorgente', () => {
  it('nessun modulo in src/ importa fs', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(SRC_DIR)) {
      if (!file.endsWith('.ts')) continue;
      const code = stripComments(readFileSync(path.join(SRC_DIR, file), 'utf8'));
      if (/from\s+['"](?:node:)?fs(?:\/promises)?['"]|require\(\s*['"](?:node:)?fs/.test(code)) {
        offenders.push(file);
      }
    }
    assert.deepEqual(offenders, [], `moduli che importano fs: ${offenders.join(', ')}`);
  });

  it('nessun modulo in src/ usa console direttamente', () => {
    // Tutto l'output deve passare dal logger, che è l'unico punto in cui
    // avviene la redazione. Un console.log sparso la aggira.
    const offenders: string[] = [];
    for (const file of readdirSync(SRC_DIR)) {
      if (!file.endsWith('.ts')) continue;
      const code = stripComments(readFileSync(path.join(SRC_DIR, file), 'utf8'));
      if (/\bconsole\.\w+\(/.test(code)) offenders.push(file);
    }
    assert.deepEqual(offenders, [], `moduli che usano console: ${offenders.join(', ')}`);
  });

  it('nessun modulo in src/ importa child_process, net grezzo o moduli di persistenza', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(SRC_DIR)) {
      if (!file.endsWith('.ts')) continue;
      const code = stripComments(readFileSync(path.join(SRC_DIR, file), 'utf8'));
      if (/from\s+['"](?:node:)?(?:child_process|worker_threads|cluster|sqlite)['"]/.test(code)) {
        offenders.push(file);
      }
    }
    assert.deepEqual(offenders, [], offenders.join(', '));
  });
});

describe('zero-log: comportamento a runtime', () => {
  it('non chiama alcuna funzione di scrittura di fs durante una sessione completa', async () => {
    const calls: string[] = [];
    const writeApis = [
      'writeFile',
      'writeFileSync',
      'appendFile',
      'appendFileSync',
      'createWriteStream',
      'write',
      'writeSync',
      'mkdir',
      'mkdirSync',
    ] as const;

    const originals = new Map<string, unknown>();
    for (const name of writeApis) {
      const fsAny = fs as unknown as Record<string, unknown>;
      const original = fsAny[name];
      if (typeof original !== 'function') continue;
      originals.set(name, original);
      fsAny[name] = (...args: unknown[]) => {
        calls.push(name);
        return (original as (...a: unknown[]) => unknown)(...args);
      };
    }

    try {
      const srv = await startServer();
      const alice = new TestClient();
      const bob = new TestClient();
      await alice.connect(srv.port);
      await bob.connect(srv.port);
      await alice.authenticate();
      await bob.authenticate({ kind: 'guest' });
      await alice.waitFor('AUTH_OK');
      await bob.waitFor('AUTH_OK');

      alice.send({
        t: 'RELAY',
        to: bob.identity.fingerprint,
        payload: Buffer.from('contenuto').toString('base64'),
      });
      await bob.waitFor('DELIVER');

      await alice.close();
      await bob.close();
      await srv.stop();
    } finally {
      for (const [name, original] of originals) {
        (fs as unknown as Record<string, unknown>)[name] = original;
      }
    }

    assert.deepEqual(calls, [], `chiamate di scrittura rilevate: ${calls.join(', ')}`);
  });

  it('non crea file nella working directory né in /tmp', async () => {
    const cwdBefore = new Set(readdirSync(process.cwd()));
    const tmpBefore = new Set(readdirSync(os.tmpdir()));

    const srv = await startServer();
    const client = new TestClient();
    await client.connect(srv.port);
    await client.authenticate();
    await client.waitFor('AUTH_OK');
    await client.close();
    await srv.stop();

    const cwdNew = readdirSync(process.cwd()).filter((f) => !cwdBefore.has(f));
    const tmpNew = readdirSync(os.tmpdir()).filter((f) => !tmpBefore.has(f));

    assert.deepEqual(cwdNew, [], `nuovi file nella working directory: ${cwdNew.join(', ')}`);
    assert.deepEqual(tmpNew, [], `nuovi file in /tmp: ${tmpNew.join(', ')}`);
  });
});

describe('redazione dei log', () => {
  it('redige gli indirizzi IPv4, con o senza porta', () => {
    assert.equal(redact('connessione da 192.168.1.42'), 'connessione da [ip]');
    assert.equal(redact('peer 10.0.0.1:54321 chiuso'), 'peer [ip] chiuso');
  });

  it('redige gli indirizzi IPv6', () => {
    assert.ok(!redact('da 2001:0db8:85a3:0000:0000:8a2e:0370:7334').includes('2001'));
    assert.ok(!redact('da fe80::1').includes('fe80'));
  });

  it('redige fingerprint e chiavi pubbliche', () => {
    const fingerprint = 'x7Kq2mNp8vLrT3wYbZcA1dEfGhIjKlMnOpQrStUvWxY';
    const line = redact(`sessione ${fingerprint} registrata`);
    assert.ok(!line.includes(fingerprint));
    assert.ok(line.includes('[opaque]'));
  });

  it('applica la redazione anche ai campi strutturati', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', timestamps: false, sink: (l) => lines.push(l) });

    logger.info('sessione aperta', { remote: '203.0.113.7', fp: 'A'.repeat(43) });

    assert.equal(lines.length, 1);
    assert.ok(!lines[0]!.includes('203.0.113.7'));
    assert.ok(!lines[0]!.includes('A'.repeat(43)));
  });

  it('il server non registra mai un fingerprint nei propri log', async () => {
    const srv = await startServer();
    const alice = new TestClient();
    const bob = new TestClient();
    await alice.connect(srv.port);
    await bob.connect(srv.port);
    await alice.authenticate();
    await bob.authenticate();
    await alice.waitFor('AUTH_OK');
    await bob.waitFor('AUTH_OK');

    alice.send({
      t: 'RELAY',
      to: bob.identity.fingerprint,
      payload: Buffer.from('ciao').toString('base64'),
    });
    await bob.waitFor('DELIVER');

    const joined = srv.lines.join('\n');
    assert.ok(!joined.includes(alice.identity.fingerprint));
    assert.ok(!joined.includes(bob.identity.fingerprint));

    await alice.close();
    await bob.close();
    await srv.stop();
  });
});
