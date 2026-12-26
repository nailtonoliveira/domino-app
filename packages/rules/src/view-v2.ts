import { placeOnBoardV2, toBoardView, type BoardStateV2 } from './board-v2.js';
import { getLegalActionsV2, type GameStateV2 } from './game-v2.js';
import { isDouble, parsePiece, pips } from './pieces.js';
import { scorePlayV2 } from './scoring-v2.js';
import type {
  AidsConfig,
  Arm,
  BoardView,
  GamePhase,
  PieceId,
  RoundResult,
  Score,
  Seat,
} from './types.js';

const PIECES_PER_PIP = 7;
const ARM_ORDER: readonly Arm[] = ['left', 'right', 'up', 'down'];

/** Playable piece summary used by `aids.playable` in v2 `PlayerViewV2`. */
export type PlayablePieceV2 = {
  pieceId: PieceId;
  arms: Arm[];
};

/** Legal move that yields immediate play points (`points > 0`) in v2. */
export type ScoringMoveV2 = {
  pieceId: PieceId;
  arm: Arm;
  points: number;
};

/** Deterministic best-move suggestion in v2 `PlayerViewAidsV2`. */
export type SuggestedMoveV2 = {
  pieceId: PieceId;
  arm: Arm;
};

/** Optional aid payloads included in `PlayerViewV2` only when enabled in `AidsConfig`. */
export type PlayerViewAidsV2 = Partial<{
  playable: PlayablePieceV2[];
  endsSum: number | null;
  boneyardCount: number;
  handCounts: Record<Seat, number>;
  scoringMoves: ScoringMoveV2[];
  remainingByNumber: number[];
  suggested: SuggestedMoveV2;
}>;

/** Filtered per-player v2 projection with zero leakage of RuleSet, opponent hands, or boneyard. */
export type PlayerViewV2 = {
  seq: number;
  phase: GamePhase;
  round: number;
  mySeat: Seat;
  turnSeat: Seat | null;
  myHand: PieceId[];
  board: BoardView;
  handCounts: Record<Seat, number>;
  boneyardCount: number;
  scores: Score[];
  targetPoints: number;
  lastResult?: RoundResult;
  finalHands?: Record<Seat, PieceId[]>;
  aids: PlayerViewAidsV2;
  canDraw: boolean;
  canPass: boolean;
};

type EvaluatedMoveV2 = {
  pieceId: PieceId;
  arm: Arm;
  immediatePoints: number;
  doublePiece: boolean;
  piecePips: number;
  diversity: number;
};

function isFirstOrResetRound(state: Pick<GameStateV2, 'round' | 'isResetRound'>): boolean {
  return state.round === 1 || state.isResetRound;
}

function buildHandCounts(state: GameStateV2): Record<Seat, number> {
  const counts = {} as Record<Seat, number>;
  for (const seat of state.seatsPresent) {
    counts[seat] = state.hands[seat]?.length ?? 0;
  }
  return counts;
}

function cloneRoundResult(result: RoundResult): RoundResult {
  const cloned: RoundResult = {
    kind: result.kind,
    winnerSeats: [...result.winnerSeats],
    pointsAwarded: result.pointsAwarded,
    handTotals: { ...result.handTotals },
  };
  if (result.bonusTotals !== undefined) {
    cloned.bonusTotals = { ...result.bonusTotals };
  }
  if (result.hadBucho !== undefined) {
    cloned.hadBucho = result.hadBucho;
  }
  return cloned;
}

function collectBoardPieces(board: BoardStateV2): PieceId[] {
  const pieces: PieceId[] = [];
  if (board.center) {
    pieces.push(board.center.pieceId);
  }
  for (const arm of ARM_ORDER) {
    for (const placed of board.arms[arm]) {
      pieces.push(placed.pieceId);
    }
  }
  return pieces;
}

function countPipsInHand(hand: readonly PieceId[]): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const pieceId of hand) {
    const [a, b] = parsePiece(pieceId);
    counts[a] = (counts[a] ?? 0) + 1;
    if (b !== a) {
      counts[b] = (counts[b] ?? 0) + 1;
    }
  }
  return counts;
}

