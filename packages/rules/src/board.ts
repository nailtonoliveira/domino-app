import { isDouble, parsePiece, pips } from './pieces.js';
import type {
  BoardEnds,
  BoardState,
  LegalPlay,
  PieceId,
  PlacedPiece,
  PlacementSide,
  RuleError,
} from './types.js';

/** Result of attempting to place a piece on the board. */
export type PlacePieceResult =
  | { ok: true; board: BoardState; placed: PlacedPiece }
  | { ok: false; error: RuleError };

/** Returns a fresh empty straight-line board state. */
export function emptyBoard(): BoardState {
  return { chain: [], ends: null };
}

function leftPip(placed: PlacedPiece): number {
  const [a, b] = parsePiece(placed.pieceId);
  return placed.flipped ? b : a;
}

function rightPip(placed: PlacedPiece): number {
  const [a, b] = parsePiece(placed.pieceId);
  return placed.flipped ? a : b;
}

/** Returns the `[left, right]` open pip values of the board, or `null` when empty. */
export function getBoardEnds(board: BoardState): BoardEnds | null {
  const first = board.chain[0];
  const last = board.chain[board.chain.length - 1];
  if (!first || !last) {
    return null;
  }
  return [leftPip(first), rightPip(last)];
}

/**
 * Computes the Cinco Pontos open-ends sum for scoring:
 * - Empty board: 0
 * - Single piece: sum of both ends (`a + b`)
 * - 2+ pieces: each end contributes `2 * pip` if its outermost piece is a double, else `pip`.
 */
export function endValue(board: BoardState): number {
  if (board.chain.length === 0) {
    return 0;
  }

  const first = board.chain[0];
  const last = board.chain[board.chain.length - 1];
  if (!first || !last) {
    return 0;
  }

  if (board.chain.length === 1) {
    return pips(first.pieceId);
  }

  const ends = getBoardEnds(board);
  if (!ends) {
    return 0;
  }

  const leftContribution = isDouble(first.pieceId) ? ends[0] * 2 : ends[0];
  const rightContribution = isDouble(last.pieceId) ? ends[1] * 2 : ends[1];
  return leftContribution + rightContribution;
}

/** Lists all legal `(pieceId, side)` plays for a hand against the current board. */
export function legalPlays(hand: readonly PieceId[], board: BoardState): LegalPlay[] {
  const ends = getBoardEnds(board);
  if (!ends) {
    return hand.map((pieceId) => ({ pieceId, side: 'left' }));
  }

  const [leftEnd, rightEnd] = ends;
  const plays: LegalPlay[] = [];

  for (const pieceId of hand) {
    const [a, b] = parsePiece(pieceId);
    if (a === leftEnd || b === leftEnd) {
      plays.push({ pieceId, side: 'left' });
    }
    if (a === rightEnd || b === rightEnd) {
      plays.push({ pieceId, side: 'right' });
    }
  }

  return plays;
}

function orientForLeft(piece: PieceId, leftEnd: number): { flipped: boolean; newLeft: number } {
  const [a, b] = parsePiece(piece);
  if (a === b) {
    return { flipped: false, newLeft: a };
  }
  if (b === leftEnd) {
    return { flipped: false, newLeft: a };
  }
  return { flipped: true, newLeft: b };
}

function orientForRight(piece: PieceId, rightEnd: number): { flipped: boolean; newRight: number } {
  const [a, b] = parsePiece(piece);
  if (a === b) {
    return { flipped: false, newRight: b };
  }
  if (a === rightEnd) {
    return { flipped: false, newRight: b };
  }
  return { flipped: true, newRight: a };
}

/**
 * Purely places a piece onto the board on the given side, computing its inward-facing
 * `flipped` orientation and updating `ends`.
 */
export function placePiece(
  board: BoardState,
  piece: PieceId,
  side: PlacementSide,
): PlacePieceResult {
  const [a, b] = parsePiece(piece);
  const ends = getBoardEnds(board);

  if (!ends) {
    const placed: PlacedPiece = { pieceId: piece, flipped: false, side: 'start' };
    return {
      ok: true,
      board: { chain: [placed], ends: [a, b] },
      placed,
    };
  }

  if (side !== 'left' && side !== 'right') {
    return {
      ok: false,
      error: {
        code: 'ILLEGAL_SIDE',
        message: `Cannot use placement side '${side}' on a non-empty board.`,
      },
    };
  }

  const [leftEnd, rightEnd] = ends;
  const matchesLeft = a === leftEnd || b === leftEnd;
  const matchesRight = a === rightEnd || b === rightEnd;

  if (!matchesLeft && !matchesRight) {
    return {
      ok: false,
      error: {
        code: 'ILLEGAL_MOVE',
        message: `Piece ${piece} does not match open ends [${leftEnd}, ${rightEnd}].`,
      },
    };
  }

  if (side === 'left') {
    if (!matchesLeft) {
      return {
        ok: false,
        error: {
          code: 'ILLEGAL_SIDE',
          message: `Piece ${piece} does not match left end ${leftEnd}.`,
        },
      };
    }

    const { flipped, newLeft } = orientForLeft(piece, leftEnd);
    const placed: PlacedPiece = { pieceId: piece, flipped, side: 'left' };
    return {
      ok: true,
      board: {
        chain: [placed, ...board.chain],
        ends: [newLeft, rightEnd],
      },
      placed,
    };
  }

  if (!matchesRight) {
    return {
      ok: false,
      error: {
        code: 'ILLEGAL_SIDE',
        message: `Piece ${piece} does not match right end ${rightEnd}.`,
      },
    };
  }

  const { flipped, newRight } = orientForRight(piece, rightEnd);
  const placed: PlacedPiece = { pieceId: piece, flipped, side: 'right' };
  return {
    ok: true,
    board: {
      chain: [...board.chain, placed],
      ends: [leftEnd, newRight],
    },
    placed,
  };
}
