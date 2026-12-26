import type { ChatServerMessage, PartialGameConfig, RoomCode, RoomPlayer } from '@domino/protocol';
import {
  DEFAULT_AIDS_CONFIG,
  DEFAULT_GAME_CONFIG,
  type AidsConfig,
  type BoardState,
  type GameConfig,
  type PieceId,
  type PlayerView,
  type PlayerViewAids,
  type Score,
  type Seat,
  legalPlays,
  parsePiece,
  placePiece,
  scoreAfterPlay,
} from '@domino/rules';
import type { RoomSnapshot } from '../types';

export const MOCK_ROOM_CODE: RoomCode = 'MOCK42';
export const MOCK_HOST_TOKEN = 'mock-token-seat-0';

export const MOCK_PLAYERS: RoomPlayer[] = [
  { seat: 0, nickname: 'Você', connected: true, team: null },
  { seat: 1, nickname: 'Ana', connected: true, team: null },
  { seat: 2, nickname: 'Bruno', connected: true, team: null },
  { seat: 3, nickname: 'Carla', connected: true, team: null },
];

export function createMockConfig(overrides?: PartialGameConfig): GameConfig {
  return {
    ...DEFAULT_GAME_CONFIG,
    ...overrides,
    aids: {
      ...DEFAULT_AIDS_CONFIG,
      ...overrides?.aids,
    },
  };
}

export function createLobbyRoomFixture(overrides?: Partial<RoomSnapshot>): RoomSnapshot {
  return {
    code: MOCK_ROOM_CODE,
    status: 'lobby',
    hostSeat: 0,
    config: createMockConfig(overrides?.config),
    players: overrides?.players ?? MOCK_PLAYERS.map((p) => ({ ...p })),
    maxPlayers: 4,
    ...overrides,
  };
}

const DEFAULT_MID_BOARD: BoardState = {
  chain: [
    { pieceId: '3-6', flipped: false, side: 'left' },
    { pieceId: '6-6', flipped: false, side: 'start' },
    { pieceId: '5-6', flipped: true, side: 'right' },
  ],
  ends: [3, 5],
};

const DEFAULT_MID_HAND: PieceId[] = ['0-3', '2-5', '3-5', '1-4', '4-4'];

export function computeViewAids(
  hand: readonly PieceId[],
  board: BoardState,
  handCounts: Record<Seat, number>,
  boneyardCount: number,
  aidsConfig: AidsConfig,
  isMyTurn: boolean,
): PlayerViewAids {
  const aids: PlayerViewAids = {};
  const plays = legalPlays(hand, board);

  if (aidsConfig.highlightPlayable && isMyTurn) {
    const byPiece = new Map<PieceId, ('left' | 'right')[]>();
    for (const play of plays) {
      const existing = byPiece.get(play.pieceId);
      if (existing) {
        if (!existing.includes(play.side)) {
          existing.push(play.side);
        }
      } else {
        byPiece.set(play.pieceId, [play.side]);
      }
    }
    aids.playable = Array.from(byPiece.entries()).map(([pieceId, sides]) => ({
      pieceId,
      sides,
    }));
  }

  if (aidsConfig.showEnds) {
    aids.ends = board.ends;
  }

  if (aidsConfig.showBoneyardCount) {
    aids.boneyardCount = boneyardCount;
  }

  if (aidsConfig.showHandCounts) {
    aids.handCounts = { ...handCounts };
  }

  if (aidsConfig.scoringHint && isMyTurn) {
    const scoringMoves: NonNullable<PlayerViewAids['scoringMoves']> = [];
    for (const play of plays) {
      const placed = placePiece(board, play.pieceId, play.side);
      if (!placed.ok) continue;
      const pts = scoreAfterPlay(placed.board);
      if (pts > 0) {
        scoringMoves.push({ pieceId: play.pieceId, side: play.side, points: pts });
      }
    }
    aids.scoringMoves = scoringMoves;
  }

  if (aidsConfig.remainingCount) {
    const remaining = [7, 7, 7, 7, 7, 7, 7];
    const seen = new Set<PieceId>([
      ...hand,
      ...board.chain.map((placed) => placed.pieceId),
    ]);
    for (const id of seen) {
      const [a, b] = parsePiece(id);
      remaining[a] = Math.max(0, (remaining[a] ?? 0) - 1);
      if (b !== a) {
        remaining[b] = Math.max(0, (remaining[b] ?? 0) - 1);
      }
    }
    aids.remainingByNumber = remaining;
  }

  if (aidsConfig.suggestBestMove && isMyTurn && plays.length > 0) {
    const best =
      plays.find((play) => {
        const placed = placePiece(board, play.pieceId, play.side);
        return placed.ok && scoreAfterPlay(placed.board) > 0;
      }) ?? plays[0];
    if (best) {
      aids.suggested = { pieceId: best.pieceId, side: best.side };
    }
  }

  return aids;
}

