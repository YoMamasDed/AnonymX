import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConfigError, loadConfig } from '../src/config.js';

const dev = (extra: Record<string, string> = {}): NodeJS.ProcessEnv =>
  ({ NODE_ENV: 'development', ...extra }) as NodeJS.ProcessEnv;
const prod = (extra: Record<string, string> = {}): NodeJS.ProcessEnv =>
  ({ NODE_ENV: 'production', ...extra }) as NodeJS.ProcessEnv;

describe('configurazione', () => {
  it('ha default prudenti: bind su loopback, nessun proxy fidato', () => {
    const c = loadConfig(dev());
    assert.equal(c.host, '127.0.0.1');
    assert.equal(c.trustProxy, false);
    assert.equal(c.audience, null);
    assert.deepEqual(c.allowedOrigins, []);
  });

  it('in produzione l\'audience è obbligatoria', () => {
    assert.throws(() => loadConfig(prod()), ConfigError);
  });

  it('in produzione l\'audience deve essere wss', () => {
    assert.throws(() => loadConfig(prod({ ANONYMX_AUDIENCE: 'ws://signal.example.com' })), ConfigError);
    const ok = loadConfig(prod({ ANONYMX_AUDIENCE: 'wss://signal.example.com' }));
    assert.equal(ok.audience, 'wss://signal.example.com');
  });

  it('rifiuta un\'audience non normalizzata, indicando quella giusta', () => {
    assert.throws(
      () => loadConfig(dev({ ANONYMX_AUDIENCE: 'wss://signal.example.com/ws' })),
      /wss:\/\/signal\.example\.com/,
    );
    assert.throws(() => loadConfig(dev({ ANONYMX_AUDIENCE: 'wss://Signal.Example.com' })), ConfigError);
    assert.throws(() => loadConfig(dev({ ANONYMX_AUDIENCE: 'https://signal.example.com' })), ConfigError);
    assert.throws(() => loadConfig(dev({ ANONYMX_AUDIENCE: 'non un url' })), ConfigError);
  });

  it('tollera lo slash finale nell\'audience', () => {
    const c = loadConfig(dev({ ANONYMX_AUDIENCE: 'wss://signal.example.com/' }));
    assert.equal(c.audience, 'wss://signal.example.com');
  });

  it('valida il segreto TURN', () => {
    assert.throws(() => loadConfig(dev({ ANONYMX_TURN_SECRET: 'corto' })), ConfigError);
    assert.throws(
      () => loadConfig(dev({ ANONYMX_TURN_SECRET: 'x'.repeat(40) })),
      /ANONYMX_TURN_URIS/,
    );
    const c = loadConfig(
      dev({ ANONYMX_TURN_SECRET: 'x'.repeat(40), ANONYMX_TURN_URIS: 'turn:a:3478, turns:b:5349' }),
    );
    assert.deepEqual(c.turnUris, ['turn:a:3478', 'turns:b:5349']);
  });

  it('richiede payload < frame', () => {
    assert.throws(
      () => loadConfig(dev({ ANONYMX_MAX_PAYLOAD_BYTES: '2000', ANONYMX_MAX_FRAME_BYTES: '1000' })),
      ConfigError,
    );
  });

  it('rifiuta valori numerici o booleani malformati', () => {
    assert.throws(() => loadConfig(dev({ ANONYMX_PORT: 'otto' })), ConfigError);
    assert.throws(() => loadConfig(dev({ ANONYMX_PORT: '-1' })), ConfigError);
    assert.throws(() => loadConfig(dev({ ANONYMX_TRUST_PROXY: 'forse' })), ConfigError);
    assert.throws(() => loadConfig(dev({ ANONYMX_MAX_CONN_PER_ORIGIN: '0' })), ConfigError);
  });

  it('legge allowlist degli Origin e trustProxy', () => {
    const c = loadConfig(
      dev({
        ANONYMX_TRUST_PROXY: 'true',
        ANONYMX_ALLOWED_ORIGINS: 'https://a.example, https://b.example',
      }),
    );
    assert.equal(c.trustProxy, true);
    assert.deepEqual(c.allowedOrigins, ['https://a.example', 'https://b.example']);
  });
});
