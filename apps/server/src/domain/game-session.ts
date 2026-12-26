import {
  PROTOCOL_VERSION,
  WS_ERROR_CODES,
  type EventMessage,
  type GameMessage,
  type PlayMessage,
  type PresenceMessage,
  type RoomCode,
} from '@domino/protocol';
import {
  applyAction,
  createGame,
  endGameByAbandon,
  mulberry32,
  projectView,
  startNextRound,
  type Action,
  type GameEvent,
  type GameState,
  type PieceId,
  type PlayerView,
  type Rng,
  type Seat,
} from '@domino/rules';
import type { ServerConfig } from '../config.js';
import type { PlayerRecord, Repository, RoomRecord } from '../infra/repository.js';
import type { Scheduler, TimerHandle } from '../infra/scheduler.js';
import type { ConnectionRegistry } from '../ws/connection-registry.js';
import { WsActionError, type AuthenticatedContext } from '../ws/gateway.js';
import {
  buildRoomSnapshot,
  closeConnectionCleanly,
  pickNextHost,
} from './room-snapshot.js';

/** Configuration and dependencies for `GameSessionService`. */
export interface GameSessionServiceOptions {
  repo: Repository;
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
  state: GameState;
  seq: number;
  paused: boolean;
  disconnectTimers: Map<Seat, DisconnectTimerEntry>;
  hostMigrateTimer?: TimerHandle;
}

function buildPlayerView(state: GameState, seat: Seat): PlayerView {
  const view = projectView(state, seat);
  if (state.phase === 'round-over' || state.phase === 'game-over') {
    const finalHands = {} as Record<Seat, PieceId[]>;
    for (const presentSeat of state.seatsPresent) {
      finalHands[presentSeat] = [...state.hands[presentSeat]];
    }
    view.finalHands = finalHands;
  }
  return view;
}

function toGameMessage(state: GameState, seat: Seat): GameMessage {
  return {
    v: PROTOCOL_VERSION,
    t: 'game',
    ...buildPlayerView(state, seat),
  };
}

/**
 * Authoritative game session coordinator: wraps `@domino/rules`, persists snapshots,
 * broadcasts per-seat filtered `PlayerView`s and `GameEvent`s, restores sessions after
 * restarts, and handles mid-game disconnect grace windows, host migration, and abandonment.
 */
export class GameSessionService {
  private readonly repo: Repository;
  private readonly connections: ConnectionRegistry;
  private readonly scheduler: Scheduler;
  private readonly reconnectGraceMs: number;
  private readonly hostMigrateMs: number;
  private readonly seedGenerator?: () => number;
  private readonly onRoomDeleted?: (roomCode: RoomCode) => Promise<void> | void;

  private readonly sessions = new Map<RoomCode, ActiveSession>();
  private disposed = false;

  constructor(options: GameSessionServiceOptions) {
    this.repo = options.repo;
    this.connections = options.connections;
    this.scheduler = options.scheduler;
    this.reconnectGraceMs = options.config.reconnectGraceSeconds * 1_000;
    this.hostMigrateMs = options.config.hostMigrateSeconds * 1_000;
    this.seedGenerator = options.seedGenerator;
    this.onRoomDeleted = options.onRoomDeleted;
  }

  /** Restores active (`playing` / `finished`) sessions from persisted repository snapshots. */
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
        snapshot.state.phase !== 'game-over' &&
        disconnectedSeats.length > 0;