function remainingDiversity(pipCounts: readonly number[], pieceId: PieceId): number {
  const [a, b] = parsePiece(pieceId);
  let diversity = 0;
  for (let pip = 0; pip <= 6; pip++) {
    let remaining = pipCounts[pip] ?? 0;
    if (pip === a || pip === b) {
      remaining = Math.max(0, remaining - 1);
    }
    if (remaining > 0) {
      diversity += 1;
    }
  }
  return diversity;
}

function isBetterCandidateV2(candidate: EvaluatedMoveV2, currentBest: EvaluatedMoveV2): boolean {
  if (candidate.immediatePoints !== currentBest.immediatePoints) {
    return candidate.immediatePoints > currentBest.immediatePoints;
  }
  if (candidate.doublePiece !== currentBest.doublePiece) {
    return candidate.doublePiece;
  }
  if (candidate.piecePips !== currentBest.piecePips) {
    return candidate.piecePips > currentBest.piecePips;
  }
  if (candidate.diversity !== currentBest.diversity) {
    return candidate.diversity > currentBest.diversity;
  }
  if (candidate.pieceId !== currentBest.pieceId) {
    return candidate.pieceId < currentBest.pieceId;
  }
  return ARM_ORDER.indexOf(candidate.arm) < ARM_ORDER.indexOf(currentBest.arm);
}

function computeScoringMovesV2(
  state: GameStateV2,
  plays: readonly PlayablePieceV2[],
): ScoringMoveV2[] {
  const moves: ScoringMoveV2[] = [];
  const firstRound = isFirstOrResetRound(state);

  for (const play of plays) {
    for (const arm of play.arms) {
      const placed = placeOnBoardV2(state.board, play.pieceId, arm, state.ruleSet.spinner, {
        isFirstRound: firstRound,
      });
      if ('error' in placed) {
        continue;
      }
      const points = scorePlayV2(placed.board, state.ruleSet);
      if (points > 0) {
        moves.push({
          pieceId: play.pieceId,
          arm,
          points,
        });
      }
    }
  }

  return moves;
}

/**
 * Counts how many pieces containing each pip `0..6` are still unseen by `seat`
 * (excluding `seat`'s hand and pieces on the board across `center` and all 4 arms).
 */
export function computeRemainingByNumberV2(state: GameStateV2, seat: Seat): number[] {
  const counts = [
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
  ];

  const seen = new Set<PieceId>([
    ...(state.hands[seat] ?? []),
    ...collectBoardPieces(state.board),
  ]);

  for (const id of seen) {
    const [a, b] = parsePiece(id);
    counts[a] = Math.max(0, (counts[a] ?? 0) - 1);
    if (b !== a) {
      counts[b] = Math.max(0, (counts[b] ?? 0) - 1);
    }
  }

  return counts;
}

/**
 * Deterministic greedy heuristic to suggest the best legal v2 move:
 * 1. Highest immediate play score (`scorePlayV2`).
 * 2. Tie-break: playing a double over a non-double.
 * 3. Tie-break: highest pip sum played from hand.
 * 4. Tie-break: highest distinct pip diversity remaining in hand.
 * 5. Canonical tie-break on `(pieceId, arm)`.
 */
export function suggestBestMoveV2(
  state: GameStateV2,
  seat: Seat,
  allowedPlays?: readonly PlayablePieceV2[],
): SuggestedMoveV2 | null {
  const plays = allowedPlays ?? getLegalActionsV2(state, seat).plays;
  if (plays.length === 0) {
    return null;
  }

  const hand = state.hands[seat] ?? [];
  const pipCounts = countPipsInHand(hand);
  const firstRound = isFirstOrResetRound(state);
  let best: EvaluatedMoveV2 | null = null;

  for (const play of plays) {
    for (const arm of play.arms) {
      const placed = placeOnBoardV2(state.board, play.pieceId, arm, state.ruleSet.spinner, {
        isFirstRound: firstRound,
      });
      if ('error' in placed) {
        continue;
      }

      const candidate: EvaluatedMoveV2 = {
        pieceId: play.pieceId,
        arm,
        immediatePoints: scorePlayV2(placed.board, state.ruleSet),
        doublePiece: isDouble(play.pieceId),
        piecePips: pips(play.pieceId),
        diversity: remainingDiversity(pipCounts, play.pieceId),
      };

      if (!best || isBetterCandidateV2(candidate, best)) {
        best = candidate;
      }
    }
  }

  return best ? { pieceId: best.pieceId, arm: best.arm } : null;
}

