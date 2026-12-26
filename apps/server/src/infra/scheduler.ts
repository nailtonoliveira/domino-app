import type { Clock } from './rate-limiter.js';

/** Opaque handle returned by `Scheduler.setTimeout`. */
export type TimerHandle = ReturnType<typeof globalThis.setTimeout> | number;

/** Injectable time and timer abstraction for deterministic testing of timeouts and grace windows. */
export interface Scheduler {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/** Production `Scheduler` backed by `Date.now` and Node timers. */
export class RealScheduler implements Scheduler {
  private readonly clockFn: Clock;

  constructor(clock: Clock = Date.now) {
    this.clockFn = clock;
  }

  now(): number {
    return this.clockFn();
  }

  setTimeout(callback: () => void, delayMs: number): TimerHandle {
    return globalThis.setTimeout(callback, Math.max(0, delayMs));
  }

  clearTimeout(handle: TimerHandle): void {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  }
}

interface ScheduledTask {
  readonly id: number;
  readonly runAt: number;
  readonly callback: () => void;
}

/** Deterministic in-memory `Scheduler` for fast, sleep-free tests. */
export class FakeScheduler implements Scheduler {
  private currentTime: number;
  private nextId = 1;
  private readonly tasks = new Map<number, ScheduledTask>();

  /** `Clock` adapter bound to this scheduler's current simulated timestamp. */
  readonly clock: Clock = () => this.currentTime;

  constructor(initialNow = 1_700_000_000_000) {
    this.currentTime = initialNow;
  }

  now(): number {
    return this.currentTime;
  }

  setTimeout(callback: () => void, delayMs: number): TimerHandle {
    const id = this.nextId;
    this.nextId += 1;
    const runAt = this.currentTime + Math.max(0, delayMs);
    this.tasks.set(id, { id, runAt, callback });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    if (typeof handle === 'number') {
      this.tasks.delete(handle);
    }
  }

  /** Advances simulated time by `ms` milliseconds and runs all due callbacks in chronological order. */
  advanceBy(ms: number): void {
    if (ms < 0 || !Number.isFinite(ms)) {
      throw new Error(`Invalid advanceBy duration: ${ms}`);
    }
    this.advanceTo(this.currentTime + ms);
  }

  /** Advances simulated time to `targetMs` and runs all due callbacks in chronological order. */
  advanceTo(targetMs: number): void {
    if (targetMs < this.currentTime || !Number.isFinite(targetMs)) {
      throw new Error(`Cannot advance time backwards from ${this.currentTime} to ${targetMs}`);
    }

    while (true) {
      let nextTask: ScheduledTask | undefined;
      for (const task of this.tasks.values()) {
        if (task.runAt <= targetMs) {
          if (
            !nextTask ||
            task.runAt < nextTask.runAt ||
            (task.runAt === nextTask.runAt && task.id < nextTask.id)
          ) {
            nextTask = task;
          }
        }
      }

      if (!nextTask) {
        break;
      }

      this.tasks.delete(nextTask.id);
      if (nextTask.runAt > this.currentTime) {
        this.currentTime = nextTask.runAt;
      }
      nextTask.callback();
    }

    this.currentTime = targetMs;
  }

  /** Returns the number of currently scheduled pending timers. */
  pendingCount(): number {
    return this.tasks.size;
  }
}
