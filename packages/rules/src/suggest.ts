import { legalPlays, placePiece } from './board.js';
import { parsePiece, pips } from './pieces.js';
import { scoreAfterPlay } from './scoring.js';
import type { BoardState, LegalPlay, PieceId, SuggestedMove } from './types.js';

type EvaluatedMove = {
  play: LegalPlay;
  immediatePoints: number;
  piecePips: number;
  diversity: number;
};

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

function isBetterCandidate(candidate: EvaluatedMove, currentBest: EvaluatedMove): boolean {
  if (candidate.immediatePoints !== currentBest.immediatePoints) {
    return candidate.immediatePoints > currentBest.immediatePoints;
  }
  if (candidate.piecePips !== currentBest.piecePips) {
    return candidate.piecePips > currentBest.piecePips;
  }
  if (candidate.diversity !== currentBest.diversity) {
    return candidate.diversity > currentBest.diversity;
  }
  if (candidate.play.pieceId !== currentBest.play.pieceId) {
    return candidate.play.pieceId < currentBest.play.pieceId;
  }
  return candidate.play.side < currentBest.play.side;
}

/**
 * Deterministic greedy heuristic (§7 of contract) to suggest the best legal move:
 * 1. Highest immediate Five Points scored.
 * 2. Tie-break: highest pip-sum piece played from hand.
 * 3. Tie-break: highest distinct pip diversity remaining in hand.
 * 4. Canonical tie-break on `(pieceId, side)` for order-independent determinism.
 */
export function suggestBestMove(
  hand: readonly PieceId[],
  board: BoardState,
  allowedPlays?: readonly LegalPlay[],
): SuggestedMove | null {
  const plays = allowedPlays ?? legalPlays(hand, board);
  if (plays.length === 0) {
    return null;
  }

  const pipCounts = countPipsInHand(hand);
  let best: EvaluatedMove | null = null;

  for (const play of plays) {
    const placed = placePiece(board, play.pieceId, play.side);
    if (!placed.ok) {
      continue;
    }

    const candidate: EvaluatedMove = {
      play,
      immediatePoints: scoreAfterPlay(placed.board),
      piecePips: pips(play.pieceId),
      diversity: remainingDiversity(pipCounts, play.pieceId),
    };

    if (!best || isBetterCandidate(candidate, best)) {
      best = candidate;
    }
  }

  return best ? { pieceId: best.play.pieceId, side: best.play.side } : null;
}
