import {
  PROTOCOL_VERSION,
  parsePiece,
  type AidsConfig,
  type Arm,
  type BoardOpenEnd,
  type BoardView,
  type BonusEvent,
  type ChatServerMessage,
  type GameEvent,
  type PieceId,
  type PlayerView,
  type PlayerViewAids,
  type PresenceMessage,
  type RoundResult,
  type Score,
  type Seat,
  type TeamMode,
} from '@domino/protocol';
import { DEFAULT_AIDS_CONFIG } from './modes';

const DEFAULT_MID_BOARD: BoardView = {
  center: { pieceId: '6-6', flipped: false },
  spinner: false,
  arms: {
    left: [{ pieceId: '3-6', flipped: false }],
    right: [{ pieceId: '5-6', flipped: true }],
    up: [],
    down: [],
  },
  openEnds: [
    { arm: 'left', value: 3, double: false },
    { arm: 'right', value: 5, double: false },
  ],
  endsSum: 8,
  lockedArms: [],
};

const DEFAULT_MID_HAND: PieceId[] = ['0-3', '2-5', '3-5', '1-4', '4-4'];

function cloneBoardView(board: BoardView): BoardView {
  return {
    center: board.center ? { ...board.center } : null,
    spinner: board.spinner,
    arms: {
      left: board.arms.left.map((t) => ({ ...t })),
      right: board.arms.right.map((t) => ({ ...t })),
      up: board.arms.up.map((t) => ({ ...t })),
      down: board.arms.down.map((t) => ({ ...t })),
    },
    openEnds: board.openEnds.map((e) => ({ ...e })),
    endsSum: board.endsSum,
    lockedArms: [...board.lockedArms],
  };
}

function collectBoardPieceIds(board: BoardView): PieceId[] {
  const ids: PieceId[] = [];
  if (board.center) {
    ids.push(board.center.pieceId);
  }
  for (const arm of ['left', 'right', 'up', 'down'] as const) {
    for (const tile of board.arms[arm]) {
      ids.push(tile.pieceId);
    }
  }
  return ids;
}

export function findLegalArmsForPiece(pieceId: PieceId, board: BoardView): Arm[] {
  if (!board.center) {
    return ['left'];
  }
  const [a, b] = parsePiece(pieceId);
  const arms: Arm[] = [];
  for (const end of board.openEnds) {
    if (board.lockedArms.includes(end.arm)) {
      continue;
    }
    if (a === end.value || b === end.value) {
      arms.push(end.arm);
    }
  }
  return arms;
}

export function applyMockBoardPlay(
  board: BoardView,
  pieceId: PieceId,
  arm: Arm,
):
  | { ok: true; board: BoardView; points: number }
  | { ok: false; code: 'ARM_LOCKED' | 'ILLEGAL_ARM' | 'ILLEGAL_MOVE'; message: string } {
  const next = cloneBoardView(board);
  const [a, b] = parsePiece(pieceId);

  if (!next.center) {
    if (arm !== 'left') {
      return { ok: false, code: 'ILLEGAL_ARM', message: 'First piece must start on left arm' };
    }
    next.center = { pieceId, flipped: false };
    next.spinner = a === b;
    next.openEnds = [
      { arm: 'left', value: a, double: a === b },
      { arm: 'right', value: b, double: a === b },
    ];
    next.endsSum = a + b;
    const points = next.endsSum > 0 && next.endsSum % 5 === 0 ? next.endsSum : 0;
    return { ok: true, board: next, points };
  }

  if (next.lockedArms.includes(arm)) {
    return { ok: false, code: 'ARM_LOCKED', message: `Arm "${arm}" is locked` };
  }

  const targetEnd = next.openEnds.find((end) => end.arm === arm);
  if (!targetEnd) {
    return { ok: false, code: 'ILLEGAL_ARM', message: `Arm "${arm}" is not open` };
  }

  if (a !== targetEnd.value && b !== targetEnd.value) {
    return {
      ok: false,
      code: 'ILLEGAL_MOVE',
      message: `Piece ${pieceId} does not match ${targetEnd.value}`,
    };
  }

  const flipped = b === targetEnd.value && a !== b;
  const exposedValue = a === targetEnd.value ? b : a;
  const doublePiece = a === b;

  next.arms[arm].push({ pieceId, flipped });
  const nextEnd: BoardOpenEnd = { arm, value: exposedValue, double: doublePiece };
  next.openEnds = next.openEnds.map((end) => (end.arm === arm ? nextEnd : end));

  const sum = next.openEnds.reduce(
    (acc, end) => acc + (end.double ? end.value * 2 : end.value),
    0,
  );
  next.endsSum = sum;
  const points = sum > 0 && sum % 5 === 0 ? sum : 0;

  return { ok: true, board: next, points };
}

