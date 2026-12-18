/**
 * La configurazione di produzione (deploy/) è codice: se un valore dell'esempio non passa la validazione del server,
 * o se Caddy, coturn e systemd si contraddicono, chi segue la guida si ritrova un servizio che non parte o che
 * perde protezioni in silenzio. Questi test lo scoprono prima.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';

const DEPLOY = fileURLToPath(new URL('../../../deploy/', import.meta.url));
const read = (name: string): string => readFileSync(DEPLOY + name, 'utf8');

/** Come lo legge systemd: KEY=VALUE per riga, commenti con # a inizio riga, nessuna virgoletta. */
function parseEnvFile(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '' || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    assert.ok(eq > 0, `riga non valida nel file d'ambiente: ${t}`);
    env[t.slice(0, eq)] = t.slice(eq + 1);
  }
  return env;
}

const envExample = parseEnvFile(read('anonymx-signaling.env.example'));

test('l’esempio di configurazione passa la validazione del server di produzione', () => {
  const config = loadConfig(envExample);
  assert.equal(config.audience, 'wss://app.example.com');
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 8443);
  assert.equal(config.trustProxy, true);
  assert.deepEqual(config.allowedOrigins, ['https://app.example.com']);
  assert.ok(config.turnSecret && config.turnSecret.length >= 32);
  assert.equal(config.turnUris.length, 3);
  assert.ok(config.turnUris[0]!.startsWith('stun:'));
  assert.ok(config.turnUris[1]!.startsWith('turn:'));
  assert.ok(config.turnUris[2]!.startsWith('turns:'));
});

test('ogni variabile dell’esempio (anche commentata) esiste davvero nella configurazione', () => {
  const text = read('anonymx-signaling.env.example');
  const names = new Set([...text.matchAll(/^#?\s*(ANONYMX_[A-Z_]+)=/gm)].map((m) => m[1]!));
  const source = ['config.ts', 'index.ts'].map((f) => readFileSync(fileURLToPath(new URL(`../../src/${f}`, import.meta.url)), 'utf8')).join('\n');
  const inCode = new Set([...source.matchAll(/\bANONYMX_[A-Z_]+\b/g)].map((m) => m[0]));
  for (const name of names) assert.ok(inCode.has(name), `${name} è nell’esempio ma non nel codice`);
  // E viceversa: nessuna variabile del codice resta senza documentazione nell'esempio.
  for (const name of inCode) assert.ok(names.has(name), `${name} è nel codice ma non nell’esempio`);
});

test('senza i valori obbligatori il server si rifiuta di partire (e l’esempio non li dà per scontati)', () => {
  const { ANONYMX_AUDIENCE: _a, ...senzaAudience } = envExample;
  assert.throws(() => loadConfig(senzaAudience), /ANONYMX_AUDIENCE/);
  assert.throws(() => loadConfig({ ...envExample, ANONYMX_AUDIENCE: 'ws://app.example.com' }), /wss/);
});

test('il segreto TURN dell’esempio è lo stesso segnaposto di coturn: vanno cambiati insieme', () => {
  const coturn = read('coturn.conf');
  const secret = /^static-auth-secret=(.+)$/m.exec(coturn)?.[1];
  assert.equal(secret, envExample.ANONYMX_TURN_SECRET);
});

test('coturn: credenziali a tempo, nessun log, nessun accesso a reti private', () => {
  const conf = read('coturn.conf');
  const active = conf
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
  const has = (line: string): boolean => active.includes(line);

  assert.ok(has('use-auth-secret'));
  assert.ok(!has('lt-cred-mech'), 'lt-cred-mech con use-auth-secret fa rifiutare le credenziali a tempo');
  assert.ok(has('no-stdout-log'));
  assert.ok(has('log-file=/dev/null'));
  assert.ok(has('no-cli'));
  assert.ok(has('no-tcp-relay'));
  assert.ok(has('no-multicast-peers'));
  // Il relay non deve poter raggiungere loopback, LAN e metadata del cloud.
  for (const range of ['127.0.0.0-127.255.255.255', '10.0.0.0-10.255.255.255', '172.16.0.0-172.31.255.255', '192.168.0.0-192.168.255.255', '169.254.0.0-169.254.255.255']) {
    assert.ok(has(`denied-peer-ip=${range}`), `manca il divieto verso ${range}`);
  }
  // Le porte del firewall documentate nella guida sono quelle della configurazione.
  assert.ok(has('listening-port=3478'));
  assert.ok(has('tls-listening-port=5349'));
  assert.ok(has('min-port=49160'));
  assert.ok(has('max-port=49999'));
  const uris = envExample.ANONYMX_TURN_URIS!;
  assert.ok(uris.includes(':3478'));
  assert.ok(uris.includes(':5349'));
});

test('Caddy: nessun log, nessuna API, il WebSocket va dove ascolta il server', () => {
  const caddy = read('Caddyfile');
  const noComments = caddy
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');
  assert.match(noComments, /admin off/);
  assert.match(noComments, /log \{\s*output discard\s*\}/);
  // Una sola direttiva `log`: quella globale. Un `log` dentro il sito scriverebbe gli accessi (con gli IP).
  assert.equal([...noComments.matchAll(/^\s*log\b/gm)].length, 1);
  assert.match(noComments, new RegExp(`reverse_proxy ${envExample.ANONYMX_HOST!.replace(/\./g, '\\.')}:${envExample.ANONYMX_PORT}`));
  // L'origine consentita e l'audience coincidono con il dominio del sito.
  const site = /^([a-z0-9.-]+) \{$/m.exec(noComments)?.[1];
  assert.equal(`https://${site}`, envExample.ANONYMX_ALLOWED_ORIGINS);
  assert.equal(`wss://${site}`, envExample.ANONYMX_AUDIENCE);
});

test('systemd: nessun disco, nessuna rete in uscita, nessun log, nessun privilegio', () => {
  const unit = read('anonymx-signaling.service');
  const directives = new Map<string, string[]>();
  for (const line of unit.split('\n')) {
    const t = line.trim();
    if (t === '' || t.startsWith('#') || t.startsWith('[')) continue;
    const eq = t.indexOf('=');
    const key = t.slice(0, eq);
    directives.set(key, [...(directives.get(key) ?? []), t.slice(eq + 1)]);
  }
  const one = (k: string): string | undefined => directives.get(k)?.[0];

  assert.equal(one('StandardOutput'), 'null');
  assert.equal(one('StandardError'), 'null');
  assert.equal(one('LimitCORE'), '0');
  assert.equal(one('MemorySwapMax'), '0');
  assert.equal(one('DynamicUser'), 'yes');
  assert.equal(one('NoNewPrivileges'), 'yes');
  assert.equal(one('ProtectSystem'), 'strict');
  assert.equal(one('PrivateTmp'), 'yes');
  assert.equal(one('CapabilityBoundingSet'), '');
  assert.equal(one('IPAddressDeny'), 'any');
  assert.equal(one('IPAddressAllow'), 'localhost');
  // V8 ha bisogno di memoria scrivibile ed eseguibile: questa opzione impedirebbe a Node di partire.
  assert.ok(!directives.has('MemoryDenyWriteExecute'));
  // Il comando di avvio è quello di `npm start`.
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as { scripts: { start: string } };
  assert.equal(pkg.scripts.start, 'node dist/src/index.js');
  assert.ok(one('ExecStart')?.endsWith('node dist/src/index.js'));
  assert.equal(one('EnvironmentFile'), '/etc/anonymx/signaling.env');
});
