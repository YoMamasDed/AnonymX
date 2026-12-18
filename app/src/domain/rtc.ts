import type { IcePolicy } from './sdp.js';

export interface IceServer {
  urls: string[];
  username: string;
  credential: string;
}

export interface IceConfig {
  policy: IcePolicy;
  servers: IceServer[];
}

export type RtcRole = 'offerer' | 'answerer';

export interface DataLink {
  send(data: Uint8Array): Promise<void>;
  onMessage(handler: (data: Uint8Array) => void): void;
  onClose(handler: () => void): void;
  readonly isOpen: boolean;
  close(): Promise<void>;
}

export interface RtcSession {
  createOffer(): Promise<string>;
  acceptOffer(sdp: string): Promise<string>;
  acceptAnswer(sdp: string): Promise<void>;
  connected(timeoutMs: number): Promise<void>;
  onClosed(handler: (reason: string) => void): void;
  close(): void;
}

export interface DataSession extends RtcSession {
  link(timeoutMs: number): Promise<DataLink>;
}

export interface AudioSession extends RtcSession {
  setMuted(muted: boolean): void;
  readonly muted: boolean;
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
  audio(config: IceConfig, role: RtcRole): Promise<AudioSession>;
}
