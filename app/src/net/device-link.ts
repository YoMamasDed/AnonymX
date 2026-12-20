import type { Bytes } from '../core/bytes.js';
import { fromUtf8, utf8 } from '../core/bytes.js';
import { signInner, verifyInner, type VerifiedInner } from '../core/devices.js';
import type { Identity } from '../core/identity.js';
import { open, seal } from '../core/sealed.js';
import { SignalingClient, type ConnectionState, type SignalingOptions } from './signaling.js';

export interface DeviceLinkOptions {
  url: string;
  identity: Identity;
  WebSocketImpl?: typeof WebSocket;
  signaling?: Partial<SignalingOptions>;
}

export class DeviceLink {
  private readonly client: SignalingClient;
  private messageHandler: ((msg: VerifiedInner) => void) | null = null;
  private stateHandler: ((state: ConnectionState) => void) | null = null;

  constructor(private readonly options: DeviceLinkOptions) {
    this.client = new SignalingClient({
      ...options.signaling,
      url: options.url,
      identity: options.identity,
      kind: 'standard',
      acceptsGuests: () => false,
      ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
    });
    this.client.on('deliver', (payload) => {
      void this.receive(payload);
    });
    this.client.on('state', (state) => {
      this.stateHandler?.(state);
    });
  }

  get state(): ConnectionState {
    return this.client.state;
  }

  get fingerprint(): string {
    return this.options.identity.fingerprint;
  }

  get publicKey(): Bytes {
    return this.options.identity.publicKey;
  }

  onMessage(handler: (msg: VerifiedInner) => void): void {
    this.messageHandler = handler;
  }

  onState(handler: (state: ConnectionState) => void): void {
    this.stateHandler = handler;
    handler(this.client.state);
  }

  start(): void {
    this.client.start();
  }

  stop(): void {
    this.client.stop();
  }

  restart(): void {
    this.client.stop();
    this.client.start();
  }

  async send(to: string, toPublicKey: Uint8Array, payload: { t: string } & Record<string, unknown>): Promise<boolean> {
    const inner = signInner(this.options.identity, payload);
    const sealed = await seal(toPublicKey, utf8(JSON.stringify(inner)));
    return this.client.send(to, sealed);
  }

  private async receive(payload: Bytes): Promise<void> {
    const plain = await open(this.options.identity.seed, payload);
    if (!plain) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(fromUtf8(plain));
    } catch {
      return;
    }
    const verified = verifyInner(parsed);
    if (!verified) return;
    this.messageHandler?.(verified);
  }
}
