import { randomUUID } from 'node:crypto';
import {
  CHAT_MAX_LENGTH,
  PROTOCOL_VERSION,
  WS_ERROR_CODES,
  type ChatClientMessage,
  type ChatServerMessage,
  type RoomCode,
} from '@domino/protocol';
import type { Seat } from '@domino/rules';
import type { Clock } from '../infra/rate-limiter.js';
import type { Repository } from '../infra/repository.js';
import type { ConnectionRegistry } from '../ws/connection-registry.js';
import { WsActionError, type AuthenticatedContext } from '../ws/gateway.js';

export const CHAT_RATE_LIMIT = {
  burst: 3,
  refillPerSecond: 1,
} as const;

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/g;

interface TokenBucketState {
  tokens: number;
  lastRefillAt: number;
}

/** Configuration and optional overrides for `ChatService`. */
export interface ChatServiceOptions {
  repo: Repository;
  connections: ConnectionRegistry;
  clock?: Clock;
  generateId?: () => string;
  burst?: number;
  refillPerSecond?: number;
}

/** Strips ASCII control characters and trims surrounding whitespace without HTML-escaping. */
export function sanitizeChatText(raw: string): string {
  return raw.replace(CONTROL_CHAR_REGEX, '').trim();
}

/**
 * Ephemeral live room chat service.
 * Enforces per-(roomCode, seat) token-bucket rate limiting (1 msg/sec, burst 3),
 * strips control characters, preserves HTML/script payloads as plain text, and stores no history.
 */
export class ChatService {
  private readonly repo: Repository;
  private readonly connections: ConnectionRegistry;
  private readonly clock: Clock;
  private readonly generateId: () => string;
  private readonly burst: number;
  private readonly refillRatePerMs: number;
  private readonly buckets = new Map<RoomCode, Map<Seat, TokenBucketState>>();

  constructor(options: ChatServiceOptions) {
    this.repo = options.repo;
    this.connections = options.connections;
    this.clock = options.clock ?? Date.now;
    this.generateId = options.generateId ?? randomUUID;
    this.burst = options.burst ?? CHAT_RATE_LIMIT.burst;
    const refillPerSecond = options.refillPerSecond ?? CHAT_RATE_LIMIT.refillPerSecond;
    this.refillRatePerMs = refillPerSecond / 1_000;
  }

  /** Validates, rate-limits, and broadcasts a live `chat` message to all connected players in the room. */
  async handleChat(ctx: AuthenticatedContext, msg: ChatClientMessage): Promise<void> {
    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      throw new WsActionError(WS_ERROR_CODES.UNAUTHORIZED, 'Room not found');
    }

    const sanitized = sanitizeChatText(msg.text);
    if (sanitized.length < 1 || sanitized.length > CHAT_MAX_LENGTH) {
      throw new WsActionError(
        WS_ERROR_CODES.INVALID_MESSAGE,
        `Chat message must be between 1 and ${CHAT_MAX_LENGTH} characters`,
      );
    }

    const now = this.clock();
    if (!this.consumeToken(ctx.roomCode, ctx.seat, now)) {
      throw new WsActionError(WS_ERROR_CODES.RATE_LIMITED, 'Chat rate limit exceeded');
    }

    const payload: ChatServerMessage = {
      v: PROTOCOL_VERSION,
      t: 'chat',
      id: this.generateId(),
      seat: ctx.seat,
      nickname: ctx.nickname,
      text: sanitized,
      ts: now,
    };

    this.connections.broadcast(ctx.roomCode, payload);
  }

  /** Releases per-seat rate-limiter state when a room is deleted. */
  cleanupRoom(roomCode: RoomCode): void {
    this.buckets.delete(roomCode);
  }

  private consumeToken(roomCode: RoomCode, seat: Seat, now: number): boolean {
    let roomBuckets = this.buckets.get(roomCode);
    if (!roomBuckets) {
      roomBuckets = new Map<Seat, TokenBucketState>();
      this.buckets.set(roomCode, roomBuckets);
    }

    let bucket = roomBuckets.get(seat);
    if (!bucket) {
      bucket = {
        tokens: this.burst,
        lastRefillAt: now,
      };
    } else {
      const elapsedMs = Math.max(0, now - bucket.lastRefillAt);
      const refilled = bucket.tokens + elapsedMs * this.refillRatePerMs;
      bucket.tokens = Math.min(this.burst, refilled);
      bucket.lastRefillAt = now;
    }

    if (bucket.tokens < 1) {
      roomBuckets.set(seat, bucket);
      return false;
    }

    bucket.tokens -= 1;
    roomBuckets.set(seat, bucket);
    return true;
  }
}