/**
 * Computes `PlayerViewAidsV2` for `seat`, strictly omitting keys whose toggle in
 * `aidsConfig` is `false` (`Object.prototype.hasOwnProperty.call(aids, key) === false`).
 */
export function computeAidsV2(
  state: GameStateV2,
  seat: Seat,
  aidsConfig: AidsConfig,
  precomputedBoardView?: BoardView,
): PlayerViewAidsV2 {
  const aids: PlayerViewAidsV2 = {};
  const needsLegal =
    aidsConfig.highlightPlayable || aidsConfig.scoringHint || aidsConfig.suggestBestMove;
  const legal = needsLegal ? getLegalActionsV2(state, seat) : null;

  if (aidsConfig.highlightPlayable && legal) {
    aids.playable = legal.plays.map((play) => ({
      pieceId: play.pieceId,
      arms: [...play.arms],
    }));
  }

  if (aidsConfig.showEnds) {
    const boardView =
      precomputedBoardView ??
      toBoardView(
        state.board,
        state.ruleSet.spinner,
        state.ruleSet.playScoring.doubleTipCountsBoth,
      );
    aids.endsSum = boardView.endsSum;
  }

  if (aidsConfig.showBoneyardCount) {
    aids.boneyardCount = state.boneyard.length;
  }

  if (aidsConfig.showHandCounts) {
    aids.handCounts = buildHandCounts(state);
  }

  if (aidsConfig.scoringHint && legal) {
    aids.scoringMoves = computeScoringMovesV2(state, legal.plays);
  }

  if (aidsConfig.remainingCount) {
    aids.remainingByNumber = computeRemainingByNumberV2(state, seat);
  }

  if (aidsConfig.suggestBestMove && legal) {
    const suggested = suggestBestMoveV2(state, seat, legal.plays);
    if (suggested) {
      aids.suggested = suggested;
    }
  }

  return aids;
}

/**
 * Projects a `GameStateV2` into a filtered per-player `PlayerViewV2`.
 * Never includes `ruleSet`, `binds`, opponent hands (during `'playing'`), or boneyard contents.
 */
export function projectViewV2(
  state: GameStateV2,
  seat: Seat,
  aidsConfig: AidsConfig,
): PlayerViewV2 {
  const board = toBoardView(
    state.board,
    state.ruleSet.spinner,
    state.ruleSet.playScoring.doubleTipCountsBoth,
  );

  const handCounts = buildHandCounts(state);
  const legal = getLegalActionsV2(state, seat);
  const aids = computeAidsV2(state, seat, aidsConfig, board);

  const view: PlayerViewV2 = {
    seq: state.seq,
    phase: state.phase,
    round: state.round,
    mySeat: seat,
    turnSeat: state.turnSeat,
    myHand: [...(state.hands[seat] ?? [])],
    board,
    handCounts,
    boneyardCount: state.boneyard.length,
    scores: state.scores.map((entry) => ({
      ...entry,
      seats: [...entry.seats],
    })),
    targetPoints: state.ruleSet.match.targetPoints,
    aids,
    canDraw: legal.canDraw,
    canPass: legal.canPass,
  };

  if (state.lastResult !== undefined) {
    view.lastResult = cloneRoundResult(state.lastResult);
  }

  if (state.phase === 'round-over' || state.phase === 'game-over') {
    const finalHands = {} as Record<Seat, PieceId[]>;
    for (const presentSeat of state.seatsPresent) {
      finalHands[presentSeat] = [...(state.hands[presentSeat] ?? [])];
    }
    view.finalHands = finalHands;
  }

  return view;
}
