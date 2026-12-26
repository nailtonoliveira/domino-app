import { getEndsSum, getOpenEnds, type BoardStateV2 } from './board-v2.js';
import { handTotal } from './scoring.js';
import type { PieceId, RoundResult, Seat, TeamMode, RuleSet } from './types.js';

const TEAM_A: readonly Seat[] = [0, 2];
const TEAM_B: readonly Seat[] = [1, 3];

type SideEntry = {
  seats: Seat[];
  total: number;
};

function computeHandTotals(
  hands: Partial<Record<Seat, readonly PieceId[]>>,
  seatsPresent: readonly Seat[],
): Record<Seat, number> {
  const totals: Record<Seat, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  for (const seat of seatsPresent) {
    const hand = hands[seat];
    totals[seat] = hand ? handTotal(hand) : 0;
  }
  return totals;
}

function sumSeats(seats: readonly Seat[], handTotals: Record<Seat, number>): number {
  let total = 0;
  for (const seat of seats) {
    total += handTotals[seat];
  }
  return total;
}

function buildSides(
  teamMode: TeamMode,
  seatsPresent: readonly Seat[],
  handTotals: Record<Seat, number>,
): SideEntry[] {
  if (teamMode === 'pairs') {
    return [
      { seats: [...TEAM_A], total: sumSeats(TEAM_A, handTotals) },
      { seats: [...TEAM_B], total: sumSeats(TEAM_B, handTotals) },
    ];
  }
  return seatsPresent.map((seat) => ({
    seats: [seat],
    total: handTotals[seat],
  }));
}

/**
 * Rounds a non-negative score according to `rounding.mode` and `rounding.multiple`.
 * Values <= 0 always yield 0; `nearest` breaks ties upward per contract §1.
 */
export function roundScore(value: number, rounding: RuleSet['roundEnd']['rounding']): number {
  if (value <= 0) {
    return 0;
  }
  const m = rounding.multiple;
  if (rounding.mode === 'none' || m <= 1) {
    return value;
  }
  switch (rounding.mode) {
    case 'down':
      return Math.floor(value / m) * m;
    case 'up':
      return Math.ceil(value / m) * m;
    case 'nearest':
      return Math.floor((value + m / 2) / m) * m;
  }
}

/**
 * Computes immediate play points on a v2 multi-arm board using `ruleSet.spinner`
 * and `ruleSet.playScoring`.
 */
export function scorePlayV2(
  board: BoardStateV2,
  ruleSet: Pick<RuleSet, 'spinner' | 'playScoring'>,
): number {
  const { playScoring, spinner } = ruleSet;
  if (!playScoring.enabled) {
    return 0;
  }
  const openEnds = getOpenEnds(board, spinner);
  const sum = getEndsSum(openEnds, playScoring.doubleTipCountsBoth);
  if (sum === null || sum <= 0) {
    return 0;
  }
  if (sum % playScoring.sumMultipleOf !== 0) {
    return 0;
  }
  return playScoring.pointsMode === 'sum-divided' ? sum / playScoring.sumMultipleOf : sum;
}

/**
 * Resolves round-end scoring when `winnerSeat` empties their hand ("batida")
 * under v2 rounding rules.
 */
export function resolveDominoV2(
  hands: Partial<Record<Seat, readonly PieceId[]>>,
  seatsPresent: readonly Seat[],
  teamMode: TeamMode,
  winnerSeat: Seat,
  roundEnd: RuleSet['roundEnd'],
): RoundResult {
  const handTotals = computeHandTotals(hands, seatsPresent);

  let winnerSeats: Seat[];
  let opponentSeats: readonly Seat[];

  if (teamMode === 'pairs') {
    const isTeamA = TEAM_A.includes(winnerSeat);
    winnerSeats = [...(isTeamA ? TEAM_A : TEAM_B)];
    opponentSeats = isTeamA ? TEAM_B : TEAM_A;
  } else {
    winnerSeats = [winnerSeat];
    opponentSeats = seatsPresent.filter((seat) => seat !== winnerSeat);
  }

  const rawPoints = sumSeats(opponentSeats, handTotals);
  const pointsAwarded = roundScore(rawPoints, roundEnd.rounding);

  return {
    kind: 'domino',
    winnerSeats,
    pointsAwarded,
    handTotals,
  };
}

/**
 * Resolves a blocked round ("trancada") under v2 rules: supports `'none'` winner,
 * `'others-total'` vs `'others-minus-own'` formulas, rounding, and `minPoints` threshold.
 */
export function resolveBlockedV2(
  hands: Partial<Record<Seat, readonly PieceId[]>>,
  seatsPresent: readonly Seat[],
  teamMode: TeamMode,
  roundEnd: RuleSet['roundEnd'],
): RoundResult {
  const handTotals = computeHandTotals(hands, seatsPresent);

  if (roundEnd.blocked.winner === 'none') {
    return {
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals,
    };
  }

  const sides = buildSides(teamMode, seatsPresent, handTotals);
  if (sides.length === 0) {
    return {
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals,
    };
  }

  let minTotal = Infinity;
  for (const side of sides) {
    if (side.total < minTotal) {
      minTotal = side.total;
    }
  }

  const minSides = sides.filter((side) => side.total === minTotal);
  if (minSides.length > 1 && roundEnd.blocked.tieNobodyScores) {
    return {
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals,
    };
  }

  const winnerSide = minSides[0]!;
  let othersTotal = 0;
  for (const side of sides) {
    if (side !== winnerSide) {
      othersTotal += side.total;
    }
  }

  const ownTotal = winnerSide.total;
  const rawPoints =
    roundEnd.blocked.formula === 'others-minus-own'
      ? Math.max(0, othersTotal - ownTotal)
      : othersTotal;
  const rounded = roundScore(rawPoints, roundEnd.rounding);
  const pointsAwarded = rounded < roundEnd.blocked.minPoints ? 0 : rounded;

  return {
    kind: 'blocked',
    winnerSeats: winnerSide.seats,
    pointsAwarded,
    handTotals,
  };
}
