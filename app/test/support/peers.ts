/**
 * Utenti di prova per i test d'integrazione: ogni `Peer` è un `Messenger` vero
 * collegato al server di signaling vero, con archivio in memoria (o quello che
 * si passa). Niente simulazioni della rete.
 */

import type { Bytes } from '../../src/core/bytes';
import { generateGuestToken, guestMaterial } from '../../src/core/guest';
import { generateIdentity, type Identity } from '../../src/core/identity';
import { MemoryStorage, type Storage } from '../../src/core/storage';
import { Messenger, type MessengerEvent } from '../../src/domain/engine';
import type { Kind, StoredMessage } from '../../src/domain/types';
import type { RtcFactory } from '../../src/domain/rtc';
import type { AppMessage } from '../../src/domain/wire';
import { SignalingClient } from '../../src/net/signaling';
import { sleep, waitUntil, type RunningServer } from './server';

/** Orologio manovrabile: serve a far "passare il tempo" senza attenderlo. */
export class Clock {
  constructor(public t = Date.now()) {}
  now = (): number => this.t;
  advance(ms: number): void {
    this.t += ms;
  }
}

export interface Peer {
  name: string;
  kind: Kind;
  m: Messenger;
  identity: Identity;
  storage: Storage;
  events: MessengerEvent[];
  token?: string;
  signalPrivateKey?: Uint8Array;
  clock?: Clock;
}

export interface PeerOptions {
  kind?: Kind;
  storage?: Storage;
  identity?: Identity;
  token?: string;
  clock?: Clock;
  acceptsGuests?: boolean;
  acceptRequests?: boolean;
  /** Non avviare la connessione. */
  offline?: boolean;
  /** Nome mostrato (per gli ospiti, di norma quello derivato: cambiarlo serve a simulare un falso). */
  displayName?: string;
  tickMs?: number;
  ackDelayMs?: number;
  rtc?: RtcFactory;
  callRingMs?: number;
  callConnectMs?: number;
  autoDownload?: boolean;
}

