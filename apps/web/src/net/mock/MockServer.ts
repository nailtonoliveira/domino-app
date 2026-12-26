import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type HealthResponse,
  type JoinRoomRequest,
  type JoinRoomResponse,
  type PublicRoomInfo,
  type RoomCode,
  type ServerMessage,
  type WsErrorCode,
} from '@domino/protocol';
import {
  type AidsConfig,
  type PieceId,
  type PlayerView,
  type Seat,
  legalPlays,
  placePiece,
  scoreAfterPlay,
  validateConfig,
} from '@domino/rules';
import {
  type ConnectionState,
  type GameClient,
  GameClientError,
  type RoomSnapshot,
} from '../types';
import {
  MOCK_HOST_TOKEN,
  MOCK_PLAYERS,
  MOCK_ROOM_CODE,
  computeViewAids,
  createGameEndViewFixture,
  createLobbyRoomFixture,
  createMidGameViewFixture,
  createMockConfig,
  createRoundEndViewFixture,
} from './fixtures';

export interface MockServerOptions {
  password?: string;
  autoConnectDelayMs?: number;
}

/**
 * In-memory deterministic `GameClient` implementation for offline UI/3D work (`?mock=1`)
 * and integration testing without a running server.
 */
export class MockServer implements GameClient {
  private connectionState: ConnectionState = 'disconnected';
  private messageListeners = new Set<(msg: ServerMessage) => void>();
  private connectionListeners = new Set<(state: ConnectionState) => void>();

  private room: RoomSnapshot;
  private password?: string;
  private mySeat: Seat = 0;
  private token: string = MOCK_HOST_TOKEN;
  private gameView: PlayerView | null = null;
  private seq = 0;
  private boneyardPool: PieceId[] = ['0-4', '1-5', '2-6', '3-3', '5-5'];
  private chatSeq = 0;

  constructor(options?: MockServerOptions) {
    this.password = options?.password;
    this.room = createLobbyRoomFixture();
  }

  async getHealth(): Promise<HealthResponse> {
    return { ok: true, version: 'mock-1' };
  }

  async createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse> {
    const nickname = req.nickname.trim();
    if (!nickname) {
      throw new GameClientError('INVALID_INPUT', 'Nickname is required', { status: 400 });
    }
    this.password = req.password;
    this.mySeat = 0;
    this.token = MOCK_HOST_TOKEN;
    this.gameView = null;
    this.seq = 0;

    this.room = createLobbyRoomFixture({
      code: MOCK_ROOM_CODE,
      status: 'lobby',
      hostSeat: 0,
      config: createMockConfig(req.config),
      players: [
        { seat: 0, nickname, connected: true, team: null },
        ...MOCK_PLAYERS.slice(1).map((p) => ({ ...p })),
      ],
    });

    return {
      roomCode: this.room.code,
      playerToken: this.token,
      seat: 0,
      isHost: true,
    };
  }

  async getRoom(code: RoomCode): Promise<PublicRoomInfo> {
    const normalized = code.trim().toUpperCase();
    if (normalized !== this.room.code) {
      throw new GameClientError('ROOM_NOT_FOUND', 'Room not found', { status: 404 });
    }
    return {
      code: this.room.code,
      exists: true,
      hasPassword: Boolean(this.password),
      players: this.room.players.length,
      maxPlayers: 4,
      status: this.room.status,
    };
  }

  async joinRoom(code: RoomCode, req: JoinRoomRequest): Promise<JoinRoomResponse> {
    const normalized = code.trim().toUpperCase();
    if (normalized !== this.room.code) {
      throw new GameClientError('ROOM_NOT_FOUND', 'Room not found', { status: 404 });
    }
    if (this.room.status !== 'lobby') {
      throw new GameClientError('GAME_ALREADY_STARTED', 'Game already started', { status: 409 });
    }
    if (this.password && req.password !== this.password) {
      throw new GameClientError('BAD_PASSWORD', 'Bad password', { status: 403 });
    }
    const nickname = req.nickname.trim();
    if (this.room.players.some((p) => p.nickname.toLowerCase() === nickname.toLowerCase())) {
      throw new GameClientError('NICKNAME_TAKEN', 'Nickname taken', { status: 409 });
    }
    const occupied = new Set(this.room.players.map((p) => p.seat));
    const freeSeat = ([0, 1, 2, 3] as const).find((s) => !occupied.has(s));
    if (freeSeat === undefined) {
      throw new GameClientError('ROOM_FULL', 'Room is full', { status: 409 });
    }

    this.mySeat = freeSeat;
    this.token = `mock-token-seat-${freeSeat}`;
    this.room = {
      ...this.room,
      players: [
        ...this.room.players,
        { seat: freeSeat, nickname, connected: true, team: null },
      ],
    };

    return {
      roomCode: this.room.code,
      playerToken: this.token,
      seat: freeSeat,
      isHost: false,
    };
  }

