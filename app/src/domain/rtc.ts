/**
 * Contratti verso WebRTC.
 *
 * Il motore non conosce il browser: parla con queste interfacce. In produzione le
 * implementa `net/rtc.ts` (RTCPeerConnection); nei test una versione finta in memoria.
 *
 * Scelte di progetto:
 *  - NIENTE trickle ICE. Ogni sessione scambia un'offerta e una risposta con TUTTI i
 *    candidati già dentro (si aspetta la fine della raccolta). Sono due messaggi cifrati
 *    invece di decine, e un candidato non può arrivare "fuori sessione".
 *  - Gli SDP viaggiano nel canale E2EE di Signal: l'impronta DTLS che contengono è
 *    autenticata dalla stessa sessione che autentica la chat. Un server TURN, o chi sta
 *    in mezzo alla rete, non può infilarsi nel collegamento.
 */

import type { IcePolicy } from './sdp.js';

export interface IceServer {
  urls: string[];
  username: string;
  credential: string;
}

export interface IceConfig {
  /** 'relay': solo candidati TURN (l'altro non vede il nostro IP). 'all': anche diretti. */
  policy: IcePolicy;
  servers: IceServer[];
}

export type RtcRole = 'offerer' | 'answerer';

/** Un canale affidabile e ordinato (un RTCDataChannel). */
export interface DataLink {
  /** Si risolve quando c'è posto per il messaggio successivo (contropressione). */
  send(data: Uint8Array): Promise<void>;
  onMessage(handler: (data: Uint8Array) => void): void;
  onClose(handler: () => void): void;
  readonly isOpen: boolean;
  /** Chiude dopo aver svuotato ciò che è già in coda. */
  close(): Promise<void>;
}

export interface RtcSession {
  /** Offerente: produce l'offerta (SDP completo di candidati). */
  createOffer(): Promise<string>;
  /** Rispondente: accetta l'offerta e produce la risposta. */
  acceptOffer(sdp: string): Promise<string>;
  /** Offerente: accetta la risposta. */
  acceptAnswer(sdp: string): Promise<void>;
  /** Si risolve a collegamento stabilito; si respinge se fallisce, si chiude o scade. */
  connected(timeoutMs: number): Promise<void>;
  /** Chiamato (una volta) quando la sessione cade DOPO essersi stabilita, o viene chiusa. */
  onClosed(handler: (reason: string) => void): void;
  close(): void;
}

export interface DataSession extends RtcSession {
  /** Si risolve quando il canale dati è aperto. */
  link(timeoutMs: number): Promise<DataLink>;
}

export interface AudioSession extends RtcSession {
  setMuted(muted: boolean): void;
  readonly muted: boolean;
  /** Flusso audio dell'altro, appena disponibile. */
  readonly remoteStream: MediaStream | null;
  onRemoteStream(handler: (stream: MediaStream) => void): void;
}

export class RtcUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RtcUnavailable';
  }
}

export interface RtcFactory {
  data(config: IceConfig, role: RtcRole): DataSession;
  /** Chiede il microfono: può respingere se manca il permesso o il dispositivo. */
  audio(config: IceConfig, role: RtcRole): Promise<AudioSession>;
}
