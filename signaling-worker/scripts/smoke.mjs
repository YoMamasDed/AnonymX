#!/usr/bin/env node
/**
 * Prova end-to-end del signaling server (Worker locale con `wrangler dev` oppure
 * deployed su workers.dev). Parla lo stesso protocollo v2 del client:
 *
 *   node scripts/smoke.mjs --url wss://anonymx-signaling.<sottodominio>.workers.dev \
 *       --origin https://yomamasded.github.io --audience wss://anonymx-signaling.<sottodominio>.workers.dev
 *
 * Passi: 426 su HTTP semplice, 403 con Origin sbagliata, HELLO → AUTH → AUTH_OK,
 * PING → PONG, RELAY → DELIVER tra due identità, AUTH_ERR BAD_AUDIENCE con
 * audience sbagliata. Esce con codice diverso da zero al primo passo fallito.
 */

import { generateKeyPairSync, sign as cryptoSign, createHash, randomBytes } from 'node:crypto';
import WebSocket from 'ws';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

const WS_URL = arg('url', 'ws://127.0.0.1:8787');
const ORIGIN = arg('origin', 'https://yomamasded.github.io');
const AUDIENCE = arg('audience', 'wss://anonymx-signaling.example.workers.dev');
const HTTP_URL = WS_URL.replace(/^ws/, 'http');

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function makeIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const raw = spki.subarray(spki.length - 32);
  return {
    raw,
    privateKey,
    fingerprint: createHash('sha256').update(raw).digest('base64url'),
  };
}

/** Blob firmato: dominio ‖ 0x00 ‖ kind ‖ acceptsGuests ‖ pub(32) ‖ challenge(32) ‖ u16be(len(aud)) ‖ aud */
function authBlob({ publicKeyRaw, challengeB64, kind, acceptsGuests, audience }) {
  const aud = Buffer.from(audience, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(aud.length, 0);
  return Buffer.concat([
    Buffer.from('ANONYMX-AUTH-v2', 'utf8'),
    Buffer.from([0x00]),
    Buffer.from([kind === 'guest' ? 0x02 : 0x01]),
    Buffer.from([acceptsGuests ? 0x01 : 0x00]),
    publicKeyRaw,
    Buffer.from(challengeB64, 'base64url'),
    len,
    aud,
  ]);
}

class Client {
  constructor(name) {
    this.name = name;
    this.identity = makeIdentity();
    this.frames = [];
    this.waiters = [];
    this.closeInfo = null;
    this.ws = null;
  }

  connect(headers = {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(WS_URL, { origin: ORIGIN, headers, handshakeTimeout: 8000 });
      this.ws = ws;
      ws.on('message', (data) => {
        const frame = JSON.parse(data.toString('utf8'));
        this.frames.push(frame);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          const w = this.waiters[i];
          if (w.predicate(frame)) {
            clearTimeout(w.timer);
            this.waiters.splice(i, 1);
            w.resolve(frame);
          }
        }
      });
      ws.on('close', (code, reason) => {
        this.closeInfo = { code, reason: reason.toString() };
      });
      ws.once('open', () => resolve(this));
      ws.once('error', (err) => reject(err));
      ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error('unexpected-response'), { status: res.statusCode })));
    });
  }

  waitFor(type, timeoutMs = 5000, extra = () => true) {
    const existing = this.frames.find((f) => f.t === type && extra(f));
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`${this.name}: timeout in attesa di ${type}; ricevuti: ${this.frames.map((f) => f.t).join(',') || 'nessuno'}`));
      }, timeoutMs);
      this.waiters.push({ predicate: (f) => f.t === type && extra(f), resolve, timer });
    });
  }

  send(frame) {
    this.ws.send(JSON.stringify(frame));
  }

  authFrame(hello, { aud = AUDIENCE, kind = 'standard', acceptsGuests = true } = {}) {
    const blob = authBlob({
      publicKeyRaw: this.identity.raw,
      challengeB64: hello.challenge,
      kind,
      acceptsGuests,
      audience: aud,
    });
    return {
      t: 'AUTH',
      fp: this.identity.fingerprint,
      pub: b64url(this.identity.raw),
      sig: b64url(cryptoSign(null, blob, this.identity.privateKey)),
      kind,
      acceptsGuests,
      aud,
    };
  }

  async authenticate(options = {}) {
    const hello = await this.waitFor('HELLO');
    this.send(this.authFrame(hello, options));
    return this.waitFor('AUTH_OK');
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // niente
    }
  }
}

