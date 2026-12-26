import type { RoomCode } from '@domino/protocol';
import type { ServerConfig } from '../config.js';
import type { Repository } from './repository.js';
import type { Scheduler, TimerHandle } from './scheduler.js';

export const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;
export const DEFAULT_EMPTY_LOBBY_TTL_MS = 600_000;

/** Configuration and dependencies for `RoomCleanupJob`. */
export interface RoomCleanupJobOptions {
  repo: Repository;
  scheduler: Scheduler;
  config: Pick<ServerConfig, 'roomRetentionHours'>;
  onRoomDeleted?: (code: RoomCode) => Promise<void> | void;
  intervalMs?: number;
  emptyLobbyTtlMs?: number;
}

/**
 * Periodically purges expired rooms and their dependent records:
 * 1. Any room older than `ROOM_RETENTION_HOURS`.
 * 2. Any `lobby` room with 0 connected players idle for `emptyLobbyTtlMs` (default 10 min).
 */
export class RoomCleanupJob {
  private readonly repo: Repository;
  private readonly scheduler: Scheduler;
  private readonly retentionMs: number;
  private readonly intervalMs: number;
  private readonly emptyLobbyTtlMs: number;
  private readonly onRoomDeleted?: (code: RoomCode) => Promise<void> | void;

  private running = false;
  private timerHandle: TimerHandle | undefined;
  private queue: Promise<RoomCode[]> = Promise.resolve([]);

  constructor(options: RoomCleanupJobOptions) {
    this.repo = options.repo;
    this.scheduler = options.scheduler;
    this.retentionMs = options.config.roomRetentionHours * 3_600_000;
    this.intervalMs = options.intervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    this.emptyLobbyTtlMs = options.emptyLobbyTtlMs ?? DEFAULT_EMPTY_LOBBY_TTL_MS;
    this.onRoomDeleted = options.onRoomDeleted;
  }

  /** Starts the periodic cleanup schedule (idempotent). */
  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext();
  }

  /** Stops the periodic cleanup schedule and cancels any pending timer. */
  stop(): void {
    this.running = false;
    if (this.timerHandle !== undefined) {
      this.scheduler.clearTimeout(this.timerHandle);
      this.timerHandle = undefined;
    }
  }

  /** Executes a single cleanup sweep immediately and returns the deleted room codes. */
  runOnce(): Promise<RoomCode[]> {
    const runAt = this.scheduler.now();
    return this.enqueueSweep(runAt, false);
  }

  /** Waits for any currently queued cleanup sweeps to finish. */
  flush(): Promise<void> {
    return this.queue.then(
      () => undefined,
      () => undefined,
    );
  }

  private scheduleNext(): void {
    if (!this.running) {
      return;
    }
    if (this.timerHandle !== undefined) {
      this.scheduler.clearTimeout(this.timerHandle);
    }
    this.timerHandle = this.scheduler.setTimeout(() => {
      this.timerHandle = undefined;
      if (!this.running) {
        return;
      }
      const tickAt = this.scheduler.now();
      this.scheduleNext();
      void this.enqueueSweep(tickAt, true).catch(() => {});
    }, this.intervalMs);
  }

  private enqueueSweep(now: number, onlyWhileRunning: boolean): Promise<RoomCode[]> {
    const next = this.queue.then(
      () => {
        if (onlyWhileRunning && !this.running) {
          return [];
        }
        return this.executeCleanup(now);
      },
      () => {
        if (onlyWhileRunning && !this.running) {
          return [];
        }
        return this.executeCleanup(now);
      },
    );
    this.queue = next;
    return next;
  }

  private async executeCleanup(now: number): Promise<RoomCode[]> {
    const rooms = await this.repo.listRooms();
    const deleted: RoomCode[] = [];

    for (const room of rooms) {
      const roomActivityAt = Math.max(room.updatedAt, room.lastActivityAt);
      const roomAgeMs = now - roomActivityAt;
      let shouldDelete = roomAgeMs >= this.retentionMs;

      if (!shouldDelete && room.status === 'lobby') {
        const players = await this.repo.getPlayersByRoom(room.code);
        const connectedCount = players.filter((player) => player.connected).length;
        if (connectedCount === 0) {
          const lastPlayerSeenAt = players.reduce(
            (latest, player) => Math.max(latest, player.lastSeenAt),
            roomActivityAt,
          );
          if (now - lastPlayerSeenAt >= this.emptyLobbyTtlMs) {
            shouldDelete = true;
          }
        }
      }

      if (!shouldDelete) {
        continue;
      }

      const removed = await this.repo.deleteRoom(room.code);
      if (removed) {
        deleted.push(room.code);
        await this.onRoomDeleted?.(room.code);
      }
    }

    return deleted;
  }
}
