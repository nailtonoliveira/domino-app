import {
  WS_ERROR_CODES,
  type ModeId,
  type RoomCode,
  type RoomMessage,
  type RoomOptionValues,
  type SetConfigMessage,
  type SwapSeatsMessage,
} from '@domino/protocol';
import { applyOptions, type AidsConfig, type RuleSet } from '@domino/rules';
import type { ServerConfig } from '../config.js';
import type { ModeRepository } from '../infra/mode-repository.js';
import type { PlayerRecord, Repository, RoomRecord } from '../infra/repository.js';
import type { Scheduler, TimerHandle } from '../infra/scheduler.js';
import type { ConnectionRegistry } from '../ws/connection-registry.js';
import { WsActionError, type AuthenticatedContext } from '../ws/gateway.js';
import {
  buildEffectiveRulesSummary,
  buildRoomSnapshot,
  closeConnectionCleanly,
  deriveLegacyGameConfig,
  extractDefaultOptions,
  findActivePublishedMode,
  mergeRoomOptions,
  pickNextHost,
  validateRoomStartRules,
  type RoomSnapshotModeContext,
} from './room-snapshot.js';

/** Configuration and hooks for `LobbyService`. */
export interface LobbyServiceOptions {
  repo: Repository;
  modeRepository: ModeRepository;
  connections: ConnectionRegistry;
  scheduler: Scheduler;
  config: Pick<ServerConfig, 'reconnectGraceSeconds' | 'hostMigrateSeconds'>;
  onStartGame?: (room: RoomRecord, players: PlayerRecord[]) => Promise<void> | void;
  onRoomDeleted?: (roomCode: RoomCode) => Promise<void> | void;
  onPlayingLeave?: (ctx: AuthenticatedContext, room: RoomRecord) => Promise<void> | void;
}

/**
 * Manages lobby room snapshots, configuration, seat swaps, host migration,
 * intentional leave, absent-player lobby eviction, and game start transitions.
 */