const results = [];
function ok(name, detail = '') {
  results.push({ name, pass: true });
  console.log(`  ok   ${name}${detail ? ' — ' + detail : ''}`);
}
function fail(name, err) {
  results.push({ name, pass: false });
  console.log(`  FAIL ${name} — ${err instanceof Error ? err.message : String(err)}`);
}
async function step(name, fn) {
  try {
    const detail = await fn();
    ok(name, typeof detail === 'string' ? detail : '');
  } catch (err) {
    fail(name, err);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const clients = [];
try {
  console.log(`Smoke test signaling: ${WS_URL} (Origin ${ORIGIN}, audience ${AUDIENCE})`);

  await step('HTTP semplice → 426 Upgrade Required', async () => {
    const res = await fetch(HTTP_URL + '/ws');
    assert(res.status === 426, `atteso 426, ricevuto ${res.status}`);
    const body = await res.text();
    assert(body.includes('Upgrade Required'), 'corpo inatteso');
    return `stato ${res.status}`;
  });

  await step('GET / → 426 (nessun health check o pagina)', async () => {
    const res = await fetch(HTTP_URL + '/');
    assert(res.status === 426, `atteso 426, ricevuto ${res.status}`);
    return `stato ${res.status}`;
  });

  await step('WebSocket con Origin non ammessa → 403', async () => {
    const bad = new WebSocket(WS_URL, { origin: 'https://evil.example' });
    const outcome = await new Promise((resolve) => {
      bad.once('open', () => resolve({ kind: 'open' }));
      bad.once('unexpected-response', (_req, res) => resolve({ kind: 'http', status: res.statusCode }));
      bad.once('error', () => resolve({ kind: 'error' }));
    });
    try {
      bad.terminate();
    } catch {
      // niente
    }
    assert(outcome.kind === 'http' && outcome.status === 403, `atteso 403, ottenuto ${JSON.stringify(outcome)}`);
    return 'stato 403';
  });

  let alice;
  let bob;
  await step('HELLO → AUTH (Ed25519) → AUTH_OK', async () => {
    alice = new Client('alice');
    clients.push(alice);
    await alice.connect();
    const hello = await alice.waitFor('HELLO');
    assert(hello.ver === 2 && hello.minVer === 2, 'versione HELLO inattesa');
    assert(typeof hello.challenge === 'string' && hello.challenge.length === 43, 'challenge non di 32 byte');
    alice.send(alice.authFrame(hello));
    const authOk = await alice.waitFor('AUTH_OK');
    assert(typeof authOk.sessionId === 'string' && authOk.sessionId.length > 0, 'sessionId assente');
    assert(authOk.turn === null, 'turn dovrebbe essere null senza TURN configurato');
    return `sessionId ${authOk.sessionId.slice(0, 6)}…, turn null`;
  });

  await step('PING → PONG', async () => {
    alice.frames.length = 0;
    alice.send({ t: 'PING' });
    await alice.waitFor('PONG');
    return '';
  });

  await step('RELAY → DELIVER tra due identità', async () => {
    bob = new Client('bob');
    clients.push(bob);
    await bob.connect();
    await bob.authenticate();
    const payload = Buffer.from(JSON.stringify({ test: 'busta opaca cifrata', n: 1 })).toString('base64');
    alice.send({ t: 'RELAY', to: bob.identity.fingerprint, payload, cid: 'smoke-1' });
    const delivered = await bob.waitFor('DELIVER');
    assert(delivered.payload === payload, 'payload consegnato diverso da quello inviato');
    return `payload ${payload.length} caratteri`;
  });

  await step('RELAY verso fingerprint inesistente: scartato in silenzio (nessun frame)', async () => {
    alice.frames.length = 0;
    alice.send({ t: 'RELAY', to: b64url(randomBytes(32)), payload: Buffer.from('x').toString('base64'), cid: 'smoke-2' });
    alice.send({ t: 'PING' });
    await alice.waitFor('PONG');
    assert(!alice.frames.some((f) => f.t === 'RELAY_ERR'), 'ricevuto RELAY_ERR per un destinatario inesistente');
    return 'nessun oracolo di presenza';
  });

  await step('AUTH con audience sbagliata → AUTH_ERR BAD_AUDIENCE + BYE', async () => {
    const eve = new Client('eve');
    clients.push(eve);
    await eve.connect();
    const hello = await eve.waitFor('HELLO');
    eve.send(eve.authFrame(hello, { aud: 'wss://altro-server.example' }));
    const err = await eve.waitFor('AUTH_ERR');
    assert(err.code === 'BAD_AUDIENCE', `codice ${err.code}`);
    const bye = await eve.waitFor('BYE');
    assert(bye.reason === 'PROTOCOL_ERROR', `motivo ${bye.reason}`);
    return `${err.code}, ${bye.reason}`;
  });

  await step('Firma manomessa → AUTH_ERR BAD_SIGNATURE', async () => {
    const mal = new Client('mallory');
    clients.push(mal);
    await mal.connect();
    const hello = await mal.waitFor('HELLO');
    const frame = mal.authFrame(hello);
    const sig = Buffer.from(frame.sig, 'base64url');
    sig[0] ^= 0xff;
    frame.sig = b64url(sig);
    mal.send(frame);
    const err = await mal.waitFor('AUTH_ERR');
    assert(err.code === 'BAD_SIGNATURE', `codice ${err.code}`);
    return err.code;
  });

  await step('JSON non valido → BYE PROTOCOL_ERROR', async () => {
    const bad = new Client('bad-json');
    clients.push(bad);
    await bad.connect();
    await bad.waitFor('HELLO');
    bad.ws.send('non-json');
    const bye = await bad.waitFor('BYE');
    assert(bye.reason === 'PROTOCOL_ERROR', `motivo ${bye.reason}`);
    return bye.reason;
  });
} finally {
  for (const c of clients) c.close();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passi riusciti.`);
process.exit(failed.length === 0 ? 0 : 1);
