import { endValue } from './board.js';
import { pips } from './pieces.js';
import type { BoardState, PieceId, RoundResult, Seat, TeamMode } from './types.js';

const ALL_SEATS: readonly Seat[] = [0, 1, 2, 3];
const TEAM_A: readonly Seat[] = [0, 2];
const TEAM_B: readonly Seat[] = [1, 3];

/**
 * Returns the immediate Five Points scored after a play:
 * `sum` when `sum > 0 && sum % 5 === 0`, otherwise `0`.
 */
export function scoreAfterPlay(board: BoardState): number {
  const sum = endValue(board);
  return sum > 0 && sum % 5 === 0 ? sum : 0;
}

/**
 * Rounds a non-negative pip total to the nearest multiple of 5 (half-up).
 * Examples: 12->10, 13->15, 17->15, 18->20, 22->20, 23->25.
 */
export function roundToNearest5(value: number): number {
  if (value <= 0) {
    return 0;
  }
  return Math.round(value / 5) * 5;
}

/** Computes the total pip count of all pieces in a hand. */
export function handTotal(hand: readonly PieceId[]): number {
  let total = 0;
  for (const piece of hand) {
    total += pips(piece);
  }
  return total;
}

function computeHandTotals(hands: Partial<Record<Seat, readonly PieceId[]>>): Record<Seat, number> {
  return {
    0: hands[0] ? handTotal(hands[0]) : 0,
    1: hands[1] ? handTotal(hands[1]) : 0,
    2: hands[2] ? handTotal(hands[2]) : 0,
    3: hands[3] ? handTotal(hands[3]) : 0,
  };
}

function resolveActiveSeats(
  hands: Partial<Record<Seat, readonly PieceId[]>>,
  teamMode: TeamMode,
  seatsPresent?: readonly Seat[],
): Seat[] {
  if (seatsPresent) {
    return [...seatsPresent];
  }
  if (teamMode === 'pairs') {
    return [...ALL_SEATS];
  }
  return ALL_SEATS.filter((seat) => hands[seat] !== undefined);
}

function sumSeats(seats: readonly Seat[], handTotals: Record<Seat, number>): number {
  let total = 0;
  for (const seat of seats) {
    total += handTotals[seat];
  }
  return total;
}

/**
 * Resolves round-end bonus points when `winnerSeat` empties their hand ("batida").
 * Per contract §4.2, awards the sum of opponents' remaining pips rounded to nearest 5.
 */
export function resolveDomino(
  hands: Partial<Record<Seat, readonly PieceId[]>>,
  winnerSeat: Seat,
  teamMode: TeamMode,
  seatsPresent?: readonly Seat[],
): RoundResult {
  const handTotals = computeHandTotals(hands);

  if (teamMode === 'pairs') {
    const winnerTeam = TEAM_A.includes(winnerSeat) ? TEAM_A : TEAM_B;
    const opponentTeam = winnerTeam === TEAM_A ? TEAM_B : TEAM_A;
    const opponentTotal = sumSeats(opponentTeam, handTotals);
    return {
      kind: 'domino',
      winnerSeats: [...winnerTeam],
      pointsAwarded: roundToNearest5(opponentTotal),
      handTotals,
    };
  }

  const activeSeats = resolveActiveSeats(hands, teamMode, seatsPresent);
  const opponentTotal = sumSeats(
    activeSeats.filter((seat) => seat !== winnerSeat),
    handTotals,
  );

  return {
    kind: 'domino',
    winnerSeats: [winnerSeat],
    pointsAwarded: roundToNearest5(opponentTotal),
    handTotals,
  };
}

/**
 * Resolves a blocked round ("trancada") per contract §4.3:
 * - Individual: seat with strictly lowest handTotal wins the rounded sum of all others' pips; tie -> 0 pts.
 * - Pairs: team (0&2 vs 1&3) with strictly lowest combined handTotal wins the rounded sum of opponents' pips; tie -> 0 pts.
 */
export function resolveBlocked(
  hands: Partial<Record<Seat, readonly PieceId[]>>,
  teamMode: TeamMode,
  seatsPresent?: readonly Seat[],
): RoundResult {
  const handTotals = computeHandTotals(hands);

  if (teamMode === 'pairs') {
    const teamATotal = handTotals[0] + handTotals[2];
    const teamBTotal = handTotals[1] + handTotals[3];

    if (teamATotal === teamBTotal) {
      return {
        kind: 'blocked-tie',
        winnerSeats: [],
        pointsAwarded: 0,
        handTotals,
      };
    }

    if (teamATotal < teamBTotal) {
      return {
        kind: 'blocked',
        winnerSeats: [...TEAM_A],
        pointsAwarded: roundToNearest5(teamBTotal),
        handTotals,
      };
    }

    return {
      kind: 'blocked',
      winnerSeats: [...TEAM_B],
      pointsAwarded: roundToNearest5(teamATotal),
      handTotals,
    };
  }

  const activeSeats = resolveActiveSeats(hands, teamMode, seatsPresent);
  if (activeSeats.length === 0) {
    return {
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals,
    };
  }

  let minTotal = Infinity;
  for (const seat of activeSeats) {
    if (handTotals[seat] < minTotal) {
      minTotal = handTotals[seat];
    }
  }

  const lowestSeats = activeSeats.filter((seat) => handTotals[seat] === minTotal);
  if (lowestSeats.length !== 1) {
    return {
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals,
    };
  }

  const winnerSeat = lowestSeats[0]!;
  const othersTotal = sumSeats(
    activeSeats.filter((seat) => seat !== winnerSeat),
    handTotals,
  );

  return {
    kind: 'blocked',
    winnerSeats: [winnerSeat],
    pointsAwarded: roundToNearest5(othersTotal),
    handTotals,
  };
}
