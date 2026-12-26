import {
  PROTOCOL_VERSION,
  type AidsConfig,
  type ClientMessage,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type HealthResponse,
  type JoinRoomRequest,
  type JoinRoomResponse,
  type ModeCard,
  type ModeDetail,
  type PieceId,
  type PlayerView,
  type PublicRoomInfo,
  type RoomCode,
  type Seat,
  type ServerMessage,
  type WsErrorCode,
} from '@domino/protocol';
import {
  type ConnectionState,
  type GameClient,
  GameClientError,
  type RoomSnapshot,
} from '../types';
import {
  MOCK_HOST_TOKEN,
  MOCK_MODE_BY_ID,
  MOCK_MODES,
  MOCK_PLAYERS,
  MOCK_ROOM_CODE,
  type BonusScenarioId,
  applyMockSetConfig,
  applyMockBoardPlay,
  computeViewAids,
  createBonusEventsFixture,
  createBonusRoundEndViewFixture,
  createBonusScenarioFixture,
  createBuchoFourArmsViewFixture,
  createGameEndViewFixture,
  createLobbyRoomFixture,
  createMidGameViewFixture,
  createMockConfig,
  createRoundEndViewFixture,
  findLegalArmsForPiece,
} from './fixtures';

export interface MockServerOptions {
  password?: string;
  autoConnectDelayMs?: number;
}

export type MockScenarioName = 'bucho-4-arms' | 'bonus' | 'blocked' | 'abandoned';

