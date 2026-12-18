/**
 * Un server TURN vero (coturn) su loopback, per le prove nel browser.
 * Le credenziali sono quelle «a tempo» che emette anche il server di segnalazione (REST API di coturn).
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TURN_SECRET = 'prova-segreto-turn-'.padEnd(48, 'x');
export const TURN_PORT = 34780;

export function turnCredentials(secret = TURN_SECRET) {
  const username = `${Math.floor(Date.now() / 1000) + 3600}:${crypto.randomBytes(8).toString('hex')}`;
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential };
}

export async function startTurn({ port = TURN_PORT, secret = TURN_SECRET } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-'));
  const args = [
    '-n',
    '--no-cli',
    '--no-tls',
    '--no-dtls',
    '--listening-ip=127.0.0.1',
    '--relay-ip=127.0.0.1',
    `--listening-port=${port}`,
    '--min-port=49160',
    '--max-port=49400',
    '--lt-cred-mech',
    '--use-auth-secret',
    `--static-auth-secret=${secret}`,
    '--realm=anonymx.test',
    '--allow-loopback-peers',
    '--no-multicast-peers',
    '--no-stdout-log',
    `--log-file=${path.join(dir, 'turn.log')}`,
    `--pidfile=${path.join(dir, 'turn.pid')}`,
    `--userdb=${path.join(dir, 'users.db')}`,
  ];
  const child = spawn('turnserver', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  await new Promise((r) => setTimeout(r, 1200));
  if (child.exitCode !== null) throw new Error(`turnserver non è partito: ${err}`);
  return {
    port,
    secret,
    log: () => {
      try {
        return fs.readFileSync(path.join(dir, 'turn.log'), 'utf8');
      } catch {
        return '';
      }
    },
    stop: () => child.kill('SIGTERM'),
  };
}

/** Script da iniettare nelle pagine: registra RTCPeerConnection e flussi del microfono per poterli ispezionare. */
export const INSTRUMENT = () => {
  window.__pcs = [];
  window.__streams = [];
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(config) {
      super(config);
      window.__pcs.push(this);
    }
  };
  if (navigator.mediaDevices?.getUserMedia) {
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await gum(c);
      window.__streams.push(s);
      return s;
    };
  }
};