export async function makePeer(server: RunningServer, name: string, options: PeerOptions = {}): Promise<Peer> {
  const kind = options.kind ?? 'standard';
  let identity = options.identity;
  let signalPrivateKey: Uint8Array | undefined;
  let token = options.token;
  let displayName = name;
  if (kind === 'guest') {
    token ??= generateGuestToken();
    const material = guestMaterial(token);
    identity = material.identity;
    signalPrivateKey = material.signalPrivateKey;
    displayName = material.name;
  } else {
    identity ??= generateIdentity();
  }
  if (options.displayName !== undefined) displayName = options.displayName;
  const storage = options.storage ?? new MemoryStorage();
  const m = await Messenger.open({
    storage,
    identity: identity!,
    kind,
    displayName,
    ...(signalPrivateKey ? { signalPrivateKey } : {}),
    serverUrl: server.url,
    ...(options.clock ? { now: options.clock.now } : {}),
    tickMs: options.tickMs ?? 40,
    ackDelayMs: options.ackDelayMs ?? 5,
    signaling: { backoffMinMs: 30, backoffMaxMs: 120 },
    ...(options.rtc ? { rtc: options.rtc } : {}),
    ...(options.callRingMs !== undefined ? { callRingMs: options.callRingMs } : {}),
    ...(options.callConnectMs !== undefined ? { callConnectMs: options.callConnectMs } : {}),
  });
  const peer: Peer = {
    name,
    kind,
    m,
    identity: identity!,
    storage,
    events: [],
    ...(token ? { token } : {}),
    ...(signalPrivateKey ? { signalPrivateKey } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
  };
  m.subscribe((e) => peer.events.push(e));
  if (options.acceptsGuests !== undefined || options.acceptRequests !== undefined || options.autoDownload !== undefined) {
    await m.setSettings({
      ...(options.acceptsGuests !== undefined ? { acceptsGuests: options.acceptsGuests } : {}),
      ...(options.acceptRequests !== undefined ? { acceptRequests: options.acceptRequests } : {}),
      ...(options.autoDownload !== undefined ? { autoDownload: options.autoDownload } : {}),
    });
  }
  if (!options.offline) {
    m.start();
    await waitOnline(peer);
  }
  return peer;
}

/** Spegne un utente e lo riapre sugli STESSI dati (come chiudere e riaprire l'app). */
export async function restartPeer(server: RunningServer, peer: Peer, options: PeerOptions = {}): Promise<Peer> {
  peer.m.stop();
  return makePeer(server, peer.name, {
    kind: peer.kind,
    storage: peer.storage,
    identity: peer.identity,
    ...(peer.token ? { token: peer.token } : {}),
    ...(peer.clock ? { clock: peer.clock } : {}),
    ...options,
  });
}

export const waitOnline = (p: Peer) => waitUntil(() => p.m.status === 'online', `${p.name} online`);

/** Testi (non di sistema) di una chat, in entrambe le direzioni, nell'ordine d'arrivo locale. */
export async function texts(p: Peer, withFp: string): Promise<string[]> {
  return (await p.m.getMessages(withFp, { limit: 500 })).filter((m) => m.kind === 'text').map((m) => m.text);
}

/** Solo i testi ricevuti dall'altro. */
export async function textsIn(p: Peer, withFp: string): Promise<string[]> {
  return (await p.m.getMessages(withFp, { limit: 500 })).filter((m) => m.kind === 'text' && m.dir === 'in').map((m) => m.text);
}

/**
 * Come `waitUntil`, ma a ogni giro fa avanzare l'orologio di prova: così un
 * ritardo di ritrasmissione scade comunque, qualunque sia l'ordine in cui
 * arrivano gli eventi di rete.
 */
export async function advanceUntil(
  clock: Clock,
  stepMs: number,
  predicate: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 8000,
): Promise<void> {
  await waitUntil(async () => {
    clock.advance(stepMs);
    return predicate();
  }, what, timeoutMs);
}

export async function allMessages(p: Peer, withFp: string): Promise<StoredMessage[]> {
  return p.m.getMessages(withFp, { limit: 500 });
}

/** Alice chiede, Bob accetta; attende che entrambi abbiano il contatto e la coda vuota. */
export async function befriend(a: Peer, b: Peer, text = 'ciao'): Promise<void> {
  await a.m.requestContact(b.m.userId, text);
  await waitUntil(() => b.m.listIncoming().some((r) => r.id === a.m.fingerprint), `${b.name} riceve la richiesta di ${a.name}`);
  await b.m.acceptRequest(a.m.fingerprint);
  await settled(a, b);
}

/** Attende che i due abbiano il contatto attivo e che non resti nulla in coda. */
export async function settled(a: Peer, b: Peer): Promise<void> {
  await waitUntil(
    () => a.m.getContact(b.m.fingerprint)?.state === 'active' && b.m.getContact(a.m.fingerprint)?.state === 'active',
    `${a.name} e ${b.name} sono contatti`,
  );
  await waitUntil(() => a.m.pendingOutbox === 0 && b.m.pendingOutbox === 0, 'code di invio vuote');
}

/** Accesso ai metodi interni per FALSIFICARE un mittente scorretto (solo test). */
export function internals(m: Messenger) {
  return m as unknown as {
    queueApp(contactId: string, app: AppMessage, options: { type: 'msg' | 'ctrl' }): Promise<{ mid: string }>;
    requestFlush(force: boolean, only?: string): void;
  };
}

/** Invia un messaggio applicativo "dal basso", saltando i controlli che l'app fa in uscita. */
export async function forgeSend(from: Peer, toFp: string, app: AppMessage): Promise<void> {
  await internals(from.m).queueApp(toFp, app, { type: 'msg' });
  internals(from.m).requestFlush(true, toFp);
}

/** Un client di rete "nudo" (chiunque abbia un'identità può parlare col server). */
export async function rawClient(
  server: RunningServer,
  options: { identity?: Identity; kind?: Kind } = {},
): Promise<{ client: SignalingClient; identity: Identity; send(toFp: string, payload: Uint8Array): void; stop(): void }> {
  const identity = options.identity ?? generateIdentity();
  const client = new SignalingClient({
    url: server.url,
    identity,
    kind: options.kind ?? 'standard',
    acceptsGuests: () => true,
    backoffMinMs: 30,
    backoffMaxMs: 120,
  });
  client.start();
  await waitUntil(() => client.state === 'online', 'client nudo online');
  return {
    client,
    identity,
    send: (toFp, payload) => void client.send(toFp, payload as Bytes),
    stop: () => client.stop(),
  };
}

/** Pausa breve per dare tempo a qualcosa di NON accadere. */
export const quiet = (ms = 250) => sleep(ms);

/** PNG minimo con la firma giusta (il motore controlla i byte iniziali, non decodifica). */
export function fakePng(size = 64): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (let i = 8; i < size; i++) b[i] = (i * 7) & 0xff;
  return b;
}

export function fakeJpeg(size = 64): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  for (let i = 4; i < size; i++) b[i] = (i * 13) & 0xff;
  return b;
}
