/**
 * A rate limiter that keeps its state in the process.
 *
 * The limiter is a token bucket per principal. It is deliberately simple
 * and dependency-free, so every runtime implements the same behaviour. A
 * deployment that runs more than one instance puts a shared limiter in
 * front of them at the edge.
 */

/** The state of one bucket. */
interface Bucket {
  /** How many tokens are left. */
  tokens: number;
  /** When the bucket refills, in milliseconds since the epoch. */
  updatedAt: number;
}

/** The result of a rate limit check. */
export interface RateLimitResult {
  /** Whether the request is allowed. */
  allowed: boolean;
  /** How many tokens are left. */
  remaining: number;
  /** When the bucket is full again, in milliseconds since the epoch. */
  resetAt: number;
  /** The limit that was applied, per minute. */
  limit: number;
}

/**
 * A per-key token bucket rate limiter.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /**
   * @param limitPerMinute - How many requests a key may make per minute.
   * @param now - The clock, in milliseconds since the epoch. Injectable so
   *   the tests do not depend on the wall clock.
   */
  constructor(
    private readonly limitPerMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Consume a token for a key.
   *
   * @param key - The key, usually the principal's subject.
   * @returns Whether the request is allowed, and the remaining budget.
   */
  consume(key: string): RateLimitResult {
    const now = this.now();
    const bucket = this.buckets.get(key);

    // The bucket refills continuously, so the allowance per millisecond is
    // the per-minute limit spread over a minute.
    const refillPerMs = this.limitPerMinute / 60_000;

    if (!bucket) {
      this.buckets.set(key, { tokens: this.limitPerMinute - 1, updatedAt: now });
      return {
        allowed: true,
        remaining: this.limitPerMinute - 1,
        resetAt: now + 60_000,
        limit: this.limitPerMinute,
      };
    }

    const elapsed = Math.max(0, now - bucket.updatedAt);
    const refilled = Math.min(this.limitPerMinute, bucket.tokens + elapsed * refillPerMs);

    if (refilled < 1) {
      bucket.tokens = refilled;
      bucket.updatedAt = now;

      const waitMs = Math.ceil((1 - refilled) / refillPerMs);
      return {
        allowed: false,
        remaining: 0,
        resetAt: now + waitMs,
        limit: this.limitPerMinute,
      };
    }

    bucket.tokens = refilled - 1;
    bucket.updatedAt = now;

    return {
      allowed: true,
      remaining: Math.floor(bucket.tokens),
      resetAt: now + 60_000,
      limit: this.limitPerMinute,
    };
  }

  /**
   * Forget a key, so a revoked principal stops consuming budget.
   *
   * @param key - The key to forget.
   */
  forget(key: string): void {
    this.buckets.delete(key);
  }

  /** Forget every key. */
  reset(): void {
    this.buckets.clear();
  }

  /**
   * Remove the buckets that have not been used for a while.
   *
   * @param maxAgeMs - How long a bucket may stay idle.
   * @param now - The clock, in milliseconds since the epoch.
   * @returns How many buckets were removed.
   */
  prune(maxAgeMs: number, now: number = this.now()): number {
    let removed = 0;

    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updatedAt > maxAgeMs) {
        this.buckets.delete(key);
        removed += 1;
      }
    }

    return removed;
  }
}
