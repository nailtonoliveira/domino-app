import {
  GameConfigSchema,
  MAX_PLAYERS,
  PROTOCOL_VERSION,
  WS_ERROR_CODES,
  type RoomCode,
  type RoomMessage,
  type RoomPlayer,
  type SetConfigMessage,
  type SwapSeatsMessage,
} from '@domino/protocol';
import { deriveHandSize, validateConfig, type GameConfig, type Seat } from '@domino/rules';
import type { ServerConfig } from '../config.js';
import type { PlayerRecord, Repository, RoomRecord } from '../infra/repository.js';
import type { Scheduler, TimerHandle } from '../infra/scheduler.js';
import {
  WS_READY_STATE_CONNECTING,
  WS_READY_STATE_OPEN,
  type ConnectionRegistry,
} from '../ws/connection-registry.js';
import { WS_CLOSE_CODES, WsActionError, type AuthenticatedContext } from '../ws/gateway.js';

/** Configuration and hooks for `LobbyService`. */
export interface LobbyServiceOptions {
  repo: Repository;
  connections: ConnectionRegistry;
  scheduler: Scheduler;
  config: Pick<ServerConfig, 'reconnectGraceSeconds' | 'hostMigrateSeconds'>;
  onStartGame?: (room: RoomRecord, players: PlayerRecord[]) => Promise<void> | void;
  onRoomDeleted?: (roomCode: RoomCode) => Promise<void> | void;
  onPlayingLeave?: (ctx: AuthenticatedContext, room: RoomRecord) => Promise<void> | void;
}

function teamForSeat(teamMode: GameConfig['teamMode'], seat: Seat): number | null {
  if (teamMode !== 'pairs') {
    return null;
  }
  return seat % 2 === 0 ? 0 : 1;
}

function pickNextHost(players: readonly PlayerRecord[]): PlayerRecord | undefined {
  const sorted = [...players].sort((a, b) => a.seat - b.seat);
  return sorted.find((player) => player.connected) ?? sorted[0];
}

function mergeUpdatedConfig(current: GameConfig, patch: SetConfigMessage['config']): GameConfig {
  const drawEnabled = patch.drawEnabled ?? current.drawEnabled;
  const handSize =
    patch.handSize ??
    (patch.drawEnabled !== undefined && patch.drawEnabled !== current.drawEnabled
      ? deriveHandSize(drawEnabled)
      : current.handSize);

  const merged: GameConfig = {
    ...current,
    ...patch,
    drawEnabled,
    handSize,
    aids: {
      ...current.aids,
      ...patch.aids,
    },
  };

  const parsed = GameConfigSchema.safeParse(merged);
  if (!parsed.success) {
    throw new WsActionError(WS_ERROR_CODES.INVALID_MESSAGE, 'Invalid room configuration');
  }
  return parsed.data;
}

/**
 * Manages lobby room snapshots, configuration, seat swaps, host migration,
 * intentional leave, absent-player lobby eviction, and game start transitions.
 */
export class LobbyService {
  private readonly repo: Repository;
  private readonly connections: ConnectionRegistry;
  private readonly scheduler: Scheduler;
  private readonly hostMigrateMs: number;
  private readonly lobbyDisconnectMs: number;
  private readonly onStartGame?: (room: RoomRecord, players: PlayerRecord[]) => Promise<void> | void;
  private readonly onRoomDeleted?: (roomCode: RoomCode) => Promise<void> | void;
  private readonly onPlayingLeave?: (ctx: AuthenticatedContext, room: RoomRecord) => Promise<void> | void;

  private readonly hostMigrateTimers = new Map<RoomCode, TimerHandle>();
  private readonly lobbyRemoveTimers = new Map<
    string,
    { roomCode: RoomCode; handle: TimerHandle }
  >();

  constructor(options: LobbyServiceOptions) {
    this.repo = options.repo;
    this.connections = options.connections;
    this.scheduler = options.scheduler;
    this.hostMigrateMs = options.config.hostMigrateSeconds * 1_000;
    this.lobbyDisconnectMs = options.config.reconnectGraceSeconds * 1_000;
    this.onStartGame = options.onStartGame;
    this.onRoomDeleted = options.onRoomDeleted;
    this.onPlayingLeave = options.onPlayingLeave;
  }