export function createMidGameViewFixture(options?: {
  seq?: number;
  mySeat?: Seat;
  turnSeat?: Seat;
  aids?: Partial<AidsConfig>;
  scores?: Score[];
}): PlayerView {
  const seq = options?.seq ?? 1;
  const mySeat: Seat = options?.mySeat ?? 0;
  const turnSeat: Seat = options?.turnSeat ?? 0;
  const aidsConfig: AidsConfig = {
    ...DEFAULT_AIDS_CONFIG,
    ...options?.aids,
  };
  const handCounts: Record<Seat, number> = { 0: 5, 1: 5, 2: 5, 3: 5 };
  const boneyardCount = 5;
  const scores: Score[] = options?.scores ?? [
    { key: 'seat-0', label: 'Você', seats: [0], points: 15 },
    { key: 'seat-1', label: 'Ana', seats: [1], points: 10 },
    { key: 'seat-2', label: 'Bruno', seats: [2], points: 0 },
    { key: 'seat-3', label: 'Carla', seats: [3], points: 25 },
  ];

  return {
    seq,
    phase: 'playing',
    round: 1,
    mySeat,
    turnSeat,
    myHand: [...DEFAULT_MID_HAND],
    board: {
      chain: DEFAULT_MID_BOARD.chain.map((item) => ({ ...item })),
      ends: DEFAULT_MID_BOARD.ends ? [...DEFAULT_MID_BOARD.ends] : null,
    },
    handCounts,
    boneyardCount,
    scores,
    targetPoints: 100,
    aids: computeViewAids(
      DEFAULT_MID_HAND,
      DEFAULT_MID_BOARD,
      handCounts,
      boneyardCount,
      aidsConfig,
      turnSeat === mySeat,
    ),
    canDraw: false,
    canPass: false,
  };
}

export function createRoundEndViewFixture(
  kind: 'domino' | 'blocked' | 'blocked-tie',
  seq = 12,
): PlayerView {
  const winnerSeats: Seat[] =
    kind === 'domino' ? [0] : kind === 'blocked' ? [1] : [0, 2];
  const pointsAwarded = kind === 'blocked-tie' ? 0 : 25;

  return {
    seq,
    phase: 'round-over',
    round: 1,
    mySeat: 0,
    turnSeat: null,
    myHand: kind === 'domino' ? [] : ['0-1', '1-2'],
    board: {
      chain: DEFAULT_MID_BOARD.chain.map((item) => ({ ...item })),
      ends: DEFAULT_MID_BOARD.ends ? [...DEFAULT_MID_BOARD.ends] : null,
    },
    handCounts: { 0: kind === 'domino' ? 0 : 2, 1: 2, 2: 3, 3: 4 },
    boneyardCount: 0,
    scores: [
      { key: 'seat-0', label: 'Você', seats: [0], points: kind === 'domino' ? 40 : 15 },
      { key: 'seat-1', label: 'Ana', seats: [1], points: kind === 'blocked' ? 35 : 10 },
      { key: 'seat-2', label: 'Bruno', seats: [2], points: 0 },
      { key: 'seat-3', label: 'Carla', seats: [3], points: 25 },
    ],
    targetPoints: 100,
    lastResult: {
      kind,
      winnerSeats,
      pointsAwarded,
      handTotals: { 0: kind === 'domino' ? 0 : 4, 1: 6, 2: 12, 3: 18 },
    },
    finalHands: {
      0: kind === 'domino' ? [] : ['0-1', '1-2'],
      1: ['0-2', '2-2'],
      2: ['1-4', '2-5', '0-0'],
      3: ['3-4', '4-5', '1-1', '0-5'],
    },
    aids: {
      ends: DEFAULT_MID_BOARD.ends ? [...DEFAULT_MID_BOARD.ends] : null,
      boneyardCount: 0,
      handCounts: { 0: kind === 'domino' ? 0 : 2, 1: 2, 2: 3, 3: 4 },
    },
    canDraw: false,
    canPass: false,
  };
}

export function createGameEndViewFixture(
  reason: 'target' | 'abandoned',
  seq = 24,
): PlayerView {
  const base = createRoundEndViewFixture('domino', seq);
  const scores: Score[] =
    reason === 'target'
      ? [
          { key: 'seat-0', label: 'Você', seats: [0], points: 105 },
          { key: 'seat-1', label: 'Ana', seats: [1], points: 45 },
          { key: 'seat-2', label: 'Bruno', seats: [2], points: 30 },
          { key: 'seat-3', label: 'Carla', seats: [3], points: 60 },
        ]
      : base.scores;

  return {
    ...base,
    phase: 'game-over',
    scores,
    lastResult:
      reason === 'abandoned'
        ? undefined
        : base.lastResult,
  };
}

export function createChatFixture(): ChatServerMessage[] {
  const baseTs = 1_735_200_000_000;
  return [
    {
      v: 1,
      t: 'chat',
      id: 'mock-chat-1',
      seat: 1,
      nickname: 'Ana',
      text: 'Boa partida a todos!',
      ts: baseTs,
    },
    {
      v: 1,
      t: 'chat',
      id: 'mock-chat-2',
      seat: 2,
      nickname: 'Bruno',
      text: 'Valeu, bom jogo!',
      ts: baseTs + 5_000,
    },
  ];
}
