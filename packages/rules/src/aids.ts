import { placePiece } from './board.js';
import { getLegalActions } from './game.js';
import { parsePiece } from './pieces.js';
import { scoreAfterPlay } from './scoring.js';
import { suggestBestMove } from './suggest.js';
import type {
  GameState,
  LegalPlay,
  PieceId,
  PlayablePiece,
  PlayerViewAids,
  ScoringMove,
  Seat,
} from './types.js';

const PIECES_PER_PIP = 7;

function groupPlayable(plays: readonly LegalPlay[]): PlayablePiece[] {
  const byPiece = new Map<PieceId, PlayablePiece>();
  for (const play of plays) {
    const existing = byPiece.get(play.pieceId);
    if (existing) {
      if (!existing.sides.includes(play.side)) {
        existing.sides.push(play.side);
      }
    } else {
      byPiece.set(play.pieceId, { pieceId: play.pieceId, sides: [play.side] });
    }
  }
  return [...byPiece.values()];
}

function computeScoringMoves(state: GameState, plays: readonly LegalPlay[]): ScoringMove[] {
  const moves: ScoringMove[] = [];
  for (const play of plays) {
    const placed = placePiece(state.board, play.pieceId, play.side);
    if (!placed.ok) {
      continue;
    }
    const points = scoreAfterPlay(placed.board);
    if (points > 0) {
      moves.push({
        pieceId: play.pieceId,
        side: play.side,
        points,
      });
    }
  }
  return moves;
}

/**
 * Counts how many pieces containing each pip `0..6` are still unseen by `seat`
 * (i.e. in opponents' hands or in the boneyard, excluding `seat`'s hand and `board.chain`).
 */
export function computeRemainingByNumber(state: GameState, seat: Seat): number[] {
  const counts = [
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
    PIECES_PER_PIP,
  ];

  const markSeen = (pieceId: PieceId) => {
    const [a, b] = parsePiece(pieceId);
    counts[a] = Math.max(0, (counts[a] ?? 0) - 1);
    if (b !== a) {
      counts[b] = Math.max(0, (counts[b] ?? 0) - 1);
    }
  };

  for (const pieceId of state.hands[seat] ?? []) {
    markSeen(pieceId);
  }
  for (const placed of state.board.chain) {
    markSeen(placed.pieceId);
  }

  return counts;
}

/**
 * Builds the `PlayerViewAids` object strictly omitting keys whose toggle in
 * `state.config.aids` is `false`.
 */
export function buildPlayerViewAids(
  state: GameState,
  seat: Seat,
  handCounts: Record<Seat, number>,
): PlayerViewAids {
  const aidsConfig = state.config.aids;
  const aids: PlayerViewAids = {};
  const legal = getLegalActions(state, seat);

  if (aidsConfig.highlightPlayable) {
    aids.playable = groupPlayable(legal.plays);
  }
  if (aidsConfig.showEnds) {
    aids.ends = state.board.ends ? [state.board.ends[0], state.board.ends[1]] : null;
  }
  if (aidsConfig.showBoneyardCount) {
    aids.boneyardCount = state.boneyard.length;
  }
  if (aidsConfig.showHandCounts) {
    aids.handCounts = { ...handCounts };
  }
  if (aidsConfig.scoringHint) {
    aids.scoringMoves = computeScoringMoves(state, legal.plays);
  }
  if (aidsConfig.remainingCount) {
    aids.remainingByNumber = computeRemainingByNumber(state, seat);
  }
  if (aidsConfig.suggestBestMove) {
    const suggested = suggestBestMove(state.hands[seat] ?? [], state.board, legal.plays);
    if (suggested) {
      aids.suggested = suggested;
    }
  }

  return aids;
}