/**
 * In-memory deterministic `GameClient` implementation for offline UI/3D work (`?mock=1`)
 * and integration testing without a running server or rules engine.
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

  /** Returns available mock game mode definitions (pure fixture data). */
  getModes(): readonly ModeDetail[] {
    return MOCK_MODES;
  }

  async listModes(): Promise<ModeCard[]> {
    return MOCK_MODES.map(({ rulesSummary: _rulesSummary, ...card }) => ({
      ...card,
      players: { ...card.players, teamModes: [...card.players.teamModes] },
      highlights: [...card.highlights],
      options: card.options.map((opt) => ({ ...opt })),
    }));
  }

  async getModeDetail(modeId: string): Promise<ModeDetail> {
    const mode = MOCK_MODE_BY_ID[modeId];
    if (!mode) {
      throw new GameClientError('MODE_NOT_FOUND', `Mode "${modeId}" not found`, {
        status: 404,
      });
    }
    return {
      ...mode,
      players: { ...mode.players, teamModes: [...mode.players.teamModes] },
      highlights: [...mode.highlights],
      options: mode.options.map((opt) => ({ ...opt })),
      rulesSummary: [...mode.rulesSummary],
    };
  }

  async getHealth(): Promise<HealthResponse> {
    return { ok: true, version: 'mock-2' };
  }

  async createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse> {
    const nickname = req.nickname.trim();
    if (!nickname) {
      throw new GameClientError('INVALID_INPUT', 'Nickname is required', { status: 400 });
    }
    if (!MOCK_MODE_BY_ID[req.modeId]) {
      throw new GameClientError('MODE_NOT_FOUND', `Mode "${req.modeId}" not found`, {
        status: 404,
      });
    }

    this.password = req.password;
    this.mySeat = 0;
    this.token = MOCK_HOST_TOKEN;
    this.gameView = null;
    this.seq = 0;

    const config = createMockConfig({
      modeId: req.modeId,
      options: req.options,
      teamMode: req.teamMode,
      aids: req.aids,
    });

    this.room = createLobbyRoomFixture({
      code: MOCK_ROOM_CODE,
      status: 'lobby',
      hostSeat: 0,
      config: {
        modeId: config.modeId,
        options: config.options,
        teamMode: config.teamMode,
        aids: config.aids,
      },
      players: [
        {
          seat: 0,
          nickname,
          connected: true,
          team: config.teamMode === 'pairs' ? 0 : null,
        },
        ...MOCK_PLAYERS.slice(1).map((p) => ({
          ...p,
          team: config.teamMode === 'pairs' ? p.seat % 2 : null,
        })),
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
      modeName: this.room.config.modeName,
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
        {
          seat: freeSeat,
          nickname,
          connected: true,
          team: this.room.config.teamMode === 'pairs' ? freeSeat % 2 : null,
        },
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
        const updated = applyMockSetConfig(this.room, msg.config);
        if (updated.error) {
          this.simulateError(updated.error.code, updated.error.message, 'setConfig');
          return;
        }
        this.room = updated.snapshot;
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
        if (this.room.players.length < 2 || this.room.players.length > 4) {
          this.simulateError('PLAYERS_OUT_OF_RANGE', 'Match requires 2 to 4 players', 'start');
          return;
        }
        if (this.room.config.teamMode === 'pairs' && this.room.players.length !== 4) {
          this.simulateError('PAIRS_REQUIRES_4_PLAYERS', 'Pairs mode requires 4 players', 'start');
          return;
        }

        const targetPoints =
          typeof this.room.config.options.targetPoints === 'number'
            ? this.room.config.options.targetPoints
            : 100;

        this.seq = 1;
        this.room = { ...this.room, status: 'playing' };
        this.gameView = createMidGameViewFixture({
          seq: this.seq,
          mySeat: this.mySeat,
          turnSeat: this.mySeat,
          aids: this.room.config.aids,
          targetPoints,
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
        const placedResult = applyMockBoardPlay(this.gameView.board, msg.pieceId, msg.arm);
        if (!placedResult.ok) {
          this.simulateError(placedResult.code, placedResult.message, 'play');
          return;
        }

        const points = placedResult.points;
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
          { type: 'played', seat: this.mySeat, pieceId: msg.pieceId, arm: msg.arm },
        ];
        if (points > 0) {
          events.push({
            type: 'scored',
            seat: this.mySeat,
            team: this.room.config.teamMode === 'pairs' ? this.mySeat % 2 : null,
            points,
            ends: placedResult.board.openEnds.map((e) => e.value),
          });
        }

        const nextSeat = ((this.mySeat + 1) % this.room.players.length) as Seat;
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
        const hasLegalPlay = nextHand.some(
          (pieceId) => findLegalArmsForPiece(pieceId, this.gameView!.board).length > 0,
        );
        this.seq += 1;
        this.gameView = {
          ...this.gameView,
          seq: this.seq,
          myHand: nextHand,
          handCounts: nextHandCounts,
          boneyardCount: nextBoneyardCount,
          canDraw: !hasLegalPlay && nextBoneyardCount > 0,
          canPass: !hasLegalPlay && nextBoneyardCount === 0,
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
        const nextSeat = ((this.mySeat + 1) % this.room.players.length) as Seat;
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
            targetPoints: this.gameView.targetPoints,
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

  /** Loads the 4-arm bucho fixture onto the active mock game state and emits `game`. */
  simulateBuchoFourArms(): void {
    this.seq += 1;
    this.room = { ...this.room, status: 'playing' };
    this.gameView = createBuchoFourArmsViewFixture({
      seq: this.seq,
      mySeat: this.mySeat,
      turnSeat: this.mySeat,
      aids: this.room.config.aids,
    });
    this.emitRoom();
    this.emitGame();
  }

  /** Emits bonus events (`pass`, `all-others-pass`, `win-with-double`) and round-over with `bonusTotals`. */
  simulateBonusRoundEnd(): void {
    this.seq += 1;
    this.room = { ...this.room, status: 'playing' };
    this.gameView = createBonusRoundEndViewFixture(this.seq);
    const bonusEvents = createBonusEventsFixture();
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'event',
      seq: this.seq,
      events: [
        ...bonusEvents,
        ...(this.gameView.lastResult
          ? [{ type: 'round-ended' as const, result: this.gameView.lastResult }]
          : []),
      ],
    });
    this.emitGame();
  }

  /** Emits any GW6 bonus scenario fixture (P1–P7 or stacking), syncing room teamMode/playerCount. */
  simulateBonusScenario(id: BonusScenarioId): void {
    this.seq += 1;
    const fixture = createBonusScenarioFixture(id, this.seq);
    this.room = {
      ...this.room,
      status: 'playing',
      config: {
        ...this.room.config,
        teamMode: fixture.teamMode,
      },
      players: MOCK_PLAYERS.slice(0, fixture.playerCount).map((p) => ({
        ...p,
        team: fixture.teamMode === 'pairs' ? p.seat % 2 : null,
      })),
    };
    this.gameView = fixture.view;
    this.emitRoom();
    this.emitMessage({
      v: PROTOCOL_VERSION,
      t: 'event',
      seq: this.seq,
      events: fixture.events,
    });
    this.emitGame();
  }

  /** Forces a `round-over` snapshot (`domino`, `blocked`, or `blocked-tie`). */
  simulateRoundEnd(kind: 'domino' | 'blocked' | 'blocked-tie'): void {
    this.seq += 1;
    this.room = { ...this.room, status: 'playing' };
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

  /** Convenience helper to trigger any mandatory GW1 fixture scenario by name. */
  loadScenario(scenario: MockScenarioName): void {
    switch (scenario) {
      case 'bucho-4-arms':
        this.simulateBuchoFourArms();
        break;
      case 'bonus':
        this.simulateBonusRoundEnd();
        break;
      case 'blocked':
        this.simulateRoundEnd('blocked');
        break;
      case 'abandoned':
        this.simulatePresence(1, false, Date.now() + 30_000);
        this.simulateGameEnd('abandoned');
        break;
    }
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