export function computeViewAids(
  hand: readonly PieceId[],
  board: BoardView,
  handCounts: Record<Seat, number>,
  boneyardCount: number,
  aidsConfig: AidsConfig,
  isMyTurn: boolean,
): PlayerViewAids {
  const aids: PlayerViewAids = {};
  const plays: Array<{ pieceId: PieceId; arm: Arm; points: number }> = [];

  for (const pieceId of hand) {
    const arms = findLegalArmsForPiece(pieceId, board);
    for (const arm of arms) {
      const simulated = applyMockBoardPlay(board, pieceId, arm);
      if (simulated.ok) {
        plays.push({ pieceId, arm, points: simulated.points });
      }
    }
  }

  if (aidsConfig.highlightPlayable && isMyTurn) {
    const byPiece = new Map<PieceId, Arm[]>();
    for (const play of plays) {
      const existing = byPiece.get(play.pieceId);
      if (existing) {
        if (!existing.includes(play.arm)) {
          existing.push(play.arm);
        }
      } else {
        byPiece.set(play.pieceId, [play.arm]);
      }
    }
    aids.playable = Array.from(byPiece.entries()).map(([pieceId, arms]) => ({
      pieceId,
      arms,
    }));
  }

  if (aidsConfig.showEnds) {
    aids.endsSum = board.endsSum;
  }

  if (aidsConfig.showBoneyardCount) {
    aids.boneyardCount = boneyardCount;
  }

  if (aidsConfig.showHandCounts) {
    aids.handCounts = { ...handCounts };
  }

  if (aidsConfig.scoringHint && isMyTurn) {
    aids.scoringMoves = plays
      .filter((play) => play.points > 0)
      .map((play) => ({ pieceId: play.pieceId, arm: play.arm, points: play.points }));
  }

  if (aidsConfig.remainingCount) {
    const remaining = [7, 7, 7, 7, 7, 7, 7];
    const seen = new Set<PieceId>([...hand, ...collectBoardPieceIds(board)]);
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
    const best = plays.find((play) => play.points > 0) ?? plays[0];
    if (best) {
      aids.suggested = { pieceId: best.pieceId, arm: best.arm };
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
  targetPoints?: number;
  board?: BoardView;
  myHand?: PieceId[];
}): PlayerView {
  const seq = options?.seq ?? 1;
  const mySeat: Seat = options?.mySeat ?? 0;
  const turnSeat: Seat = options?.turnSeat ?? 0;
  const aidsConfig: AidsConfig = {
    ...DEFAULT_AIDS_CONFIG,
    ...options?.aids,
  };
  const board = cloneBoardView(options?.board ?? DEFAULT_MID_BOARD);
  const myHand = options?.myHand ? [...options.myHand] : [...DEFAULT_MID_HAND];
  const handCounts: Record<Seat, number> = { 0: myHand.length, 1: 5, 2: 5, 3: 5 };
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
    myHand,
    board,
    handCounts,
    boneyardCount,
    scores,
    targetPoints: options?.targetPoints ?? 100,
    aids: computeViewAids(
      myHand,
      board,
      handCounts,
      boneyardCount,
      aidsConfig,
      turnSeat === mySeat,
    ),
    canDraw: false,
    canPass: false,
  };
}

