import { parsePiece, pieceId, pips } from './pieces.js';
import type { GameState, PieceId, Pip, Seat } from './types.js';

export type FirstRoundStarter = {
  starterSeat: Seat;
  pieceId: PieceId | null;
};

const DOUBLES_DESC: readonly PieceId[] = [
  pieceId(6, 6),
  pieceId(5, 5),
  pieceId(4, 4),
  pieceId(3, 3),
  pieceId(2, 2),
  pieceId(1, 1),
  pieceId(0, 0),
];

/**
 * Determines who starts Round 1 per contract §3.2:
 * 1. Seat holding the highest double (`6-6` down to `0-0`), who must play it.
 * 2. Fallback when no seat holds a double: seat holding the piece with highest pip sum
 *    (tie-broken by highest single pip), who must play it.
 */
export function findFirstRoundStarter(
  hands: Record<Seat, readonly PieceId[]>,
  seatsPresent: readonly Seat[],
): FirstRoundStarter {
  for (const dbl of DOUBLES_DESC) {
    for (const seat of seatsPresent) {
      if (hands[seat].includes(dbl)) {
        return { starterSeat: seat, pieceId: dbl };
      }
    }
  }

  let bestSeat: Seat = seatsPresent[0] ?? 0;
  let bestPiece: PieceId | null = null;
  let bestSum = -1;
  let bestHighPip: Pip | -1 = -1;

  for (const seat of seatsPresent) {
    for (const piece of hands[seat]) {
      const sum = pips(piece);
      const [, highPip] = parsePiece(piece);
      if (sum > bestSum || (sum === bestSum && highPip > bestHighPip)) {
        bestSum = sum;
        bestHighPip = highPip;
        bestPiece = piece;
        bestSeat = seat;
      }
    }
  }

  return { starterSeat: bestSeat, pieceId: bestPiece };
}

/**
 * Determines the starting seat for the next round per contract §3.2:
 * - Blocked tie: same starter as the previous round.
 * - Domino win: the winning seat that emptied its hand (important in pairs mode).
 * - Blocked win: the winning seat (or first seat of winning team).
 */
export function findNextRoundStarter(state: GameState): Seat {
  const result = state.lastResult;
  if (!result || result.kind === 'blocked-tie' || result.winnerSeats.length === 0) {
    return state.starterSeat;
  }

  if (result.kind === 'domino') {
    const emptyWinner = result.winnerSeats.find((seat) => state.hands[seat].length === 0);
    if (emptyWinner !== undefined) {
      return emptyWinner;
    }
  }

  return result.winnerSeats[0] ?? state.starterSeat;
}

/** Advances turn to the next seat in `seatsPresent` (modulo player count). */
export function nextTurnSeat(seatsPresent: readonly Seat[], currentSeat: Seat): Seat {
  const index = seatsPresent.indexOf(currentSeat);
  if (index === -1 || seatsPresent.length === 0) {
    return seatsPresent[0] ?? currentSeat;
  }
  return seatsPresent[(index + 1) % seatsPresent.length] as Seat;
}
