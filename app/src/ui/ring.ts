export type RingMode = 'incoming' | 'ringback';

let sharedCtx: AudioContext | null = null;

function audioCtx(): AudioContext | null {
  if (sharedCtx) return sharedCtx;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    sharedCtx = new Ctor();
  } catch {
    return null;
  }
  return sharedCtx;
}

export function installRingUnlock(): () => void {
  const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'touchstart', 'click'];
  const detach = () => {
    for (const ev of events) window.removeEventListener(ev, unlock, true);
  };
  const unlock = () => {
    const ctx = audioCtx();
    if (!ctx) return;
    if (ctx.state === 'running') {
      detach();
      return;
    }
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running') detach();
      })
      .catch(() => undefined);
  };
  for (const ev of events) window.addEventListener(ev, unlock, true);
  return detach;
}

export class Ringtone {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly mode: RingMode = 'incoming') {}

  start(): void {
    if (this.timer) return;
    const period = this.mode === 'incoming' ? 2400 : 4200;
    this.timer = setInterval(() => this.pattern(), period);
    this.pattern();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.mode === 'incoming') {
      try {
        navigator.vibrate?.(0);
      } catch {
      }
    }
  }

  private pattern(): void {
    if (this.mode === 'incoming') {
      try {
        navigator.vibrate?.([400, 180, 400]);
      } catch {
      }
    }
    const ctx = audioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (this.timer) this.pattern();
        })
        .catch(() => undefined);
      return;
    }
    if (ctx.state !== 'running') return;

    if (this.mode === 'ringback') {
      this.tone(ctx, 425, 0, 0.95, 0.08);
      return;
    }
    for (const [offset, freq] of [
      [0, 523],
      [0.36, 659],
      [0.72, 784],
      [1.08, 659],
    ] as const) {
      this.tone(ctx, freq, offset, 0.32, 0.2);
    }
  }

  private tone(ctx: AudioContext, freq: number, offset: number, length: number, volume: number): void {
    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t0 + offset);
      gain.gain.linearRampToValueAtTime(volume, t0 + offset + 0.03);
      gain.gain.setValueAtTime(volume, t0 + offset + Math.max(0.04, length - 0.06));
      gain.gain.linearRampToValueAtTime(0, t0 + offset + length);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + offset);
      osc.stop(t0 + offset + length + 0.02);
    } catch {
    }
  }
}