/** Scenario (b): Bucho (spinner) com 4 braços abertos + lockedArms + endsSum múltiplo de 5. */
export function createBuchoFourArmsBoardFixture(): BoardView {
  return {
    center: { pieceId: '6-6', flipped: false },
    spinner: true,
    arms: {
      left: [{ pieceId: '3-6', flipped: false }],
      right: [{ pieceId: '5-6', flipped: true }],
      up: [{ pieceId: '2-6', flipped: false }],
      down: [{ pieceId: '0-6', flipped: true }],
    },
    openEnds: [
      { arm: 'left', value: 3, double: false },
      { arm: 'right', value: 5, double: false },
      { arm: 'up', value: 2, double: false },
      { arm: 'down', value: 0, double: false },
    ],
    endsSum: 10,
    lockedArms: ['up'],
  };
}

export function createBuchoFourArmsViewFixture(options?: {
  seq?: number;
  mySeat?: Seat;
  turnSeat?: Seat;
  aids?: Partial<AidsConfig>;
}): PlayerView {
  return createMidGameViewFixture({
    seq: options?.seq ?? 5,
    mySeat: options?.mySeat ?? 0,
    turnSeat: options?.turnSeat ?? 0,
    aids: options?.aids,
    board: createBuchoFourArmsBoardFixture(),
    myHand: ['0-3', '2-4', '3-5', '1-1'],
  });
}

/** Scenario (c): Eventos de bônus (passe +20, todos passam +50, bater com carro +20). */
export function createBonusEventsFixture(): BonusEvent[] {
  return [
    {
      type: 'bonus',
      seat: 1,
      team: null,
      kind: 'pass',
      points: 20,
      note: 'Passe simples',
    },
    {
      type: 'bonus',
      seat: 0,
      team: null,
      kind: 'all-others-pass',
      points: 50,
      note: 'Todos os outros jogadores passaram',
    },
    {
      type: 'bonus',
      seat: 0,
      team: null,
      kind: 'win-with-double',
      points: 20,
      note: 'Bateu com carro',
    },
  ];
}

export function createBonusRoundEndViewFixture(seq = 14): PlayerView {
  const board = createBuchoFourArmsBoardFixture();
  return {
    seq,
    phase: 'round-over',
    round: 1,
    mySeat: 0,
    turnSeat: null,
    myHand: [],
    board,
    handCounts: { 0: 0, 1: 2, 2: 2, 3: 3 },
    boneyardCount: 0,
    scores: [
      { key: 'seat-0', label: 'Você', seats: [0], points: 110 },
      { key: 'seat-1', label: 'Ana', seats: [1], points: 30 },
      { key: 'seat-2', label: 'Bruno', seats: [2], points: 0 },
      { key: 'seat-3', label: 'Carla', seats: [3], points: 25 },
    ],
    targetPoints: 150,
    lastResult: {
      kind: 'domino',
      winnerSeats: [0],
      pointsAwarded: 45,
      handTotals: { 0: 0, 1: 11, 2: 14, 3: 20 },
      bonusTotals: { 0: 70, 1: 20 },
      hadBucho: true,
    },
    finalHands: {
      0: [],
      1: ['0-5', '2-4'],
      2: ['3-4', '2-5'],
      3: ['4-5', '5-5', '0-1'],
    },
    aids: {
      endsSum: board.endsSum,
      boneyardCount: 0,
      handCounts: { 0: 0, 1: 2, 2: 2, 3: 3 },
    },
    canDraw: false,
    canPass: false,
  };
}

/** GW6 — Bonus scenarios covering rules vectors P1–P7 and simultaneous stacking. */
export type BonusScenarioId =
  | 'P1'
  | 'P2'
  | 'P3'
  | 'P3b'
  | 'P4'
  | 'P5'
  | 'P6'
  | 'P7'
  | 'stacking';

export const BONUS_SCENARIO_IDS: readonly BonusScenarioId[] = [
  'P1',
  'P2',
  'P3',
  'P3b',
  'P4',
  'P5',
  'P6',
  'P7',
  'stacking',
];

