import type { AccountKind } from './protocol.js';

export interface SessionHandle {
  readonly sessionId: string;
  readonly fingerprint: string;
  readonly kind: AccountKind;
  readonly acceptsGuests: boolean;
  deliver(payload: string): boolean;
  close(reason: 'REPLACED' | 'SERVER_SHUTDOWN' | 'IDLE_TIMEOUT' | 'PROTOCOL_ERROR'): void;
}

export type RouteOutcome =
  | { status: 'delivered' }
  | { status: 'unreachable' };

export class SessionRegistry {
  private readonly byFingerprint = new Map<string, SessionHandle>();

  register(handle: SessionHandle): void {
    const existing = this.byFingerprint.get(handle.fingerprint);
    if (existing !== undefined && existing.sessionId !== handle.sessionId) {
      existing.close('REPLACED');
    }
    this.byFingerprint.set(handle.fingerprint, handle);
  }

  unregister(fingerprint: string, sessionId: string): void {
    const current = this.byFingerprint.get(fingerprint);
    if (current !== undefined && current.sessionId === sessionId) {
      this.byFingerprint.delete(fingerprint);
    }
  }

  route(to: string, senderKind: AccountKind, payload: string): RouteOutcome {
    const target = this.byFingerprint.get(to);
    if (target === undefined) return { status: 'unreachable' };
    if (senderKind === 'guest' && !target.acceptsGuests) return { status: 'unreachable' };
    if (!target.deliver(payload)) return { status: 'unreachable' };
    return { status: 'delivered' };
  }

  get activeSessions(): number {
    return this.byFingerprint.size;
  }

  closeAll(reason: 'SERVER_SHUTDOWN'): void {
    for (const handle of [...this.byFingerprint.values()]) {
      handle.close(reason);
    }
    this.byFingerprint.clear();
  }
}
