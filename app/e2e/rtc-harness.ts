/**
 * Banco di prova per `net/rtc.ts` dentro un Chromium vero (non nel motore: solo WebRTC).
 * Viene impacchettato con esbuild e caricato da `rtc.mjs`, che offre anche un server TURN reale.
 *
 * Due sessioni vivono nella stessa pagina e si parlano passando dal server TURN indicato:
 * con la policy "relay" è l'unico percorso possibile, quindi se funziona è passato dal relay.
 */

import { sha256 } from '@noble/hashes/sha2.js';

import type { IceConfig } from '../src/domain/rtc';
import { candidateTypes, checkLocalSdp, checkRemoteSdp } from '../src/domain/sdp';
import { pullOverLink, serveOverLink, type BlobSink, type BlobSource } from '../src/domain/transfer';
import { BrowserRtc } from '../src/net/rtc';

declare global {
  interface Window {
    __pcs: RTCPeerConnection[];
    __streams: MediaStream[];
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pseudo(n: number, seed = 7): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Tipo del candidato locale/remoto della coppia scelta (relay, srflx, host…). */
async function selectedPair(pc: RTCPeerConnection): Promise<{ local: string; remote: string } | null> {
  const report = await pc.getStats();
  const byId = new Map<string, RTCStats & Record<string, unknown>>();
  report.forEach((s) => byId.set(s.id, s as RTCStats & Record<string, unknown>));
  let result: { local: string; remote: string } | null = null;
  report.forEach((s) => {
    const st = s as RTCStats & Record<string, unknown>;
    if (st.type === 'candidate-pair' && st['nominated'] && st['state'] === 'succeeded') {
      const l = byId.get(String(st['localCandidateId']));
      const r = byId.get(String(st['remoteCandidateId']));
      result = { local: String(l?.['candidateType'] ?? '?'), remote: String(r?.['candidateType'] ?? '?') };
    }
  });
  return result;
}

async function transfer(config: IceConfig, bytes: number) {
  const rtc = new BrowserRtc();
  const t0 = performance.now();
  const puller = rtc.data(config, 'offerer');
  const server = rtc.data(config, 'answerer');
  const offer = await puller.createOffer();
  const gatherMs = performance.now() - t0;
  const answer = await server.acceptOffer(offer);
  const problems = [checkLocalSdp(offer, config.policy), checkRemoteSdp(offer, 'xfer'), checkLocalSdp(answer, config.policy), checkRemoteSdp(answer, 'xfer')];
  await puller.acceptAnswer(answer);
  const [l1, l2] = await Promise.all([puller.link(20_000), server.link(20_000)]);

  const data = pseudo(bytes);
  const CH = 256 * 1024;
  const source: BlobSource = {
    size: bytes,
    chunks: Math.ceil(bytes / CH),
    chunk: async (n) => data.subarray(n * CH, Math.min(bytes, (n + 1) * CH)),
  };
  const parts: Uint8Array[] = [];
  const sink: BlobSink = {
    write: async (d) => {
      parts.push(d.slice());
    },
    finish: async () => undefined,
  };
  const t1 = performance.now();
  await Promise.all([serveOverLink(l2, async (tid) => (tid === 'T1' ? source : 'notfound'), {}), pullOverLink(l1, { tid: 'T1', size: bytes }, sink, {})]);
  const transferMs = performance.now() - t1;
  const out = new Uint8Array(bytes);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  const same = off === bytes && hex(sha256(out)) === hex(sha256(data));
  const pair = await selectedPair(window.__pcs[0]!);
  const policies = window.__pcs.map((pc) => pc.getConfiguration().iceTransportPolicy);
  await l1.close();
  await l2.close();
  puller.close();
  server.close();
  return { same, bytes, gatherMs, transferMs, problems, offerTypes: candidateTypes(offer), answerTypes: candidateTypes(answer), pair, policies, sdpChars: offer.length };
}

async function call(config: IceConfig, holdMs: number) {
  const rtc = new BrowserRtc();
  const a = await rtc.audio(config, 'offerer');
  const b = await rtc.audio(config, 'answerer');
  const offer = await a.createOffer();
  const answer = await b.acceptOffer(offer);
  const problems = [checkLocalSdp(offer, config.policy), checkRemoteSdp(offer, 'call'), checkLocalSdp(answer, config.policy), checkRemoteSdp(answer, 'call')];
  await a.acceptAnswer(answer);
  await Promise.all([a.connected(20_000), b.connected(20_000)]);
  const handlerCalled = new Promise<boolean>((resolve) => {
    let called = false;
    a.onRemoteStream(() => {
      called = true;
    });
    setTimeout(() => resolve(called), 500);
  });
  await sleep(holdMs);
  let inbound = 0;
  let outbound = 0;
  for (const pc of window.__pcs) {
    const report = await pc.getStats();
    report.forEach((s) => {
      const st = s as RTCStats & Record<string, unknown>;
      if (st.type === 'inbound-rtp' && st['kind'] === 'audio') inbound += Number(st['bytesReceived'] ?? 0);
      if (st.type === 'outbound-rtp' && st['kind'] === 'audio') outbound += Number(st['bytesSent'] ?? 0);
    });
  }
  const pair = await selectedPair(window.__pcs[0]!);
  const remoteTrack = a.remoteStream?.getAudioTracks()[0] ?? null;
  const remoteLive = remoteTrack?.readyState === 'live';
  const callbackFired = await handlerCalled;
  // Muto: la traccia locale si disattiva e il flag lo riflette.
  a.setMuted(true);
  const mutedOk = a.muted && window.__streams[0]!.getAudioTracks().every((t) => !t.enabled);
  a.setMuted(false);
  const unmutedOk = !a.muted && window.__streams[0]!.getAudioTracks().every((t) => t.enabled);
  let closedA = false;
  a.onClosed(() => {
    closedA = true;
  });
  a.close();
  b.close();
  await sleep(100);
  const micReleased = window.__streams.length === 2 && window.__streams.every((s) => s.getTracks().every((t) => t.readyState === 'ended'));
  return { problems, inbound, outbound, pair, remoteLive, callbackFired, mutedOk, unmutedOk, micReleased, closedA, offerTypes: candidateTypes(offer), policies: window.__pcs.map((pc) => pc.getConfiguration().iceTransportPolicy) };
}

/** Il microfono negato deve diventare una frase comprensibile, e non lasciare nulla di aperto. */
async function micDenied() {
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const rtc = new BrowserRtc();
  const results: Record<string, string> = {};
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SomethingElse']) {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('x', name));
    try {
      await rtc.audio({ policy: 'all', servers: [] }, 'offerer');
      results[name] = 'NESSUN ERRORE';
    } catch (e) {
      results[name] = `${(e as Error).name}: ${(e as Error).message}`;
    }
  }
  navigator.mediaDevices.getUserMedia = original;
  return results;
}

/** Una sessione che non trova mai l'altra deve fallire nei tempi, non restare appesa. */
async function neverAnswered() {
  const rtc = new BrowserRtc({ graceMs: 300, capMs: 1500 });
  const s = rtc.data({ policy: 'all', servers: [] }, 'offerer');
  await s.createOffer();
  let closedBy = '';
  s.onClosed((r) => {
    closedBy = r;
  });
  const t0 = performance.now();
  let error = '';
  try {
    await s.connected(1200);
  } catch (e) {
    error = (e as Error).message;
  }
  const waited = performance.now() - t0;
  s.close();
  return { error, waited: Math.round(waited), closedBy };
}

(window as unknown as { __h: unknown }).__h = { transfer, call, micDenied, neverAnswered };
