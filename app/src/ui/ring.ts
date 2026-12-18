/**
 * Suoneria sintetizzata (Web Audio): nessun file audio da incorporare.
 * Se il browser non permette l'audio prima di un gesto dell'utente, la chiamata resta comunque
 * ben visibile a schermo. Su Android si prova anche a far vibrare il telefono.
 */

export class Ringtone {
  private ctx: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  start(): void {
    if (this.timer) return;
    try {
      this.ctx ??= new AudioContext();
      void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
    this.pattern();
    this.timer = setInterval(() => this.pattern(), 2400);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      navigator.vibrate?.(0);
    } catch {
      // niente
    }
    const ctx = this.ctx;
    this.ctx = null;
    void ctx?.close().catch(() => undefined);
  }

  private pattern(): void {
    try {
      navigator.vibrate?.([350, 150, 350]);
    } catch {
      // niente
    }
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime;
    for (const [offset, freq] of [
      [0, 523],
      [0.4, 659],
    ] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t0 + offset);
      gain.gain.linearRampToValueAtTime(0.14, t0 + offset + 0.03);
      gain.gain.linearRampToValueAtTime(0, t0 + offset + 0.34);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + offset);
      osc.stop(t0 + offset + 0.36);
    }
  }
}