export interface BonusScenarioFixture {
  id: BonusScenarioId;
  description: string;
  teamMode: TeamMode;
  playerCount: number;
  events: GameEvent[];
  view: PlayerView;
}

interface BonusScenarioSpec {
  description: string;
  teamMode: TeamMode;
  playerCount: number;
  result: RoundResult;
  scores: Score[];
  actionEvents: GameEvent[];
}

function seatRecord<T>(partial: Partial<Record<Seat, T>>): Record<Seat, T> {
  return partial as Record<Seat, T>;
}

function buildBonusScenarioSpecs(): Record<BonusScenarioId, BonusScenarioSpec> {
  const defaultHandTotals: Record<Seat, number> = { 0: 0, 1: 11, 2: 14, 3: 20 };
  const makeIndividualScores = (s0: number, s1 = 0, s2 = 0, s3 = 0): Score[] => [
    { key: 'seat-0', label: 'Você', seats: [0], points: s0 },
    { key: 'seat-1', label: 'Ana', seats: [1], points: s1 },
    { key: 'seat-2', label: 'Bruno', seats: [2], points: s2 },
    { key: 'seat-3', label: 'Carla', seats: [3], points: s3 },
  ];

  return {
    P1: {
      description: 'Passe simples (+20) creditado quando o próximo jogador joga',
      teamMode: 'individual',
      playerCount: 4,
      scores: makeIndividualScores(65),
      result: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 45,
        handTotals: defaultHandTotals,
        bonusTotals: { 0: 20 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '0-3', arm: 'left' },
        { type: 'passed', seat: 1 },
        { type: 'played', seat: 2, pieceId: '2-5', arm: 'right' },
        { type: 'bonus', seat: 0, team: null, kind: 'pass', points: 20, note: 'P1 Passe' },
      ],
    },
    P2: {
      description: 'Sequência de 2 passes credita apenas um +20 (sem repetir)',
      teamMode: 'individual',
      playerCount: 4,
      scores: makeIndividualScores(65),
      result: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 45,
        handTotals: defaultHandTotals,
        bonusTotals: { 0: 20 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '0-3', arm: 'left' },
        { type: 'passed', seat: 1 },
        { type: 'passed', seat: 2 },
        { type: 'played', seat: 3, pieceId: '3-5', arm: 'right' },
        { type: 'bonus', seat: 0, team: null, kind: 'pass', points: 20, note: 'P2 Passe único' },
      ],
    },
    P3: {
      description: 'Todos os outros N-1=3 jogadores passaram -> +50 Todos passaram',
      teamMode: 'individual',
      playerCount: 4,
      scores: makeIndividualScores(95),
      result: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 45,
        handTotals: defaultHandTotals,
        bonusTotals: { 0: 50 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '0-3', arm: 'left' },
        { type: 'passed', seat: 1 },
        { type: 'passed', seat: 2 },
        { type: 'passed', seat: 3 },
        { type: 'played', seat: 0, pieceId: '2-5', arm: 'right' },
        {
          type: 'bonus',
          seat: 0,
          team: null,
          kind: 'all-others-pass',
          points: 50,
          note: 'P3 Todos passaram',
        },
      ],
    },
    P3b: {
      description: 'Jogo fechado (trancada) cancela bônus pendentes (cancelOnBlock)',
      teamMode: 'individual',
      playerCount: 4,
      scores: makeIndividualScores(0, 25, 0, 0),
      result: {
        kind: 'blocked',
        winnerSeats: [1],
        pointsAwarded: 25,
        handTotals: { 0: 12, 1: 6, 2: 14, 3: 18 },
        bonusTotals: {},
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '0-3', arm: 'left' },
        { type: 'passed', seat: 1 },
        { type: 'passed', seat: 2 },
        { type: 'passed', seat: 3 },
        { type: 'passed', seat: 0 },
      ],
    },
    P4: {
      description: 'Duas cadeias independentes de passe (+20 para assento 0 e +20 para assento 2)',
      teamMode: 'individual',
      playerCount: 4,
      scores: makeIndividualScores(65, 0, 20, 0),
      result: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 45,
        handTotals: defaultHandTotals,
        bonusTotals: { 0: 20, 2: 20 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '0-3', arm: 'left' },
        { type: 'passed', seat: 1 },
        { type: 'played', seat: 2, pieceId: '2-5', arm: 'right' },
        { type: 'bonus', seat: 0, team: null, kind: 'pass', points: 20 },
        { type: 'passed', seat: 3 },
        { type: 'played', seat: 0, pieceId: '1-4', arm: 'left' },
        { type: 'bonus', seat: 2, team: null, kind: 'pass', points: 20 },
      ],
    },
    P5: {
      description: 'Partida N=2 jogadores: 1 passe seguido de jogada -> +50 Todos passaram',
      teamMode: 'individual',
      playerCount: 2,
      scores: [
        { key: 'seat-0', label: 'Você', seats: [0], points: 65 },
        { key: 'seat-1', label: 'Ana', seats: [1], points: 0 },
      ],
      result: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 15,
        handTotals: seatRecord({ 0: 0, 1: 13 }),
        bonusTotals: { 0: 50 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '0-3', arm: 'left' },
        { type: 'passed', seat: 1 },
        { type: 'played', seat: 0, pieceId: '2-5', arm: 'right' },
        { type: 'bonus', seat: 0, team: null, kind: 'all-others-pass', points: 50 },
      ],
    },
    P6: {
      description: 'Modo em duplas (0&2 vs 1&3): bônus de passe atribuído à Dupla A',
      teamMode: 'pairs',
      playerCount: 4,
      scores: [
        { key: 'team-0', label: 'Dupla A', seats: [0, 2], points: 65 },
        { key: 'team-1', label: 'Dupla B', seats: [1, 3], points: 10 },
      ],
      result: {
        kind: 'domino',
        winnerSeats: [0, 2],
        pointsAwarded: 30,
        handTotals: defaultHandTotals,
        bonusTotals: { 0: 20 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '0-3', arm: 'left' },
        { type: 'passed', seat: 1 },
        { type: 'played', seat: 2, pieceId: '2-5', arm: 'right' },
        { type: 'bonus', seat: 0, team: 0, kind: 'pass', points: 20 },
      ],
    },
    P7: {
      description: 'Bateu com carro (5-5) -> +20 Bateu com carro',
      teamMode: 'individual',
      playerCount: 4,
      scores: makeIndividualScores(65),
      result: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 45,
        handTotals: defaultHandTotals,
        bonusTotals: { 0: 20 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '5-5', arm: 'right' },
        { type: 'bonus', seat: 0, team: null, kind: 'win-with-double', points: 20 },
      ],
    },
    stacking: {
      description: 'Múltiplos bônus e pontuação na mesma jogada (stacking sem sobrescrever)',
      teamMode: 'individual',
      playerCount: 4,
      scores: makeIndividualScores(150),
      result: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 45,
        handTotals: defaultHandTotals,
        bonusTotals: { 0: 90 },
      },
      actionEvents: [
        { type: 'played', seat: 0, pieceId: '5-5', arm: 'right' },
        { type: 'scored', seat: 0, team: null, points: 15, ends: [5, 5] },
        { type: 'bonus', seat: 0, team: null, kind: 'pass', points: 20 },
        { type: 'bonus', seat: 0, team: null, kind: 'all-others-pass', points: 50 },
        { type: 'bonus', seat: 0, team: null, kind: 'win-with-double', points: 20 },
      ],
    },
  };
}

