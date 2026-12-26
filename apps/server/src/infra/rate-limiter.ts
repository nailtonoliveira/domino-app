/** Injectable monotonic or epoch-millisecond clock function. */
export type Clock = () => number;

/** Outcome returned by rate-limiter checks. */
export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterMs: number; retryAfterSeconds: number };

/** Configuration for `SlidingWindowRateLimiter`. */
export interface RateLimiterOptions {
  limit: number;
  windowMs: number;
  clock?: Clock;
}

export const CREATE_ROOM_RATE_LIMIT = { limit: 5, windowMs: 60_000 } as const;
export const JOIN_ROOM_RATE_LIMIT = { limit: 10, windowMs: 60_000 } as const;
export const PASSWORD_FAILURE_RATE_LIMIT = { limit: 5, windowMs: 10 * 60_000 } as const;

/** Sliding-window rate limiter keyed by an arbitrary string (e.g. IP or IP+roomCode). */
export class SlidingWindowRateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: Clock;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: RateLimiterOptions) {
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.clock = options.clock ?? Date.now;
  }

  /** Checks whether `key` is currently within its quota without recording an attempt. */
  check(key: string): RateLimitResult {
    const now = this.clock();
    const timestamps = this.pruneAndGet(key, now);

    if (timestamps.length >= this.limit) {
      const oldest = timestamps[0]!;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - now);
      return {
        allowed: false,
        retryAfterMs,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    return { allowed: true };
  }

  /** Records an attempt for `key` at the current clock timestamp. */
  record(key: string): void {
    const now = this.clock();
    const timestamps = this.pruneAndGet(key, now);
    timestamps.push(now);
    this.buckets.set(key, timestamps);
  }

  /** Checks quota and records an attempt if allowed. */
  consume(key: string): RateLimitResult {
    const now = this.clock();
    const timestamps = this.pruneAndGet(key, now);

    if (timestamps.length >= this.limit) {
      const oldest = timestamps[0]!;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - now);
      return {
        allowed: false,
        retryAfterMs,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);
    return { allowed: true };
  }

  /** Clears tracked timestamps for a single key or for all keys. */
  reset(key?: string): void {
    if (key === undefined) {
      this.buckets.clear();
      return;
    }
    this.buckets.delete(key);
  }

  private pruneAndGet(key: string, now: number): number[] {
    const existing = this.buckets.get(key);
    if (!existing) {
      return [];
    }

    const cutoff = now - this.windowMs;
    let firstValidIdx = 0;
    while (firstValidIdx < existing.length && existing[firstValidIdx]! <= cutoff) {
      firstValidIdx += 1;
    }

    if (firstValidIdx === existing.length) {
      this.buckets.delete(key);
      return [];
    }

    if (firstValidIdx > 0) {
      const pruned = existing.slice(firstValidIdx);
      this.buckets.set(key, pruned);
      return pruned;
    }

    return existing;
  }
}