  connect(roomCode: RoomCode, token: string): void {
    const normalized = roomCode.trim().toUpperCase();
    if (normalized !== this.room.code) {
      this.setConnectionState('disconnected');
      this.emitMessage({
        v: PROTOCOL_VERSION,
        t: 'error',
        code: 'UNAUTHORIZED',
        message: 'Unknown mock room',
      });
      return;
    }

    this.token = token;
    this.setConnectionState('connecting');
    this.setConnectionState('connected');
    this.sendHandshakeMessages();
  }

  disconnect(sendLeave = false): void {
    if (sendLeave && this.connectionState === 'connected') {
      this.room = {
        ...this.room,
        players: this.room.players.filter((p) => p.seat !== this.mySeat),
      };
    }
    this.setConnectionState('disconnected');
  }

  send(msg: ClientMessage): void {
    if (this.connectionState !== 'connected') {
      return;
    }

    switch (msg.t) {
      case 'hello': {
        if (msg.token !== this.token) {
          this.simulateError('UNAUTHORIZED', 'Invalid token', 'hello');
          return;
        }
        this.sendHandshakeMessages();
        break;
      }
      case 'ping': {
        this.emitMessage({
          v: PROTOCOL_VERSION,
          t: 'pong',
          ts: msg.ts,
        });
        break;
      }
      case 'setConfig': {
        if (this.mySeat !== this.room.hostSeat) {
          this.simulateError('NOT_HOST', 'Only host can update config', 'setConfig');
          return;
        }
        if (this.room.status !== 'lobby') {
          this.simulateError('WRONG_PHASE', 'Config can only change in lobby', 'setConfig');
          return;
        }
        const nextConfig = createMockConfig({
          ...this.room.config,
          ...msg.config,
          aids: {
            ...this.room.config.aids,
            ...msg.config.aids,
          },
        });
        const players = this.room.players.map((p) => ({
          ...p,
          team: nextConfig.teamMode === 'pairs' ? p.seat % 2 : null,
        }));
        this.room = {
          ...this.room,
          config: nextConfig,
          players,
        };
        this.emitRoom();
        break;
      }
      case 'swapSeats': {
        if (this.mySeat !== this.room.hostSeat) {
          this.simulateError('NOT_HOST', 'Only host can swap seats', 'swapSeats');
          return;
        }
        if (this.room.status !== 'lobby') {
          this.simulateError('WRONG_PHASE', 'Seats can only change in lobby', 'swapSeats');
          return;
        }
        const { seatA, seatB } = msg;
        const playerA = this.room.players.find((p) => p.seat === seatA);
        const playerB = this.room.players.find((p) => p.seat === seatB);
        if (playerA && playerB) {
          const players = this.room.players.map((p) => {
            if (p.seat === seatA) {
              return {
                ...p,
                seat: seatB,
                team: this.room.config.teamMode === 'pairs' ? seatB % 2 : null,
              };
            }
            if (p.seat === seatB) {
              return {
                ...p,
                seat: seatA,
                team: this.room.config.teamMode === 'pairs' ? seatA % 2 : null,
              };
            }
            return p;
          });
          if (this.mySeat === seatA) this.mySeat = seatB;
          else if (this.mySeat === seatB) this.mySeat = seatA;
          this.room = { ...this.room, players };
          this.emitRoom();
        }
        break;
      }
      case 'start': {
        if (this.mySeat !== this.room.hostSeat) {
          this.simulateError('NOT_HOST', 'Only host can start', 'start');
          return;
        }
        if (this.room.status !== 'lobby') {
          this.simulateError('WRONG_PHASE', 'Game already started', 'start');
          return;
        }
        const configErrors = validateConfig(this.room.config, this.room.players.length);
        const firstError = configErrors[0];
        if (firstError) {
          this.simulateError(firstError.code, firstError.message, 'start');
          return;
        }

        this.seq = 1;
        this.room = { ...this.room, status: 'playing' };
        this.gameView = createMidGameViewFixture({
          seq: this.seq,
          mySeat: this.mySeat,
          turnSeat: this.mySeat,
          aids: this.room.config.aids,
        });
        this.emitRoom();
        this.emitMessage({
          v: PROTOCOL_VERSION,
          t: 'event',
          seq: this.seq,
          events: [{ type: 'round-started', round: 1, starterSeat: this.mySeat }],
        });
        this.emitGame();
        break;
      }
      case 'play': {
        if (!this.gameView || this.gameView.phase !== 'playing') {
          this.simulateError('WRONG_PHASE', 'Game is not in playing phase', 'play');
          return;
        }
        if (this.gameView.turnSeat !== this.mySeat) {
          this.simulateError('NOT_YOUR_TURN', 'Not your turn', 'play');
          return;
        }
        if (!this.gameView.myHand.includes(msg.pieceId)) {
          this.simulateError('PIECE_NOT_IN_HAND', 'Piece not in hand', 'play');
          return;
        }
        const placedResult = placePiece(this.gameView.board, msg.pieceId, msg.side);
        if (!placedResult.ok) {
          this.simulateError(placedResult.error.code, placedResult.error.message, 'play');
          return;
        }

        const points = scoreAfterPlay(placedResult.board);
        const nextHand = this.gameView.myHand.filter((id) => id !== msg.pieceId);
        const nextHandCounts = {
          ...this.gameView.handCounts,
          [this.mySeat]: nextHand.length,
        };
        const nextScores = this.gameView.scores.map((s) =>
          s.seats.includes(this.mySeat) ? { ...s, points: s.points + points } : s,
        );

        this.seq += 1;
        const events: Extract<ServerMessage, { t: 'event' }>['events'] = [
          { type: 'played', seat: this.mySeat, pieceId: msg.pieceId, side: msg.side },
        ];
        if (points > 0) {
          events.push({
            type: 'scored',
            seat: this.mySeat,
            team: this.room.config.teamMode === 'pairs' ? this.mySeat % 2 : null,
            points,
            ends: placedResult.board.ends ?? [0, 0],
          });
        }

        const nextSeat = (((this.mySeat + 1) % this.room.players.length) as Seat);
        this.gameView = {
          ...this.gameView,
          seq: this.seq,
          myHand: nextHand,
          board: placedResult.board,
          handCounts: nextHandCounts,
          scores: nextScores,
          turnSeat: nextSeat,
          aids: computeViewAids(
            nextHand,
            placedResult.board,
            nextHandCounts,
            this.gameView.boneyardCount,
            this.room.config.aids,
            nextSeat === this.mySeat,
          ),
          canDraw: false,
          canPass: false,
        };

        this.emitMessage({
          v: PROTOCOL_VERSION,
          t: 'event',
          seq: this.seq,
          events,
        });
        this.emitGame();
        break;
      }
      case 'draw': {
        if (!this.gameView || this.gameView.phase !== 'playing') {
          this.simulateError('WRONG_PHASE', 'Cannot draw outside playing phase', 'draw');
          return;
        }
        if (this.gameView.turnSeat !== this.mySeat) {
          this.simulateError('NOT_YOUR_TURN', 'Not your turn', 'draw');
          return;
        }
        if (!this.gameView.canDraw || this.boneyardPool.length === 0) {
          this.simulateError('CANNOT_DRAW', 'Cannot draw now', 'draw');
          return;
        }
        const drawn = this.boneyardPool.shift();
        if (!drawn) {
          this.simulateError('CANNOT_DRAW', 'Boneyard empty', 'draw');
          return;
        }
        const nextHand = [...this.gameView.myHand, drawn];
        const nextBoneyardCount = Math.max(0, this.gameView.boneyardCount - 1);
        const nextHandCounts = {
          ...this.gameView.handCounts,
          [this.mySeat]: nextHand.length,
        };
        const plays = legalPlays(nextHand, this.gameView.board);
        this.seq += 1;
        this.gameView = {
          ...this.gameView,
          seq: this.seq,
          myHand: nextHand,
          handCounts: nextHandCounts,
          boneyardCount: nextBoneyardCount,
          canDraw: plays.length === 0 && nextBoneyardCount > 0,
          canPass: plays.length === 0 && nextBoneyardCount === 0,
          aids: computeViewAids(
            nextHand,
            this.gameView.board,
            nextHandCounts,
            nextBoneyardCount,
            this.room.config.aids,
            true,
          ),
        };
        this.emitMessage({
          v: PROTOCOL_VERSION,
          t: 'event',
          seq: this.seq,
          events: [{ type: 'drew', seat: this.mySeat }],
        });
        this.emitGame();
        break;
      }
      case 'pass': {
        if (!this.gameView || this.gameView.phase !== 'playing') {
          this.simulateError('WRONG_PHASE', 'Cannot pass outside playing phase', 'pass');
          return;
        }
        if (this.gameView.turnSeat !== this.mySeat) {
          this.simulateError('NOT_YOUR_TURN', 'Not your turn', 'pass');
          return;
        }
        if (!this.gameView.canPass) {
          this.simulateError('MUST_PLAY', 'Cannot pass right now', 'pass');
          return;
        }
        const nextSeat = (((this.mySeat + 1) % this.room.players.length) as Seat);
        this.seq += 1;
        this.gameView = {
          ...this.gameView,
          seq: this.seq,
          turnSeat: nextSeat,
          canDraw: false,
          canPass: false,
          aids: computeViewAids(
            this.gameView.myHand,
            this.gameView.board,
            this.gameView.handCounts,
            this.gameView.boneyardCount,
            this.room.config.aids,
            nextSeat === this.mySeat,
          ),
        };
        this.emitMessage({
          v: PROTOCOL_VERSION,
          t: 'event',
          seq: this.seq,
          events: [{ type: 'passed', seat: this.mySeat }],
        });
        this.emitGame();
        break;
      }
      case 'nextRound': {
        if (!this.gameView || this.gameView.phase !== 'round-over') {
          this.simulateError('WRONG_PHASE', 'Round is not over', 'nextRound');
          return;
        }
        this.seq += 1;
        this.gameView = {
          ...createMidGameViewFixture({
            seq: this.seq,
            mySeat: this.mySeat,
            turnSeat: this.mySeat,
            aids: this.room.config.aids,
            scores: this.gameView.scores,
          }),
          round: this.gameView.round + 1,
        };
        this.emitMessage({
          v: PROTOCOL_VERSION,
          t: 'event',
          seq: this.seq,
          events: [{ type: 'round-started', round: this.gameView.round, starterSeat: this.mySeat }],
        });
        this.emitGame();
        break;
      }
      case 'rematch': {
        if (this.mySeat !== this.room.hostSeat) {
          this.simulateError('NOT_HOST', 'Only host can request rematch', 'rematch');
          return;
        }
        this.gameView = null;
        this.room = { ...this.room, status: 'lobby' };
        this.emitRoom();
        break;
      }
      case 'chat': {
        const text = msg.text.trim();
        if (!text) {
          this.simulateError('INVALID_MESSAGE', 'Empty chat message', 'chat');
          return;
        }
        const player = this.room.players.find((p) => p.seat === this.mySeat);
        this.chatSeq += 1;
        this.emitMessage({
          v: PROTOCOL_VERSION,
          t: 'chat',
          id: `mock-chat-${this.chatSeq}`,
          seat: this.mySeat,
          nickname: player?.nickname ?? 'Você',
          text,
          ts: Date.now(),
        });
        break;
      }
      case 'leave': {
        this.disconnect(true);
        break;
      }
    }
  }

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => {
      this.messageListeners.delete(cb);
    };
  }

  onConnectionChange(cb: (state: ConnectionState) => void): () => void {
    this.connectionListeners.add(cb);
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  getConnectionState(): ConnectionState {
    return this.connectionState;
  }

  // --- Simulation helpers for tests and ?mock=1 QA ---

  /** Simulates a temporary connection drop into `reconnecting` state. */
  simulateDrop(): void {
    if (this.connectionState === 'connected') {
      this.setConnectionState('reconnecting');
    }
  }

  /** Simulates completing reconnection and re-syncing `welcome`, `room`, and `game`. */
  simulateReconnect(): void {
    this.setConnectionState('connected');
    this.sendHandshakeMessages();
  }

  /** Emits a `presence` message for any seat (useful for testing disconnect countdowns). */
  simulatePresence(seat: Seat, connected: boolean, graceEndsAt?: number): void {
    this.room = {
      ...this.room,
      players: this.room.players.map((p) => (p.seat === seat ? { ...p, connected } : p)),
    };
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'presence',
      seat,
      connected,
      ...(graceEndsAt !== undefined ? { graceEndsAt } : {}),
    });
  }

  /** Emits a protocol `error` message. */
  simulateError(code: WsErrorCode, message = 'Mock error', ref?: string): void {
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'error',
      code,
      message,
      ...(ref !== undefined ? { ref } : {}),
    });
  }

  /** Emits an incoming chat message from another player. */
  simulateIncomingChat(seat: Seat, nickname: string, text: string): void {
    this.chatSeq += 1;
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'chat',
      id: `mock-chat-${this.chatSeq}`,
      seat,
      nickname,
      text,
      ts: Date.now(),
    });
  }

  /** Forces a `round-over` snapshot (`domino`, `blocked`, or `blocked-tie`). */
  simulateRoundEnd(kind: 'domino' | 'blocked' | 'blocked-tie'): void {
    this.seq += 1;
    this.gameView = createRoundEndViewFixture(kind, this.seq);
    if (this.gameView.lastResult) {
      this.emitMessage({
        v: PROTOCOL_VERSION,
        t: 'event',
        seq: this.seq,
        events: [{ type: 'round-ended', result: this.gameView.lastResult }],
      });
    }
    this.emitGame();
  }

  /** Forces a `game-over` snapshot (`target` or `abandoned`). */
  simulateGameEnd(reason: 'target' | 'abandoned'): void {
    this.seq += 1;
    this.room = { ...this.room, status: 'finished' };
    this.gameView = createGameEndViewFixture(reason, this.seq);
    this.emitRoom();
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'event',
      seq: this.seq,
      events: [
        {
          type: 'game-ended',
          winners: reason === 'target' ? [0] : [],
          finalScores: this.gameView.scores,
          reason,
        },
      ],
    });
    this.emitGame();
  }

  /** Updates active aids live and re-emits `game` snapshot if a match is running. */
  setAids(aids: Partial<AidsConfig>): void {
    this.room = {
      ...this.room,
      config: {
        ...this.room.config,
        aids: {
          ...this.room.config.aids,
          ...aids,
        },
      },
    };
    this.emitRoom();
    if (this.gameView) {
      this.seq += 1;
      this.gameView = {
        ...this.gameView,
        seq: this.seq,
        aids: computeViewAids(
          this.gameView.myHand,
          this.gameView.board,
          this.gameView.handCounts,
          this.gameView.boneyardCount,
          this.room.config.aids,
          this.gameView.turnSeat === this.mySeat,
        ),
      };
      this.emitGame();
    }
  }

  private sendHandshakeMessages(): void {
    const me = this.room.players.find((p) => p.seat === this.mySeat);
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'welcome',
      you: {
        seat: this.mySeat,
        nickname: me?.nickname ?? 'Você',
        isHost: this.mySeat === this.room.hostSeat,
      },
      serverTime: Date.now(),
    });
    this.emitRoom();
    if (this.gameView) {
      this.emitGame();
    }
  }

  private emitRoom(): void {
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'room',
      ...this.room,
    });
  }

  private emitGame(): void {
    if (!this.gameView) return;
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'game',
      ...this.gameView,
    });
  }

  private emitMessage(msg: ServerMessage): void {
    for (const cb of this.messageListeners) {
      cb(msg);
    }
  }

  private setConnectionState(next: ConnectionState): void {
    if (this.connectionState === next) return;
    this.connectionState = next;
    for (const cb of this.connectionListeners) {
      cb(next);
    }
  }
}