/** Builds a protocol-valid fixture for any GW6 bonus scenario (P1–P7 + stacking). */
export function createBonusScenarioFixture(
  id: BonusScenarioId,
  seq = 14,
): BonusScenarioFixture {
  const spec = buildBonusScenarioSpecs()[id];
  const board = cloneBoardView(DEFAULT_MID_BOARD);
  const isTwoPlayers = spec.playerCount === 2;
  const isBlocked = spec.result.kind === 'blocked';

  const handCounts: Record<Seat, number> = isTwoPlayers
    ? seatRecord({ 0: 0, 1: 3 })
    : { 0: isBlocked ? 2 : 0, 1: 2, 2: 2, 3: 3 };

  const finalHands: Record<Seat, PieceId[]> = isTwoPlayers
    ? seatRecord({ 0: [], 1: ['0-5', '2-4', '1-1'] })
    : {
        0: isBlocked ? ['0-6', '3-3'] : [],
        1: ['0-5', '2-4'],
        2: ['3-4', '2-5'],
        3: ['4-5', '5-5', '0-1'],
      };

  const view: PlayerView = {
    seq,
    phase: 'round-over',
    round: 1,
    mySeat: 0,
    turnSeat: null,
    myHand: isBlocked ? ['0-6', '3-3'] : [],
    board,
    handCounts,
    boneyardCount: 0,
    scores: spec.scores,
    targetPoints: 150,
    lastResult: spec.result,
    finalHands,
    aids: {
      endsSum: board.endsSum,
      boneyardCount: 0,
      handCounts,
    },
    canDraw: false,
    canPass: false,
  };

  return {
    id,
    description: spec.description,
    teamMode: spec.teamMode,
    playerCount: spec.playerCount,
    events: [
      ...spec.actionEvents,
      { type: 'round-ended', result: spec.result },
    ],
    view,
  };
}