  /** Builds a public `RoomMessage` snapshot sorted by seat without any secrets. */
  toRoomSnapshot(room: RoomRecord, players: readonly PlayerRecord[]): RoomMessage {
    const sortedPlayers = [...players].sort((a, b) => a.seat - b.seat);
    const roomPlayers: RoomPlayer[] = sortedPlayers.map((player) => ({
      seat: player.seat,
      nickname: player.nickname,
      connected: player.connected,
      team: teamForSeat(room.config.teamMode, player.seat),
    }));

    return {
      v: PROTOCOL_VERSION,
      t: 'room',
      code: room.code,
      status: room.status,
      hostSeat: room.hostSeat,
      config: structuredClone(room.config),
      players: roomPlayers,
      maxPlayers: MAX_PLAYERS,
    };
  }

  /** Broadcasts the current `room` snapshot to all connected players in `roomCode`. */
  async broadcastRoom(roomCode: RoomCode): Promise<number> {
    const room = await this.repo.getRoom(roomCode);
    if (!room) {
      return 0;
    }
    const players = await this.repo.getPlayersByRoom(roomCode);
    const snapshot = this.toRoomSnapshot(room, players);
    return this.connections.broadcast(roomCode, snapshot);
  }

  /** Handles an authenticated WS connection: cancels removal/migration timers and broadcasts `room`. */
  async handleConnect(ctx: AuthenticatedContext): Promise<void> {
    this.clearLobbyRemoveTimer(ctx.tokenHash);

    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      return;
    }

    if (room.hostSeat === ctx.seat) {
      this.clearHostMigrateTimer(ctx.roomCode);
    }

    const now = this.scheduler.now();
    await this.repo.updatePlayerByTokenHash(ctx.tokenHash, {
      connected: true,
      lastSeenAt: now,
    });
    await this.repo.updateRoom(ctx.roomCode, {
      updatedAt: room.updatedAt,
      lastActivityAt: now,
    });

