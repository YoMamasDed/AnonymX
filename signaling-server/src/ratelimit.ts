/**
 * Rate limiting a token bucket, interamente in RAM.
 *
 * Due bucket distinti, con scopi diversi:
 *
 *  - per SESSIONE autenticata: limita il volume di RELAY. Chi sfora è già
 *    identificato da una chiave, quindi il costo del limite ricade su di lui.
 *
 *  - per ORIGINE prima dell'autenticazione: limita i tentativi di AUTH. Qui
 *    l'identificatore è per forza l'indirizzo di rete, il che è spiacevole
 *    rispetto alla policy zero-log — per questo il valore viene HASHATO e
 *    tenuto in RAM con TTL breve, mai loggato e mai scritto.
 */

export interface BucketOptions {
  /** Token disponibili a bucket pieno. */
  capacity: number;
  /** Token restituiti al secondo. */
  refillPerSec: number;
}

class Bucket {
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
    nowMs: number,
  ) {
    this.tokens = capacity;
    this.lastRefillMs = nowMs;
  }

  take(nowMs: number, cost = 1): boolean {
    const elapsedSec = Math.max(0, (nowMs - this.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
      this.lastRefillMs = nowMs;
    }
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  /**
   * Un bucket che, tenuto conto della ricarica maturata, risulterebbe pieno e
   * non viene toccato da un po', non porta più informazione: si può liberare.
   *
   * Il calcolo DEVE tenere conto della ricarica maturata dall'ultimo accesso,
   * altrimenti un bucket parzialmente consumato non verrebbe mai considerato
   * pieno e resterebbe in mappa per sempre.
   */
  isIdleAndFull(nowMs: number, idleMs: number): boolean {
    const idleTime = nowMs - this.lastRefillMs;
    if (idleTime <= idleMs) return false;
    const refilled = this.tokens + (idleTime / 1000) * this.refillPerSec;
    return refilled >= this.capacity;
  }

  /**
   * Inattivo da così tanto che tenerlo in memoria costa più di quanto protegga.
   * Rete di sicurezza per configurazioni con `refillPerSec` a zero, dove il
   * bucket non tornerebbe mai pieno e la mappa crescerebbe senza limite.
   */
  isStale(nowMs: number, hardIdleMs: number): boolean {
    return nowMs - this.lastRefillMs > hardIdleMs;
  }
}

/** Limiter mono-bucket, per una singola sessione. */
export class SessionLimiter {
  private readonly bucket: Bucket;

  constructor(opts: BucketOptions, nowMs: number = Date.now()) {
    this.bucket = new Bucket(opts.capacity, opts.refillPerSec, nowMs);
  }

  allow(nowMs: number = Date.now()): boolean {
    return this.bucket.take(nowMs);
  }
}

/**
 * Limiter a chiave, per le connessioni non ancora autenticate.
 *
 * La chiave viene passata già hashata dal chiamante (vedi server.ts): questa
 * classe non deve mai vedere un indirizzo IP in chiaro.
 */
export class KeyedLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly idleMs: number;
  private readonly hardIdleMs: number;

  constructor(
    private readonly opts: BucketOptions,
    idleMs = 5 * 60_000,
    hardIdleMs = idleMs * 12,
  ) {
    this.idleMs = idleMs;
    this.hardIdleMs = hardIdleMs;
  }

  allow(hashedKey: string, nowMs: number = Date.now()): boolean {
    let bucket = this.buckets.get(hashedKey);
    if (bucket === undefined) {
      bucket = new Bucket(this.opts.capacity, this.opts.refillPerSec, nowMs);
      this.buckets.set(hashedKey, bucket);
    }
    return bucket.take(nowMs);
  }

  /** Da chiamare periodicamente: senza, la mappa cresce senza limite. */
  sweep(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, bucket] of this.buckets) {
      if (bucket.isIdleAndFull(nowMs, this.idleMs) || bucket.isStale(nowMs, this.hardIdleMs)) {
        this.buckets.delete(key);
        removed++;
      }
    }
    return removed;
  }

  get size(): number {
    return this.buckets.size;
  }
}