export class LobbyService {
  private readonly repo: Repository;
  private readonly modeRepository: ModeRepository;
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
    this.modeRepository = options.modeRepository;
    this.connections = options.connections;
    this.scheduler = options.scheduler;
    this.hostMigrateMs = options.config.hostMigrateSeconds * 1_000;
    this.lobbyDisconnectMs = options.config.reconnectGraceSeconds * 1_000;
    this.onStartGame = options.onStartGame;
    this.onRoomDeleted = options.onRoomDeleted;
    this.onPlayingLeave = options.onPlayingLeave;
  }

  /** Builds a public v2 `RoomMessage` snapshot sorted by seat without any secrets, RuleSet, or binds. */
  toRoomSnapshot(
    room: RoomRecord,
    players: readonly PlayerRecord[],
    modeContext?: RoomSnapshotModeContext,
  ): RoomMessage {
    return buildRoomSnapshot(room, players, modeContext);
  }

  /** Broadcasts the current `room` snapshot to all connected players in `roomCode`. */
  async broadcastRoom(roomCode: RoomCode): Promise<number> {
    const room = await this.repo.getRoom(roomCode);
    if (!room) {
      return 0;
    }
    const [players, modeContext] = await Promise.all([
      this.repo.getPlayersByRoom(roomCode),
      this.loadRoomModeContext(room),
    ]);
    const snapshot = this.toRoomSnapshot(room, players, modeContext);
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

    const requestedModeId = msg.config.modeId;
    const modeChanged = requestedModeId !== undefined && requestedModeId !== room.modeId;

    let nextModeId: ModeId;
    let nextModeVersion: number;
    let candidateOptions: RoomOptionValues;
    let effectiveRuleSet: RuleSet;

    if (modeChanged) {
      const activeMode = await findActivePublishedMode(this.modeRepository, requestedModeId);
      if (!activeMode) {
        throw new WsActionError(
          WS_ERROR_CODES.MODE_NOT_FOUND,
          `Game mode "${requestedModeId}" was not found`,
        );
      }

      nextModeId = activeMode.mode.id;
      nextModeVersion = activeMode.version.version;
      candidateOptions = mergeRoomOptions(
        extractDefaultOptions(activeMode.version.ruleSet),
        msg.config.options,
      );

      const applied = applyOptions(activeMode.version.ruleSet, candidateOptions);
      if (!applied.ok) {
        throw new WsActionError(
          WS_ERROR_CODES.INVALID_OPTIONS,
          applied.errors[0]?.message ?? 'Invalid room options',
        );
      }
      effectiveRuleSet = applied.ruleSet;
    } else {
      if (!room.modeId || room.modeVersion === null) {
        throw new WsActionError(
          WS_ERROR_CODES.MODE_NOT_FOUND,
          'Room has no associated game mode',
        );
      }

      const pinned = await this.modeRepository.getPublishedVersion(room.modeId, room.modeVersion);
      if (!pinned || pinned.status !== 'published') {
        throw new WsActionError(
          WS_ERROR_CODES.MODE_NOT_FOUND,
          `Game mode "${room.modeId}" version ${room.modeVersion} was not found`,
        );
      }

      nextModeId = room.modeId;
      nextModeVersion = room.modeVersion;
      const baseOptions = mergeRoomOptions(
        extractDefaultOptions(pinned.ruleSet),
        room.options ?? undefined,
      );
      candidateOptions = mergeRoomOptions(baseOptions, msg.config.options);

      const applied = applyOptions(pinned.ruleSet, candidateOptions);
      if (!applied.ok) {
        throw new WsActionError(
          WS_ERROR_CODES.INVALID_OPTIONS,
          applied.errors[0]?.message ?? 'Invalid room options',
        );
      }
      effectiveRuleSet = applied.ruleSet;
    }

    let nextTeamMode = msg.config.teamMode ?? room.config.teamMode;
    if (msg.config.teamMode !== undefined) {
      if (!effectiveRuleSet.players.teamModes.includes(msg.config.teamMode)) {
        throw new WsActionError(
          WS_ERROR_CODES.INVALID_OPTIONS,
          `Team mode "${msg.config.teamMode}" is not supported by mode "${nextModeId}"`,
        );
      }
    } else if (modeChanged && !effectiveRuleSet.players.teamModes.includes(nextTeamMode)) {
      nextTeamMode = effectiveRuleSet.players.teamModes[0]!;
    }

    const nextAids: AidsConfig = {
      ...room.config.aids,
      ...(msg.config.aids ?? {}),
    };
    const nextConfig = deriveLegacyGameConfig(effectiveRuleSet, nextTeamMode, nextAids);

    const now = this.scheduler.now();
    await this.repo.updateRoom(ctx.roomCode, {
      modeId: nextModeId,
      modeVersion: nextModeVersion,
      options: candidateOptions,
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
      closeConnectionCleanly(this.connections, ctx);
      return;
    }

    if (room.status !== 'lobby') {
      if (this.onPlayingLeave) {
        await this.onPlayingLeave(ctx, room);
        return;
      }
      closeConnectionCleanly(this.connections, ctx);
      return;
    }

    await this.repo.removePlayerByTokenHash(ctx.tokenHash);
    closeConnectionCleanly(this.connections, ctx);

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

    if (!room.modeId || room.modeVersion === null) {
      throw new WsActionError(
        WS_ERROR_CODES.MODE_NOT_FOUND,
        'Room has no associated game mode',
      );
    }

    const pinned = await this.modeRepository.getPublishedVersion(room.modeId, room.modeVersion);
    if (!pinned || pinned.status !== 'published') {
      throw new WsActionError(
        WS_ERROR_CODES.MODE_NOT_FOUND,
        `Game mode "${room.modeId}" version ${room.modeVersion} was not found`,
      );
    }

    const applied = applyOptions(pinned.ruleSet, room.options ?? {});
    if (!applied.ok) {
      throw new WsActionError(
        WS_ERROR_CODES.INVALID_OPTIONS,
        applied.errors[0]?.message ?? 'Invalid room options',
      );
    }

    const startError = validateRoomStartRules(
      applied.ruleSet,
      room.config.teamMode,
      players.length,
    );
    if (startError) {
      throw new WsActionError(startError.code, startError.message);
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

  private async loadRoomModeContext(room: RoomRecord): Promise<RoomSnapshotModeContext | undefined> {
    if (!room.modeId || room.modeVersion === null) {
      return undefined;
    }

    const [version, mode] = await Promise.all([
      this.modeRepository.getPublishedVersion(room.modeId, room.modeVersion),
      this.modeRepository.getMode(room.modeId),
    ]);
    if (!version || version.status !== 'published') {
      return undefined;
    }

    const applied = applyOptions(version.ruleSet, room.options ?? {});
    const effectiveRuleSet = applied.ok ? applied.ruleSet : version.ruleSet;

    return {
      modeName: mode?.name ?? version.ruleSet.display.name ?? room.modeId,
      optionsSchema: version.optionsSchema,
      rulesSummary: buildEffectiveRulesSummary(version.rulesSummary, effectiveRuleSet),
    };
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