      const session: ActiveSession = {
        state: structuredClone(snapshot.state),
        seq: snapshot.state.seq,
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

  /** Initializes a new game session when the host starts a match from the lobby. */
  async startGame(room: RoomRecord, players: readonly PlayerRecord[]): Promise<void> {
    const previous = this.sessions.get(room.code);
    if (previous) {
      this.clearSessionTimers(previous);
    }

    const seatsPresent = [...players].map((player) => player.seat).sort((a, b) => a - b);
    const initialState = createGame(seatsPresent, room.config, this.createRng());
    const state: GameState = {
      ...initialState,
      seq: 1,
    };

    const disconnectedSeats = players
      .filter(
        (player) =>
          !player.connected &&
          this.connections.getConnection(room.code, player.seat) === undefined,
      )
      .map((player) => player.seat);

    const session: ActiveSession = {
      state,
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

    this.sendGameViews(room.code, state);
    this.broadcastEvents(room.code, state.seq, [
      { type: 'round-started', round: state.round, starterSeat: state.starterSeat },
    ]);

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

  /** Applies a `play` action for the authenticated sender seat. */
  async handlePlay(ctx: AuthenticatedContext, msg: PlayMessage): Promise<void> {
    await this.applyPlayerAction(ctx, {
      type: 'play',
      seat: ctx.seat,
      pieceId: msg.pieceId,
      side: msg.side,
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

    const transition = startNextRound(session.state, this.createRng());
    const nextState = transition.state;
    const now = this.scheduler.now();

    session.state = nextState;
    session.seq = nextState.seq;

    await this.repo.updateRoom(ctx.roomCode, {
      updatedAt: room.updatedAt,
      lastActivityAt: now,
    });
    await this.repo.saveGameSnapshot(ctx.roomCode, nextState, now);

    this.sendGameViews(ctx.roomCode, nextState);
    this.broadcastEvents(ctx.roomCode, nextState.seq, transition.events);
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

    const session = await this.ensureSession(ctx.roomCode);
    if (session) {
      this.clearDisconnectTimer(session, ctx.seat);
      if (ctx.seat === room.hostSeat) {
        this.clearHostMigrateTimer(session);
      }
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
    ctx.send(buildRoomSnapshot(refreshedRoom, players));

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
      ctx.send(toGameMessage(session.state, ctx.seat));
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

    const session = await this.ensureSession(ctx.roomCode);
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
    const session = await this.ensureSession(ctx.roomCode);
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
  }

  private createRng(): Rng | undefined {
    return this.seedGenerator ? mulberry32(this.seedGenerator()) : undefined;
  }

  private async ensureSession(roomCode: RoomCode): Promise<ActiveSession | null> {
    const existing = this.sessions.get(roomCode);
    if (existing) {
      return existing;
    }

    const snapshot = await this.repo.getGameSnapshot(roomCode);
    if (!snapshot) {
      return null;
    }

    const players = await this.repo.getPlayersByRoom(roomCode);
    const anyDisconnected = players.some(
      (player) =>
        !player.connected && this.connections.getConnection(roomCode, player.seat) === undefined,
    );

    const session: ActiveSession = {
      state: structuredClone(snapshot.state),
      seq: snapshot.state.seq,
      paused: snapshot.state.phase !== 'game-over' && anyDisconnected,
      disconnectTimers: new Map(),
    };
    this.sessions.set(roomCode, session);
    return session;
  }

  private async applyPlayerAction(ctx: AuthenticatedContext, action: Action): Promise<void> {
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

    const result = applyAction(session.state, action);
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

    this.sendGameViews(ctx.roomCode, nextState);
    this.broadcastEvents(ctx.roomCode, nextState.seq, result.events);

    if (nextState.phase === 'game-over') {
      await this.broadcastRoom(ctx.roomCode);
    }
  }

  private async abandonMatch(
    room: RoomRecord,
    session: ActiveSession,
    abandonedSeat: Seat,
  ): Promise<void> {
    const transition = endGameByAbandon(session.state, abandonedSeat);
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

    this.sendGameViews(room.code, nextState);
    this.broadcastEvents(room.code, nextState.seq, transition.events);
    await this.broadcastRoom(room.code);
  }

  private sendGameViews(roomCode: RoomCode, state: GameState): void {
    for (const seat of state.seatsPresent) {
      this.connections.sendTo(roomCode, seat, toGameMessage(state, seat));
    }
  }

  private broadcastEvents(roomCode: RoomCode, seq: number, events: readonly GameEvent[]): void {
    if (events.length === 0) {
      return;
    }
    const eventMsg: EventMessage = {
      v: PROTOCOL_VERSION,
      t: 'event',
      seq,
      events: [...events],
    };
    this.connections.broadcast(roomCode, eventMsg);
  }

  private async broadcastRoom(roomCode: RoomCode): Promise<number> {
    const room = await this.repo.getRoom(roomCode);
    if (!room) {
      return 0;
    }
    const players = await this.repo.getPlayersByRoom(roomCode);
    return this.connections.broadcast(roomCode, buildRoomSnapshot(room, players));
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
