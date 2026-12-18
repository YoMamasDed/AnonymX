export interface BucketOptions {
  capacity: number;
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

  isIdleAndFull(nowMs: number, idleMs: number): boolean {
    const idleTime = nowMs - this.lastRefillMs;
    if (idleTime <= idleMs) return false;
    const refilled = this.tokens + (idleTime / 1000) * this.refillPerSec;
    return refilled >= this.capacity;
  }

  isStale(nowMs: number, hardIdleMs: number): boolean {
    return nowMs - this.lastRefillMs > hardIdleMs;
  }
}

export class SessionLimiter {
  private readonly bucket: Bucket;

  constructor(opts: BucketOptions, nowMs: number = Date.now()) {
    this.bucket = new Bucket(opts.capacity, opts.refillPerSec, nowMs);
  }

  allow(nowMs: number = Date.now()): boolean {
    return this.bucket.take(nowMs);
  }
}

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
