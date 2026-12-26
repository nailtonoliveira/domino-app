import {
  PROTOCOL_VERSION,
  WS_ERROR_CODES,
  type EventMessage,
  type GameEvent,
  type GameMessage,
  type PlayMessage,
  type PresenceMessage,
  type RoomCode,
} from '@domino/protocol';
import {
  applyActionV2,
  applyOptions,
  createGameV2,
  DEFAULT_AIDS_CONFIG,
  endGameByAbandonV2,
  getOpenEnds,
  mulberry32,
  projectViewV2,
  RuleSetSchema,
  startNextRoundV2,
  type ActionV2,
  type AidsConfig,
  type GameEventV2,
  type GameStateV2,
  type Rng,
  type Seat,
} from '@domino/rules';
import type { ServerConfig } from '../config.js';
import type { ModeRepository } from '../infra/mode-repository.js';
import type { PlayerRecord, Repository, RoomRecord } from '../infra/repository.js';
import type { Scheduler, TimerHandle } from '../infra/scheduler.js';
import type { ConnectionRegistry } from '../ws/connection-registry.js';
import { WsActionError, type AuthenticatedContext } from '../ws/gateway.js';
import {
  buildRoomSnapshot,
  closeConnectionCleanly,
  loadRoomModeContext,
  pickNextHost,
} from './room-snapshot.js';

/** Configuration and dependencies for `GameSessionService`. */
export interface GameSessionServiceOptions {
  repo: Repository;
  modeRepository: ModeRepository;
  connections: ConnectionRegistry;
  scheduler: Scheduler;
  config: Pick<ServerConfig, 'reconnectGraceSeconds' | 'hostMigrateSeconds'>;
  seedGenerator?: () => number;
  onRoomDeleted?: (roomCode: RoomCode) => Promise<void> | void;
}

interface DisconnectTimerEntry {
  handle: TimerHandle;
  expiresAt: number;
}

interface ActiveSession {
  state: GameStateV2;
  aids: AidsConfig;
  seq: number;
  paused: boolean;
  disconnectTimers: Map<Seat, DisconnectTimerEntry>;
  hostMigrateTimer?: TimerHandle;
}