    await this.broadcastRoom(ctx.roomCode);
  }

  /**
   * Handles a player WS disconnect: broadcasts `room` and, if still in `lobby`,
   * schedules host migration (15 s default) and absent-player removal (60 s default).
   */
  async handleDisconnect(ctx: AuthenticatedContext): Promise<void> {
    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      return;
    }

    const player = await this.repo.getPlayerByTokenHash(ctx.tokenHash);
    if (!player) {
      return;
    }

    const now = this.scheduler.now();
    if (player.connected) {
      await this.repo.updatePlayerByTokenHash(ctx.tokenHash, {
        connected: false,
        lastSeenAt: now,
      });
    }

    await this.broadcastRoom(ctx.roomCode);

    if (room.status !== 'lobby') {
      return;
    }

    if (player.seat === room.hostSeat) {
      this.scheduleHostMigration(ctx.roomCode);
    }
    this.scheduleLobbyRemoval(ctx.roomCode, ctx.tokenHash);
  }

  /** Updates room configuration (host-only, lobby-only) and broadcasts `room`. */
  async handleSetConfig(ctx: AuthenticatedContext, msg: SetConfigMessage): Promise<void> {
    const room = await this.requireLobbyHost(ctx, 'Configuration can only be changed in the lobby');
    const nextConfig = mergeUpdatedConfig(room.config, msg.config);

    const now = this.scheduler.now();
    await this.repo.updateRoom(ctx.roomCode, {
      config: nextConfig,
      updatedAt: now,
      lastActivityAt: now,
    });

    await this.broadcastRoom(ctx.roomCode);
  }

  /** Swaps two seats (host-only, lobby-only), updates `hostSeat` and WS seat routing, and broadcasts `room`. */
  async handleSwapSeats(ctx: AuthenticatedContext, msg: SwapSeatsMessage): Promise<void> {
    const room = await this.requireLobbyHost(ctx, 'Seats can only be swapped in the lobby');

    const { seatA, seatB } = msg;
    if (seatA === seatB) {
      await this.broadcastRoom(ctx.roomCode);
      return;
    }

    const players = await this.repo.getPlayersByRoom(ctx.roomCode);
    const playerA = players.find((player) => player.seat === seatA);
    const playerB = players.find((player) => player.seat === seatB);

    if (!playerA && !playerB) {
      throw new WsActionError(
        WS_ERROR_CODES.INVALID_MESSAGE,
        'At least one seat must be occupied to swap',
      );
    }

    if (playerA) {
      await this.repo.updatePlayerByTokenHash(playerA.tokenHash, { seat: seatB });
    }
    if (playerB) {
      await this.repo.updatePlayerByTokenHash(playerB.tokenHash, { seat: seatA });
    }

    let nextHostSeat = room.hostSeat;
    if (room.hostSeat === seatA) {
      nextHostSeat = seatB;
    } else if (room.hostSeat === seatB) {
      nextHostSeat = seatA;
    }

    const now = this.scheduler.now();
    await this.repo.updateRoom(ctx.roomCode, {
      hostSeat: nextHostSeat,
      updatedAt: now,
      lastActivityAt: now,
    });

    this.connections.swapSeats(ctx.roomCode, seatA, seatB);
    await this.broadcastRoom(ctx.roomCode);
  }

  /** Handles intentional `leave`: removes player from lobby, migrates host or deletes empty room. */
  async handleLeave(ctx: AuthenticatedContext): Promise<void> {
    this.clearLobbyRemoveTimer(ctx.tokenHash);

    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      this.closeConnectionCleanly(ctx);
      return;
    }

    if (room.status !== 'lobby') {
      if (this.onPlayingLeave) {
        await this.onPlayingLeave(ctx, room);
        return;
      }
      this.closeConnectionCleanly(ctx);
      return;
    }

    await this.repo.removePlayerByTokenHash(ctx.tokenHash);
    this.closeConnectionCleanly(ctx);

    const remaining = await this.repo.getPlayersByRoom(ctx.roomCode);
    if (remaining.length === 0) {
      this.cancelRoomTimers(ctx.roomCode);
      await this.repo.deleteRoom(ctx.roomCode);
      await this.onRoomDeleted?.(ctx.roomCode);
      return;
    }

    if (ctx.seat === room.hostSeat) {
      this.clearHostMigrateTimer(ctx.roomCode);
      const nextHost = pickNextHost(remaining);
      if (nextHost) {
        const now = this.scheduler.now();
        await this.repo.updateRoom(ctx.roomCode, {
          hostSeat: nextHost.seat,
          updatedAt: now,
          lastActivityAt: now,
        });
      }
    }

    await this.broadcastRoom(ctx.roomCode);
  }

  /** Validates rules config against player count and transitions room from `lobby` to `playing`. */
  async handleStart(ctx: AuthenticatedContext): Promise<void> {
    const room = await this.requireLobbyHost(ctx, 'Game has already started');
    const players = await this.repo.getPlayersByRoom(ctx.roomCode);

    const errors = validateConfig(room.config, players.length);
    if (errors.length > 0) {
      const first = errors[0]!;
      throw new WsActionError(first.code, first.message);
    }

    this.cancelRoomTimers(ctx.roomCode);

    const now = this.scheduler.now();
    const updatedRoom = await this.repo.updateRoom(ctx.roomCode, {
      status: 'playing',
      updatedAt: now,
      lastActivityAt: now,
    });

    await this.broadcastRoom(ctx.roomCode);
    await this.onStartGame?.(updatedRoom ?? room, players);
  }

  /** Cancels all pending lobby timers for `roomCode`. */
  cancelRoomTimers(roomCode: RoomCode): void {
    this.clearHostMigrateTimer(roomCode);
    for (const [tokenHash, entry] of this.lobbyRemoveTimers.entries()) {
      if (entry.roomCode === roomCode) {
        this.scheduler.clearTimeout(entry.handle);
        this.lobbyRemoveTimers.delete(tokenHash);
      }
    }
  }

  private async requireLobbyHost(
    ctx: AuthenticatedContext,
    wrongPhaseMessage: string,
  ): Promise<RoomRecord> {
    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      throw new WsActionError(WS_ERROR_CODES.UNAUTHORIZED, 'Room not found');
    }
    if (room.status !== 'lobby') {
      throw new WsActionError(WS_ERROR_CODES.WRONG_PHASE, wrongPhaseMessage);
    }
    if (ctx.seat !== room.hostSeat) {
      throw new WsActionError(WS_ERROR_CODES.NOT_HOST, 'Only the host can perform this action');
    }
    return room;
  }

  private closeConnectionCleanly(ctx: AuthenticatedContext): void {
    this.connections.unregister(ctx.roomCode, ctx.seat, ctx.connection);
    try {
      if (
        ctx.connection.socket.readyState === WS_READY_STATE_OPEN ||
        ctx.connection.socket.readyState === WS_READY_STATE_CONNECTING
      ) {
        ctx.connection.socket.close(WS_CLOSE_CODES.NORMAL, 'LEFT_ROOM');
      }
    } catch {
      // Ignore socket close errors on already-closing connections.
    }
  }

  private scheduleHostMigration(roomCode: RoomCode): void {
    this.clearHostMigrateTimer(roomCode);
    const handle = this.scheduler.setTimeout(() => {
      this.hostMigrateTimers.delete(roomCode);
      void this.runHostMigration(roomCode).catch(() => {});
    }, this.hostMigrateMs);
    this.hostMigrateTimers.set(roomCode, handle);
  }

  private async runHostMigration(roomCode: RoomCode): Promise<void> {
    const room = await this.repo.getRoom(roomCode);
    if (!room || room.status !== 'lobby') {
      return;
    }

    const players = await this.repo.getPlayersByRoom(roomCode);
    const currentHost = players.find((player) => player.seat === room.hostSeat);
    if (currentHost?.connected) {
      return;
    }

    const connectedCandidate = [...players]
      .filter((player) => player.connected)
      .sort((a, b) => a.seat - b.seat)[0];

    if (!connectedCandidate || connectedCandidate.seat === room.hostSeat) {
      return;
    }

    const now = this.scheduler.now();
    await this.repo.updateRoom(roomCode, {
      hostSeat: connectedCandidate.seat,
      updatedAt: now,
      lastActivityAt: now,
    });
    await this.broadcastRoom(roomCode);
  }

  private scheduleLobbyRemoval(roomCode: RoomCode, tokenHash: string): void {
    this.clearLobbyRemoveTimer(tokenHash);
    const handle = this.scheduler.setTimeout(() => {
      this.lobbyRemoveTimers.delete(tokenHash);
      void this.runLobbyRemoval(roomCode, tokenHash).catch(() => {});
    }, this.lobbyDisconnectMs);
    this.lobbyRemoveTimers.set(tokenHash, { roomCode, handle });
  }

  private async runLobbyRemoval(roomCode: RoomCode, tokenHash: string): Promise<void> {
    const room = await this.repo.getRoom(roomCode);
    if (!room || room.status !== 'lobby') {
      return;
    }

    const player = await this.repo.getPlayerByTokenHash(tokenHash);
    if (!player || player.roomCode !== roomCode || player.connected) {
      return;
    }

    if (this.connections.getConnection(roomCode, player.seat)?.tokenHash === tokenHash) {
      return;
    }

    await this.repo.removePlayerByTokenHash(tokenHash);
    const remaining = await this.repo.getPlayersByRoom(roomCode);

    if (remaining.length === 0) {
      this.cancelRoomTimers(roomCode);
      await this.repo.deleteRoom(roomCode);
      await this.onRoomDeleted?.(roomCode);
      return;
    }

    if (player.seat === room.hostSeat) {
      this.clearHostMigrateTimer(roomCode);
      const nextHost = pickNextHost(remaining);
      if (nextHost && nextHost.seat !== room.hostSeat) {
        const now = this.scheduler.now();
        await this.repo.updateRoom(roomCode, {
          hostSeat: nextHost.seat,
          updatedAt: now,
          lastActivityAt: now,
        });
      }
    }

    await this.broadcastRoom(roomCode);
  }

  private clearHostMigrateTimer(roomCode: RoomCode): void {
    const handle = this.hostMigrateTimers.get(roomCode);
    if (handle !== undefined) {
      this.scheduler.clearTimeout(handle);
      this.hostMigrateTimers.delete(roomCode);
    }
  }

  private clearLobbyRemoveTimer(tokenHash: string): void {
    const entry = this.lobbyRemoveTimers.get(tokenHash);
    if (entry !== undefined) {
      this.scheduler.clearTimeout(entry.handle);
      this.lobbyRemoveTimers.delete(tokenHash);
    }
  }
}
