export type TakeOutcome = 'yielded' | 'timeout';

export class TabChannel {
  private readonly ch: BroadcastChannel | null;
  private leader: ((username: string) => Promise<boolean>) | null = null;
  private readonly pending = new Map<string, (outcome: TakeOutcome) => void>();
  private readonly listener = (ev: MessageEvent) => {
    void this.onMessage(ev.data);
  };

  constructor(name = 'anonymx-tabs') {
    let ch: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel === 'function') ch = new BroadcastChannel(name);
    } catch {
      ch = null;
    }
    this.ch = ch;
    this.ch?.addEventListener('message', this.listener);
  }

  private async onMessage(data: unknown): Promise<void> {
    if (typeof data !== 'object' || data === null) return;
    const msg = data as Record<string, unknown>;
    if (msg.t === 'take' && typeof msg.id === 'string' && typeof msg.username === 'string') {
      const leader = this.leader;
      if (!leader) return;
      let ok = false;
      try {
        ok = await leader(msg.username);
      } catch {
        ok = false;
      }
      if (ok) this.post({ t: 'yielded', id: msg.id, username: msg.username });
      return;
    }
    if (msg.t === 'yielded' && typeof msg.id === 'string') {
      const cb = this.pending.get(msg.id);
      if (cb) {
        this.pending.delete(msg.id);
        cb('yielded');
      }
    }
  }

  private post(msg: Record<string, unknown>): void {
    try {
      this.ch?.postMessage(msg);
    } catch {
    }
  }

  asLeader(handler: ((username: string) => Promise<boolean>) | null): void {
    this.leader = handler;
  }

  requestTake(username: string, timeoutMs = 6000): Promise<TakeOutcome> {
    if (!this.ch) return Promise.resolve('timeout');
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve('timeout');
      }, timeoutMs);
      this.pending.set(id, (outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
      this.post({ t: 'take', id, username });
    });
  }

  close(): void {
    this.leader = null;
    for (const cb of [...this.pending.values()]) cb('timeout');
    this.pending.clear();
    try {
      this.ch?.removeEventListener('message', this.listener);
      this.ch?.close();
    } catch {
    }
  }
}
