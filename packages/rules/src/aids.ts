import { placePiece } from './board.js';
import { getLegalActions } from './game.js';
import { parsePiece, pips } from './pieces.js';
import { scoreAfterPlay } from './scoring.js';
import type {
  GameState,
  LegalPlay,
  PieceId,
  PlayablePiece,
  PlayerViewAids,
  ScoringMove,
  Seat,
  SuggestedMove,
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

function computeSuggestedMove(state: GameState, plays: readonly LegalPlay[], hand: readonly PieceId[]): SuggestedMove | undefined {
  if (plays.length === 0) {
    return undefined;
  }

  const pipCounts = [0, 0, 0, 0, 0, 0, 0];
  for (const pieceId of hand) {
    const [a, b] = parsePiece(pieceId);
    pipCounts[a] = (pipCounts[a] ?? 0) + 1;
    if (b !== a) {
      pipCounts[b] = (pipCounts[b] ?? 0) + 1;
    }
  }

  let best: LegalPlay = plays[0]!;
  let bestScore = -1;
  let bestPips = -1;
  let bestDiversity = -1;

  for (const play of plays) {
    const placed = placePiece(state.board, play.pieceId, play.side);
    const immediate = placed.ok ? scoreAfterPlay(placed.board) : 0;
    const piecePips = pips(play.pieceId);
    const [a, b] = parsePiece(play.pieceId);
    const remainingHandCounts = [...pipCounts];
    remainingHandCounts[a] = Math.max(0, (remainingHandCounts[a] ?? 0) - 1);
    if (b !== a) {
      remainingHandCounts[b] = Math.max(0, (remainingHandCounts[b] ?? 0) - 1);
    }
    const diversity = remainingHandCounts.filter((c) => c > 0).length;

    if (
      immediate > bestScore ||
      (immediate === bestScore && piecePips > bestPips) ||
      (immediate === bestScore && piecePips === bestPips && diversity > bestDiversity)
    ) {
      best = play;
      bestScore = immediate;
      bestPips = piecePips;
      bestDiversity = diversity;
    }
  }

  return { pieceId: best.pieceId, side: best.side };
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
    const suggested = computeSuggestedMove(state, legal.plays, state.hands[seat] ?? []);
    if (suggested) {
      aids.suggested = suggested;
    }
  }

  return aids;
}