/** Scenario (d) + general round end: domino, blocked (trava), blocked-tie. */
export function createRoundEndViewFixture(
  kind: 'domino' | 'blocked' | 'blocked-tie',
  seq = 12,
  options?: { bonusTotals?: Record<number, number>; hadBucho?: boolean },
): PlayerView {
  const winnerSeats: Seat[] =
    kind === 'domino' ? [0] : kind === 'blocked' ? [1] : [0, 2];
  const pointsAwarded = kind === 'blocked-tie' ? 0 : 25;
  const board = cloneBoardView(DEFAULT_MID_BOARD);

  return {
    seq,
    phase: 'round-over',
    round: 1,
    mySeat: 0,
    turnSeat: null,
    myHand: kind === 'domino' ? [] : ['0-1', '1-2'],
    board,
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
      ...(options?.bonusTotals ? { bonusTotals: options.bonusTotals } : {}),
      ...(options?.hadBucho !== undefined ? { hadBucho: options.hadBucho } : {}),
    },
    finalHands: {
      0: kind === 'domino' ? [] : ['0-1', '1-2'],
      1: ['0-2', '2-2'],
      2: ['1-4', '2-5', '0-0'],
      3: ['3-4', '4-5', '1-1', '0-5'],
    },
    aids: {
      endsSum: board.endsSum,
      boneyardCount: 0,
      handCounts: { 0: kind === 'domino' ? 0 : 2, 1: 2, 2: 3, 3: 4 },
    },
    canDraw: false,
    canPass: false,
  };
}

/** Scenario (e): Fim de partida por meta atingida ou abandono. */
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
    lastResult: reason === 'abandoned' ? undefined : base.lastResult,
  };
}

export function createPresenceDisconnectedFixture(
  seat: Seat = 1,
  graceEndsAt = Date.now() + 60_000,
): PresenceMessage {
  return {
    v: PROTOCOL_VERSION,
    t: 'presence',
    seat,
    connected: false,
    graceEndsAt,
  };
}

export function createChatFixture(): ChatServerMessage[] {
  const baseTs = 1_735_200_000_000;
  return [
    {
      v: PROTOCOL_VERSION,
      t: 'chat',
      id: 'mock-chat-1',
      seat: 1,
      nickname: 'Ana',
      text: 'Boa partida a todos!',
      ts: baseTs,
    },
    {
      v: PROTOCOL_VERSION,
      t: 'chat',
      id: 'mock-chat-2',
      seat: 2,
      nickname: 'Bruno',
      text: 'Valeu, bom jogo!',
      ts: baseTs + 5_000,
    },
  ];
}
