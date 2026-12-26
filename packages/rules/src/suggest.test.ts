import { describe, expect, it } from 'vitest';
import { emptyBoard, placePiece } from './board.js';
import { suggestBestMove } from './suggest.js';
import type { BoardState, PieceId } from './types.js';

function buildBoard(moves: Array<{ pieceId: PieceId; side: 'left' | 'right' }>): BoardState {
  let board = emptyBoard();
  for (const move of moves) {
    const res = placePiece(board, move.pieceId, move.side);
    if (!res.ok) {
      throw new Error(`Invalid test board setup: ${res.error.message}`);
    }
    board = res.board;
  }
  return board;
}

describe('suggestBestMove (A7)', () => {
  it('returns null when hand is empty or no legal plays exist', () => {
    expect(suggestBestMove([], emptyBoard())).toBeNull();

    const board = buildBoard([
      { pieceId: '6-6', side: 'left' },
      { pieceId: '1-6', side: 'right' },
    ]);
    // Open ends are [6, 1]
    expect(suggestBestMove(['0-2', '3-4', '2-5'], board)).toBeNull();
    expect(suggestBestMove(['1-2', '6-5'], board, [])).toBeNull();
  });

  it('prioritizes immediate scoring plays over heavier non-scoring pieces', () => {
    // Empty board: '5-5' scores 10, '2-3' scores 5, '6-6' scores 0 (even though 6-6 has 12 pips)
    expect(suggestBestMove(['6-6', '2-3', '5-5'], emptyBoard())).toEqual({
      pieceId: '5-5',
      side: 'left',
    });

    // Board [6-6] -> ends [6, 6] (single piece, next play makes 2+ pieces where 6-6 counts as 12)
    // '3-6' -> 3 + 12 = 15 pts; '5-6' -> 5 + 12 = 17 (0 pts)
    const singleDouble = buildBoard([{ pieceId: '6-6', side: 'left' }]);
    expect(suggestBestMove(['5-6', '3-6', '4-6'], singleDouble)).toEqual({
      pieceId: '3-6',
      side: 'left',
    });
  });

  it('chooses the highest immediate score among multiple scoring plays', () => {
    // Board: [3-5, 5-6] -> ends [3, 6]
    // '6-6' on right -> 3 + 12 = 15 pts
    // '3-4' on left  -> 4 + 6 = 10 pts
    // '0-3' on left  -> 0 + 6 = 6 (0 pts)
    const board = buildBoard([
      { pieceId: '3-5', side: 'left' },
      { pieceId: '5-6', side: 'right' },
    ]);

    expect(suggestBestMove(['0-3', '3-4', '6-6'], board)).toEqual({
      pieceId: '6-6',
      side: 'right',
    });
  });

  it('breaks equal-score ties by playing the piece with the highest pip sum', () => {
    // Board: [0-4, 4-5] -> ends [0, 5]
    // '0-5' on left  -> ends [5, 5] = 10 pts, piece sum = 5
    // '5-5' on right -> ends [0, 5(double=10)] = 10 pts, piece sum = 10
    const scoringTieBoard = buildBoard([
      { pieceId: '0-4', side: 'left' },
      { pieceId: '4-5', side: 'right' },
    ]);
    expect(suggestBestMove(['0-5', '5-5'], scoringTieBoard)).toEqual({
      pieceId: '5-5',
      side: 'right',
    });

    // Non-scoring tie: board [1-2] -> ends [1, 2]
    // '1-6' on left -> ends [6, 2] = 8 (0 pts), sum = 7
    // '2-3' on right -> ends [1, 3] = 4 (0 pts), sum = 5
    const nonScoringBoard = buildBoard([{ pieceId: '1-2', side: 'left' }]);
    expect(suggestBestMove(['2-3', '1-6'], nonScoringBoard)).toEqual({
      pieceId: '1-6',
      side: 'left',
    });
  });

  it('breaks equal-score and equal-pip-sum ties by keeping greater pip diversity in hand', () => {
    // Board: [1-2] -> ends [1, 2]
    // Hand: ['1-4', '2-3', '4-6']
    // - Play '1-4' (sum 5, ends [4, 2]=6 -> 0 pts): remaining ['2-3', '4-6'] -> pips {2, 3, 4, 6} -> diversity 4
    // - Play '2-3' (sum 5, ends [1, 3]=4 -> 0 pts): remaining ['1-4', '4-6'] -> pips {1, 4, 6} -> diversity 3
    const board = buildBoard([{ pieceId: '1-2', side: 'left' }]);
    expect(suggestBestMove(['2-3', '1-4', '4-6'], board)).toEqual({
      pieceId: '1-4',
      side: 'left',
    });
  });

  it('is strictly deterministic across repeated calls and hand orderings', () => {
    const board = buildBoard([
      { pieceId: '2-4', side: 'left' },
      { pieceId: '4-6', side: 'right' },
    ]);
    const handA: PieceId[] = ['0-2', '1-6', '2-2', '3-6', '5-5'];
    const handB: PieceId[] = ['5-5', '3-6', '2-2', '1-6', '0-2'];

    const first = suggestBestMove(handA, board);
    const second = suggestBestMove(handA, board);
    const reordered = suggestBestMove(handB, board);

    expect(first).not.toBeNull();
    expect(second).toEqual(first);
    expect(reordered).toEqual(first);
  });

  it('respects allowedPlays override when provided', () => {
    const board = emptyBoard();
    // '5-5' would score 10, but Round 1 opening forces '6-6'
    expect(suggestBestMove(['5-5', '6-6'], board, [{ pieceId: '6-6', side: 'left' }])).toEqual({
      pieceId: '6-6',
      side: 'left',
    });
  });
});