type SnapshotParseResult =
  | { ok: true; state: GameStateV2 }
  | { ok: false; code: typeof WS_ERROR_CODES.LEGACY_GAME_UNSUPPORTED; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidSeat(value: unknown): value is Seat {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function isValidPlacedShape(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.pieceId === 'string' &&
    typeof value.flipped === 'boolean'
  );
}

function parseGameSnapshotState(raw: unknown): SnapshotParseResult {
  const legacyError = (): SnapshotParseResult => ({
    ok: false,
    code: WS_ERROR_CODES.LEGACY_GAME_UNSUPPORTED,
    message: 'Saved game snapshot uses an unsupported legacy format',
  });

  if (!isRecord(raw) || raw.schemaVersion !== 2) {
    return legacyError();
  }

  if (typeof raw.seq !== 'number' || !Number.isInteger(raw.seq) || raw.seq < 0) {
    return legacyError();
  }
  if (raw.phase !== 'playing' && raw.phase !== 'round-over' && raw.phase !== 'game-over') {
    return legacyError();
  }
  if (typeof raw.round !== 'number' || !Number.isInteger(raw.round) || raw.round < 1) {
    return legacyError();
  }
  if (raw.teamMode !== 'individual' && raw.teamMode !== 'pairs') {
    return legacyError();
  }
  if (!Array.isArray(raw.seatsPresent) || raw.seatsPresent.length === 0 || !raw.seatsPresent.every(isValidSeat)) {
    return legacyError();
  }
  if (!isValidSeat(raw.starterSeat)) {
    return legacyError();
  }
  if (raw.turnSeat !== null && !isValidSeat(raw.turnSeat)) {
    return legacyError();
  }
  if (typeof raw.isResetRound !== 'boolean') {
    return legacyError();
  }

  const parsedRuleSet = RuleSetSchema.safeParse(raw.ruleSet);
  if (!parsedRuleSet.success) {
    return legacyError();
  }

  if (!isRecord(raw.hands)) {
    return legacyError();
  }
  for (const seat of [0, 1, 2, 3] as const) {
    const hand = raw.hands[String(seat)];
    if (!Array.isArray(hand) || !hand.every((piece) => typeof piece === 'string')) {
      return legacyError();
    }
  }

  if (!Array.isArray(raw.boneyard) || !raw.boneyard.every((piece) => typeof piece === 'string')) {
    return legacyError();
  }

  if (!isRecord(raw.board) || 'chain' in raw.board || 'ends' in raw.board) {
    return legacyError();
  }
  if (typeof raw.board.spinner !== 'boolean') {
    return legacyError();
  }
  if (raw.board.center !== null && !isValidPlacedShape(raw.board.center)) {
    return legacyError();
  }
  if (!isRecord(raw.board.arms)) {
    return legacyError();
  }
  for (const arm of ['left', 'right', 'up', 'down'] as const) {
    const armPieces = raw.board.arms[arm];
    if (!Array.isArray(armPieces) || !armPieces.every(isValidPlacedShape)) {
      return legacyError();
    }
  }

  if (!Array.isArray(raw.scores)) {
    return legacyError();
  }
  if (!isRecord(raw.passChain) || typeof raw.passChain.consecutivePasses !== 'number') {
    return legacyError();
  }
  if (!isRecord(raw.roundBonusTotals)) {
    return legacyError();
  }

  return {
    ok: true,
    state: structuredClone(raw as unknown as GameStateV2),
  };
}

function toGameMessage(state: GameStateV2, seat: Seat, aids: AidsConfig): GameMessage {
  return {
    v: PROTOCOL_VERSION,
    t: 'game',
    ...projectViewV2(state, seat, aids),
  };
}

function toProtocolEvents(events: readonly GameEventV2[], state: GameStateV2): GameEvent[] {
  return events.map((ev): GameEvent => {
    switch (ev.type) {
      case 'round-started':
        return { type: 'round-started', round: ev.round, starterSeat: ev.starterSeat };
      case 'played':
        return { type: 'played', seat: ev.seat, pieceId: ev.pieceId, arm: ev.arm };
      case 'drew':
        return { type: 'drew', seat: ev.seat };
      case 'passed':
        return { type: 'passed', seat: ev.seat };
      case 'scored': {
        const openEnds = getOpenEnds(state.board, state.ruleSet.spinner).map((end) => end.value);
        return {
          type: 'scored',
          seat: ev.seat,
          team: ev.team,
          points: ev.points,
          ends: openEnds.length > 0 ? openEnds : [0],
        };
      }
      case 'bonus':
        return {
          type: 'bonus',
          seat: ev.seat,
          team: ev.team,
          kind: ev.kind,
          points: ev.points,
          ...(ev.note !== undefined ? { note: ev.note } : {}),
        };
      case 'round-ended':
        return { type: 'round-ended', result: ev.result };
      case 'game-ended':
        return {
          type: 'game-ended',
          winners: ev.winners,
          finalScores: ev.finalScores,
          reason: ev.reason,
        };
    }
  });
}

/**
 * Authoritative v2 game session coordinator: wraps `@domino/rules` v2, persists snapshots
 * with embedded effective `RuleSet`, broadcasts per-seat filtered `PlayerViewV2`s and v2
 * `GameEvent`s, restores sessions after restarts (rejecting legacy v1 snapshots cleanly),
 * and handles mid-game disconnect grace windows, host migration, and abandonment.
 */
export class GameSessionService {
  private readonly repo: Repository;
  private readonly modeRepository: ModeRepository;
  private readonly connections: ConnectionRegistry;
  private readonly scheduler: Scheduler;
  private readonly reconnectGraceMs: number;
  private readonly hostMigrateMs: number;
  private readonly seedGenerator?: () => number;
  private readonly onRoomDeleted?: (roomCode: RoomCode) => Promise<void> | void;

  private readonly sessions = new Map<RoomCode, ActiveSession>();
  private readonly legacyRooms = new Set<RoomCode>();
  private disposed = false;

  constructor(options: GameSessionServiceOptions) {
    this.repo = options.repo;
    this.modeRepository = options.modeRepository;
    this.connections = options.connections;
    this.scheduler = options.scheduler;
    this.reconnectGraceMs = options.config.reconnectGraceSeconds * 1_000;
    this.hostMigrateMs = options.config.hostMigrateSeconds * 1_000;
    this.seedGenerator = options.seedGenerator;
    this.onRoomDeleted = options.onRoomDeleted;
  }

  /** Restores active (`playing` / `finished`) v2 sessions from persisted repository snapshots. */
  async restoreSessions(): Promise<number> {
    if (this.disposed) {
      return 0;
    }

    const rooms = await this.repo.listRooms();
    let restored = 0;

    for (const room of rooms) {
      if (room.status !== 'playing' && room.status !== 'finished') {
        continue;
      }
      if (this.sessions.has(room.code)) {
        continue;
      }

      const snapshot = await this.repo.getGameSnapshot(room.code);
      if (!snapshot) {
        continue;
      }

      const parsed = parseGameSnapshotState(snapshot.state);
      if (!parsed.ok) {
        this.legacyRooms.add(room.code);
        continue;
      }

      this.legacyRooms.delete(room.code);
      const players = await this.repo.getPlayersByRoom(room.code);
      const now = this.scheduler.now();
      const disconnectedSeats: Seat[] = [];

      for (const player of players) {
        const hasConn = this.connections.getConnection(room.code, player.seat) !== undefined;
        if (!hasConn) {
          disconnectedSeats.push(player.seat);
          if (player.connected) {
            await this.repo.updatePlayerByTokenHash(player.tokenHash, {
              connected: false,
              lastSeenAt: now,
            });
          }
        }
      }

      const paused =
        room.status === 'playing' &&
        parsed.state.phase !== 'game-over' &&
        disconnectedSeats.length > 0;

      const session: ActiveSession = {
        state: parsed.state,
        aids: structuredClone(room.config.aids),
        seq: parsed.state.seq,
        paused,
        disconnectTimers: new Map(),
      };
      this.sessions.set(room.code, session);

      if (paused) {
        for (const seat of disconnectedSeats) {
          this.scheduleDisconnectTimer(room.code, session, seat);
          if (seat === room.hostSeat && session.hostMigrateTimer === undefined) {
            this.scheduleHostMigration(room.code, session);
          }
        }
      }

      restored += 1;
    }

    return restored;
  }

  /** Initializes a new v2 game session from the room's pinned `(modeId, modeVersion)` and `options`. */
  async startGame(room: RoomRecord, players: readonly PlayerRecord[]): Promise<void> {
    const previous = this.sessions.get(room.code);
    if (previous) {
      this.clearSessionTimers(previous);
    }
    this.legacyRooms.delete(room.code);

    if (!room.modeId || room.modeVersion === null) {
      throw new WsActionError(
        WS_ERROR_CODES.MODE_NOT_FOUND,
        'Room has no associated game mode',
      );
    }

    const version = await this.modeRepository.getPublishedVersion(room.modeId, room.modeVersion);
    if (!version || version.status !== 'published') {
      throw new WsActionError(
        WS_ERROR_CODES.MODE_NOT_FOUND,
        `Game mode "${room.modeId}" version ${room.modeVersion} was not found`,
      );
    }

    const applied = applyOptions(version.ruleSet, room.options ?? {});
    if (!applied.ok) {
      throw new WsActionError(
        WS_ERROR_CODES.INVALID_OPTIONS,
        applied.errors[0]?.message ?? 'Invalid room options',
      );
    }

    const seatsPresent = [...players].map((player) => player.seat).sort((a, b) => a - b);
    const initialState = createGameV2(
      seatsPresent,
      room.config.teamMode,
      applied.ruleSet,
      this.createRng(),
    );
    const state: GameStateV2 = {
      ...initialState,
      seq: 1,
    };
    const aids = structuredClone(room.config.aids);

    const disconnectedSeats = players
      .filter(
        (player) =>
          !player.connected &&
          this.connections.getConnection(room.code, player.seat) === undefined,
      )
      .map((player) => player.seat);

    const session: ActiveSession = {
      state,
      aids,
      seq: state.seq,
      paused: disconnectedSeats.length > 0,
      disconnectTimers: new Map(),
    };
    this.sessions.set(room.code, session);

    const now = this.scheduler.now();
    await this.repo.updateRoom(room.code, {
      updatedAt: room.updatedAt,
      lastActivityAt: now,
    });
    await this.repo.saveGameSnapshot(room.code, state, now);

    this.sendGameViews(room.code, state, aids);
    this.broadcastEvents(
      room.code,
      state.seq,
      [{ type: 'round-started', round: state.round, starterSeat: state.starterSeat }],
      state,
    );

    for (const seat of disconnectedSeats) {
      const expiresAt = this.scheduleDisconnectTimer(room.code, session, seat);
      const presenceMsg: PresenceMessage = {
        v: PROTOCOL_VERSION,
        t: 'presence',
        seat,
        connected: false,
        graceEndsAt: expiresAt,
      };
      this.connections.broadcast(room.code, presenceMsg);
      if (seat === room.hostSeat && session.hostMigrateTimer === undefined) {
        this.scheduleHostMigration(room.code, session);
      }
    }
  }

  /** Applies a `play` action for the authenticated sender seat using v2 `{ pieceId, arm }`. */
  async handlePlay(ctx: AuthenticatedContext, msg: PlayMessage): Promise<void> {
    await this.applyPlayerAction(ctx, {
      type: 'play',
      seat: ctx.seat,
      pieceId: msg.pieceId,
      arm: msg.arm,
    });
  }

  /** Applies a `draw` action for the authenticated sender seat. */
  async handleDraw(ctx: AuthenticatedContext): Promise<void> {
    await this.applyPlayerAction(ctx, {
      type: 'draw',
      seat: ctx.seat,
    });
  }

  /** Applies a `pass` action for the authenticated sender seat. */
  async handlePass(ctx: AuthenticatedContext): Promise<void> {
    await this.applyPlayerAction(ctx, {
      type: 'pass',
      seat: ctx.seat,
    });
  }

  /** Starts the next round after `round-over`. Any connected player may trigger it. */
  async handleNextRound(ctx: AuthenticatedContext): Promise<void> {
    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      throw new WsActionError(WS_ERROR_CODES.UNAUTHORIZED, 'Room not found');
    }
    if (room.status !== 'playing') {
      throw new WsActionError(WS_ERROR_CODES.WRONG_PHASE, 'Game is not in progress');
    }

    const session = await this.ensureSession(ctx.roomCode);
    if (!session) {
      throw new WsActionError(WS_ERROR_CODES.WRONG_PHASE, 'No active game session');
    }
    if (session.paused) {
      throw new WsActionError(
        WS_ERROR_CODES.WRONG_PHASE,
        'Game is paused while waiting for disconnected player(s)',
      );
    }
    if (session.state.phase !== 'round-over') {
      throw new WsActionError(WS_ERROR_CODES.WRONG_PHASE, 'Current round is not over');
    }

    const transition = startNextRoundV2(session.state, this.createRng());
    if ('error' in transition) {
      throw new WsActionError(transition.error.code, transition.error.message);
    }

    const nextState = transition.state;
    const now = this.scheduler.now();

    session.state = nextState;
    session.seq = nextState.seq;

    await this.repo.updateRoom(ctx.roomCode, {
      updatedAt: room.updatedAt,
      lastActivityAt: now,
    });
    await this.repo.saveGameSnapshot(ctx.roomCode, nextState, now);

    this.sendGameViews(ctx.roomCode, nextState, session.aids);
    this.broadcastEvents(ctx.roomCode, nextState.seq, transition.events, nextState);
  }

  /** Returns a finished room to `lobby` (host-only), keeping connected players and config. */
  async handleRematch(ctx: AuthenticatedContext): Promise<void> {
    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      throw new WsActionError(WS_ERROR_CODES.UNAUTHORIZED, 'Room not found');
    }
    if (room.status !== 'finished') {
      throw new WsActionError(WS_ERROR_CODES.WRONG_PHASE, 'Match is not finished');
    }
    if (ctx.seat !== room.hostSeat) {
      throw new WsActionError(WS_ERROR_CODES.NOT_HOST, 'Only the host can request a rematch');
    }

    const session = this.sessions.get(ctx.roomCode);
    if (session) {
      this.clearSessionTimers(session);
      this.sessions.delete(ctx.roomCode);
    }
    this.legacyRooms.delete(ctx.roomCode);

    await this.repo.deleteGameSnapshot(ctx.roomCode);

    const players = await this.repo.getPlayersByRoom(ctx.roomCode);
    for (const player of players) {
      const isConnected =
        player.connected &&
        this.connections.getConnection(ctx.roomCode, player.seat)?.tokenHash === player.tokenHash;
      if (!isConnected) {
        await this.repo.removePlayerByTokenHash(player.tokenHash);
      }
    }

    const now = this.scheduler.now();
    await this.repo.updateRoom(ctx.roomCode, {
      status: 'lobby',
      updatedAt: now,
      lastActivityAt: now,
    });

    await this.broadcastRoom(ctx.roomCode);
  }

  /** Handles WS (re)connection during `playing` or `finished` room states. */
  async handleConnect(ctx: AuthenticatedContext): Promise<void> {
    if (this.disposed) {
      return;
    }

    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      return;
    }

    let session: ActiveSession | null = null;
    let legacyError: WsActionError | null = null;
    try {
      session = await this.ensureSession(ctx.roomCode);
    } catch (err) {
      if (err instanceof WsActionError && err.code === WS_ERROR_CODES.LEGACY_GAME_UNSUPPORTED) {
        legacyError = err;
      } else {
        throw err;
      }
    }

    if (session) {
      this.clearDisconnectTimer(session, ctx.seat);
      if (ctx.seat === room.hostSeat) {
        this.clearHostMigrateTimer(session);
      }
      session.aids = structuredClone(room.config.aids);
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

    const players = await this.repo.getPlayersByRoom(ctx.roomCode);
    const allConnected = players.every((player) => player.connected);
    if (session && session.paused && allConnected) {
      session.paused = false;
    }

    const presenceMsg: PresenceMessage = {
      v: PROTOCOL_VERSION,
      t: 'presence',
      seat: ctx.seat,
      connected: true,
    };
    this.connections.broadcast(ctx.roomCode, presenceMsg);

    const refreshedRoom = (await this.repo.getRoom(ctx.roomCode)) ?? room;
    const modeContext = await loadRoomModeContext(this.modeRepository, refreshedRoom);
    ctx.send(buildRoomSnapshot(refreshedRoom, players, modeContext));

    if (legacyError) {
      ctx.sendError(legacyError.code, legacyError.message);
      return;
    }

    if (session) {
      for (const [otherSeat, entry] of session.disconnectTimers.entries()) {
        if (otherSeat !== ctx.seat) {
          ctx.send({
            v: PROTOCOL_VERSION,
            t: 'presence',
            seat: otherSeat,
            connected: false,
            graceEndsAt: entry.expiresAt,
          });
        }
      }
      ctx.send(toGameMessage(session.state, ctx.seat, session.aids));
    }
  }

  /** Handles WS disconnect during `playing` or `finished` room states. */
  async handleDisconnect(ctx: AuthenticatedContext): Promise<void> {
    if (this.disposed) {
      return;
    }

    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room || room.status === 'lobby') {
      return;
    }

    if (this.connections.getConnection(ctx.roomCode, ctx.seat) !== undefined) {
      return;
    }

    const now = this.scheduler.now();
    await this.repo.updatePlayerByTokenHash(ctx.tokenHash, {
      connected: false,
      lastSeenAt: now,
    });

    const session = await this.ensureSessionOrNullIfLegacy(ctx.roomCode);
    if (!session) {
      return;
    }

    if (room.status === 'finished' || session.state.phase === 'game-over') {
      const presenceMsg: PresenceMessage = {
        v: PROTOCOL_VERSION,
        t: 'presence',
        seat: ctx.seat,
        connected: false,
      };
      this.connections.broadcast(ctx.roomCode, presenceMsg);

      if (ctx.seat === room.hostSeat && session.hostMigrateTimer === undefined) {
        this.scheduleHostMigration(ctx.roomCode, session);
      }
      return;
    }

    session.paused = true;
    const expiresAt = this.scheduleDisconnectTimer(ctx.roomCode, session, ctx.seat);

    const presenceMsg: PresenceMessage = {
      v: PROTOCOL_VERSION,
      t: 'presence',
      seat: ctx.seat,
      connected: false,
      graceEndsAt: expiresAt,
    };
    this.connections.broadcast(ctx.roomCode, presenceMsg);

    if (ctx.seat === room.hostSeat && session.hostMigrateTimer === undefined) {
      this.scheduleHostMigration(ctx.roomCode, session);
    }
  }

  /** Handles intentional `leave` during `playing` (triggers abandonment) or `finished`. */
  async handleLeavePlaying(ctx: AuthenticatedContext, room: RoomRecord): Promise<void> {
    const session = await this.ensureSessionOrNullIfLegacy(ctx.roomCode);
    if (session) {
      this.clearDisconnectTimer(session, ctx.seat);
    }

    await this.repo.removePlayerByTokenHash(ctx.tokenHash);
    closeConnectionCleanly(this.connections, ctx);

    const remaining = await this.repo.getPlayersByRoom(ctx.roomCode);
    if (remaining.length === 0) {
      this.cleanupRoom(ctx.roomCode);
      await this.repo.deleteRoom(ctx.roomCode);
      await this.onRoomDeleted?.(ctx.roomCode);
      return;
    }

    let nextRoom = room;
    if (ctx.seat === room.hostSeat) {
      if (session) {
        this.clearHostMigrateTimer(session);
      }
      const nextHost = pickNextHost(remaining);
      if (nextHost && nextHost.seat !== room.hostSeat) {
        const now = this.scheduler.now();
        const updated = await this.repo.updateRoom(ctx.roomCode, {
          hostSeat: nextHost.seat,
          updatedAt: now,
          lastActivityAt: now,
        });
        if (updated) {
          nextRoom = updated;
        }
      }
    }

    if (room.status === 'playing' && session && session.state.phase !== 'game-over') {
      this.clearSessionTimers(session);
      await this.abandonMatch(nextRoom, session, ctx.seat);
      return;
    }

    await this.broadcastRoom(ctx.roomCode);
  }

  /** Returns whether `roomCode`'s active session is currently paused for reconnection. */
  isPaused(roomCode: RoomCode): boolean {
    return this.sessions.get(roomCode)?.paused ?? false;
  }

  /** Cancels timers and drops in-memory state for `roomCode`. */
  cleanupRoom(roomCode: RoomCode): void {
    this.legacyRooms.delete(roomCode);
    const session = this.sessions.get(roomCode);
    if (!session) {
      return;
    }
    this.clearSessionTimers(session);
    this.sessions.delete(roomCode);
  }

  /** Cancels all active timers across all sessions and prevents further timer callbacks. */
  dispose(): void {
    this.disposed = true;
    for (const session of this.sessions.values()) {
      this.clearSessionTimers(session);
    }
    this.sessions.clear();
    this.legacyRooms.clear();
  }

  private createRng(): Rng | undefined {
    return this.seedGenerator ? mulberry32(this.seedGenerator()) : undefined;
  }

  private async ensureSessionOrNullIfLegacy(roomCode: RoomCode): Promise<ActiveSession | null> {
    try {
      return await this.ensureSession(roomCode);
    } catch (err) {
      if (err instanceof WsActionError && err.code === WS_ERROR_CODES.LEGACY_GAME_UNSUPPORTED) {
        return null;
      }
      throw err;
    }
  }

  private async ensureSession(roomCode: RoomCode): Promise<ActiveSession | null> {
    if (this.legacyRooms.has(roomCode)) {
      throw new WsActionError(
        WS_ERROR_CODES.LEGACY_GAME_UNSUPPORTED,
        'Saved game snapshot uses an unsupported legacy format',
      );
    }

    const existing = this.sessions.get(roomCode);
    if (existing) {
      return existing;
    }

    const snapshot = await this.repo.getGameSnapshot(roomCode);
    if (!snapshot) {
      return null;
    }

    const parsed = parseGameSnapshotState(snapshot.state);
    if (!parsed.ok) {
      this.legacyRooms.add(roomCode);
      throw new WsActionError(parsed.code, parsed.message);
    }

    const [room, players] = await Promise.all([
      this.repo.getRoom(roomCode),
      this.repo.getPlayersByRoom(roomCode),
    ]);
    const anyDisconnected = players.some(
      (player) =>
        !player.connected && this.connections.getConnection(roomCode, player.seat) === undefined,
    );

    const session: ActiveSession = {
      state: parsed.state,
      aids: structuredClone(room?.config.aids ?? DEFAULT_AIDS_CONFIG),
      seq: parsed.state.seq,
      paused: parsed.state.phase !== 'game-over' && anyDisconnected,
      disconnectTimers: new Map(),
    };
    this.sessions.set(roomCode, session);
    return session;
  }

  private async applyPlayerAction(ctx: AuthenticatedContext, action: ActionV2): Promise<void> {
    const room = await this.repo.getRoom(ctx.roomCode);
    if (!room) {
      throw new WsActionError(WS_ERROR_CODES.UNAUTHORIZED, 'Room not found');
    }
    if (room.status === 'lobby') {
      throw new WsActionError(WS_ERROR_CODES.WRONG_PHASE, 'Game has not started');
    }

    const session = await this.ensureSession(ctx.roomCode);
    if (!session) {
      throw new WsActionError(WS_ERROR_CODES.WRONG_PHASE, 'No active game session');
    }

    if (session.paused && session.state.phase !== 'game-over') {
      throw new WsActionError(
        WS_ERROR_CODES.WRONG_PHASE,
        'Game is paused while waiting for disconnected player(s)',
      );
    }

    const result = applyActionV2(session.state, action);
    if ('error' in result) {
      throw new WsActionError(result.error.code, result.error.message);
    }

    const nextState = result.state;
    const now = this.scheduler.now();

    session.state = nextState;
    session.seq = nextState.seq;

    if (nextState.phase === 'game-over') {
      this.clearSessionTimers(session);
      session.paused = false;
      await this.repo.updateRoom(ctx.roomCode, {
        status: 'finished',
        updatedAt: now,
        lastActivityAt: now,
      });
    } else {
      await this.repo.updateRoom(ctx.roomCode, {
        updatedAt: room.updatedAt,
        lastActivityAt: now,
      });
    }

    await this.repo.saveGameSnapshot(ctx.roomCode, nextState, now);

    this.sendGameViews(ctx.roomCode, nextState, session.aids);
    this.broadcastEvents(ctx.roomCode, nextState.seq, result.events, nextState);

    if (nextState.phase === 'game-over') {
      await this.broadcastRoom(ctx.roomCode);
    }
  }

  private async abandonMatch(
    room: RoomRecord,
    session: ActiveSession,
    abandonedSeat: Seat,
  ): Promise<void> {
    const transition = endGameByAbandonV2(session.state, abandonedSeat);
    const nextState = transition.state;
    const now = this.scheduler.now();

    session.state = nextState;
    session.seq = nextState.seq;
    session.paused = false;

    let nextHostSeat = room.hostSeat;
    if (room.hostSeat === abandonedSeat) {
      const players = await this.repo.getPlayersByRoom(room.code);
      const remaining = players.filter((player) => player.seat !== abandonedSeat);
      const nextHost = pickNextHost(remaining);
      if (nextHost) {
        nextHostSeat = nextHost.seat;
      }
    }

    await this.repo.updateRoom(room.code, {
      status: 'finished',
      hostSeat: nextHostSeat,
      updatedAt: now,
      lastActivityAt: now,
    });
    await this.repo.saveGameSnapshot(room.code, nextState, now);

    this.sendGameViews(room.code, nextState, session.aids);
    this.broadcastEvents(room.code, nextState.seq, transition.events, nextState);
    await this.broadcastRoom(room.code);
  }

  private sendGameViews(roomCode: RoomCode, state: GameStateV2, aids: AidsConfig): void {
    for (const seat of state.seatsPresent) {
      this.connections.sendTo(roomCode, seat, toGameMessage(state, seat, aids));
    }
  }

  private broadcastEvents(
    roomCode: RoomCode,
    seq: number,
    events: readonly GameEventV2[],
    state: GameStateV2,
  ): void {
    if (events.length === 0) {
      return;
    }
    const eventMsg: EventMessage = {
      v: PROTOCOL_VERSION,
      t: 'event',
      seq,
      events: toProtocolEvents(events, state),
    };
    this.connections.broadcast(roomCode, eventMsg);
  }

  private async broadcastRoom(roomCode: RoomCode): Promise<number> {
    const room = await this.repo.getRoom(roomCode);
    if (!room) {
      return 0;
    }
    const [players, modeContext] = await Promise.all([
      this.repo.getPlayersByRoom(roomCode),
      loadRoomModeContext(this.modeRepository, room),
    ]);
    return this.connections.broadcast(roomCode, buildRoomSnapshot(room, players, modeContext));
  }

  private scheduleDisconnectTimer(
    roomCode: RoomCode,
    session: ActiveSession,
    seat: Seat,
  ): number {
    this.clearDisconnectTimer(session, seat);
    const expiresAt = this.scheduler.now() + this.reconnectGraceMs;
    const handle = this.scheduler.setTimeout(() => {
      session.disconnectTimers.delete(seat);
      void this.runAbandonTimeout(roomCode, seat).catch(() => {});
    }, this.reconnectGraceMs);
    session.disconnectTimers.set(seat, { handle, expiresAt });
    return expiresAt;
  }

  private async runAbandonTimeout(roomCode: RoomCode, abandonedSeat: Seat): Promise<void> {
    if (this.disposed) {
      return;
    }
    const session = this.sessions.get(roomCode);
    if (!session || session.state.phase === 'game-over') {
      return;
    }
    if (this.connections.getConnection(roomCode, abandonedSeat) !== undefined) {
      return;
    }

    const room = await this.repo.getRoom(roomCode);
    if (!room || room.status !== 'playing') {
      return;
    }

    this.clearSessionTimers(session);
    await this.abandonMatch(room, session, abandonedSeat);
  }

  private scheduleHostMigration(roomCode: RoomCode, session: ActiveSession): void {
    this.clearHostMigrateTimer(session);
    const handle = this.scheduler.setTimeout(() => {
      session.hostMigrateTimer = undefined;
      void this.runHostMigration(roomCode).catch(() => {});
    }, this.hostMigrateMs);
    session.hostMigrateTimer = handle;
  }

  private async runHostMigration(roomCode: RoomCode): Promise<void> {
    if (this.disposed) {
      return;
    }
    const room = await this.repo.getRoom(roomCode);
    if (!room || room.status === 'lobby') {
      return;
    }

    const players = await this.repo.getPlayersByRoom(roomCode);
    const currentHost = players.find((player) => player.seat === room.hostSeat);
    if (
      currentHost?.connected ||
      this.connections.getConnection(roomCode, room.hostSeat) !== undefined
    ) {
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

  private clearDisconnectTimer(session: ActiveSession, seat: Seat): void {
    const entry = session.disconnectTimers.get(seat);
    if (entry !== undefined) {
      this.scheduler.clearTimeout(entry.handle);
      session.disconnectTimers.delete(seat);
    }
  }

  private clearHostMigrateTimer(session: ActiveSession): void {
    if (session.hostMigrateTimer !== undefined) {
      this.scheduler.clearTimeout(session.hostMigrateTimer);
      session.hostMigrateTimer = undefined;
    }
  }

  private clearSessionTimers(session: ActiveSession): void {
    this.clearHostMigrateTimer(session);
    for (const entry of session.disconnectTimers.values()) {
      this.scheduler.clearTimeout(entry.handle);
    }
    session.disconnectTimers.clear();
  }
}
