import { describe, expect, it } from 'vitest';
import { emptyBoard, endValue, getBoardEnds, legalPlays, placePiece } from './board.js';
import type { BoardState, PieceId, PlacementSide } from './types.js';

function mustPlace(board: BoardState, piece: PieceId, side: PlacementSide): BoardState {
  const result = placePiece(board, piece, side);
  if (!result.ok) {
    throw new Error(`Expected placement of ${piece} on ${side} to succeed: ${result.error.code}`);
  }
  return result.board;
}

describe('board & plays (A3)', () => {
  it('emptyBoard returns empty chain, null ends, and endValue 0', () => {
    const board = emptyBoard();
    expect(board).toEqual({ chain: [], ends: null });
    expect(getBoardEnds(board)).toBeNull();
    expect(endValue(board)).toBe(0);
  });

  it('handles first piece placement for doubles and non-doubles without mutating input', () => {
    const initial = emptyBoard();

    const nonDouble = placePiece(initial, '2-3', 'right');
    expect(initial).toEqual({ chain: [], ends: null });
    expect(nonDouble.ok).toBe(true);
    if (nonDouble.ok) {
      expect(nonDouble.placed).toEqual({ pieceId: '2-3', flipped: false, side: 'start' });
      expect(getBoardEnds(nonDouble.board)).toEqual([2, 3]);
      expect(endValue(nonDouble.board)).toBe(5);
    }

    const doubleSix = placePiece(initial, '6-6', 'left');
    expect(doubleSix.ok).toBe(true);
    if (doubleSix.ok) {
      expect(doubleSix.placed).toEqual({ pieceId: '6-6', flipped: false, side: 'start' });
      expect(getBoardEnds(doubleSix.board)).toEqual([6, 6]);
      expect(endValue(doubleSix.board)).toBe(12);
    }

    const doubleFive = placePiece(initial, '5-5', 'start');
    expect(doubleFive.ok).toBe(true);
    if (doubleFive.ok) {
      expect(endValue(doubleFive.board)).toBe(10);
    }

    const doubleZero = placePiece(initial, '0-0', 'left');
    expect(doubleZero.ok).toBe(true);
    if (doubleZero.ok) {
      expect(endValue(doubleZero.board)).toBe(0);
    }
  });

  it('computes flipped orientation correctly for left and right placements', () => {
    const start = mustPlace(emptyBoard(), '3-5', 'left'); // [3|5]

    // Place 1-3 on left: b=3 touches leftEnd=3 -> unflipped [1|3][3|5]
    const leftUnflipped = placePiece(start, '1-3', 'left');
    expect(leftUnflipped.ok).toBe(true);
    if (leftUnflipped.ok) {
      expect(leftUnflipped.placed).toEqual({ pieceId: '1-3', flipped: false, side: 'left' });
      expect(getBoardEnds(leftUnflipped.board)).toEqual([1, 5]);
    }

    // Place 3-6 on left: a=3 touches leftEnd=3 -> flipped [6|3][3|5]
    const leftFlipped = placePiece(start, '3-6', 'left');
    expect(leftFlipped.ok).toBe(true);
    if (leftFlipped.ok) {
      expect(leftFlipped.placed).toEqual({ pieceId: '3-6', flipped: true, side: 'left' });
      expect(getBoardEnds(leftFlipped.board)).toEqual([6, 5]);
    }

    // Place 5-6 on right: a=5 touches rightEnd=5 -> unflipped [3|5][5|6]
    const rightUnflipped = placePiece(start, '5-6', 'right');
    expect(rightUnflipped.ok).toBe(true);
    if (rightUnflipped.ok) {
      expect(rightUnflipped.placed).toEqual({ pieceId: '5-6', flipped: false, side: 'right' });
      expect(getBoardEnds(rightUnflipped.board)).toEqual([3, 6]);
    }

    // Place 2-5 on right: b=5 touches rightEnd=5 -> flipped [3|5][5|2]
    const rightFlipped = placePiece(start, '2-5', 'right');
    expect(rightFlipped.ok).toBe(true);
    if (rightFlipped.ok) {
      expect(rightFlipped.placed).toEqual({ pieceId: '2-5', flipped: true, side: 'right' });
      expect(getBoardEnds(rightFlipped.board)).toEqual([3, 2]);
    }

    // Original board remains untouched
    expect(start.chain).toHaveLength(1);
    expect(getBoardEnds(start)).toEqual([3, 5]);
  });

  it('scores doubles on left, right, and both ends as 2x pip value for 2+ pieces', () => {
    // Contract §4.1: "Pontas 6-6 (dupla na ponta=12) e 3 → 15"
    let board = mustPlace(emptyBoard(), '6-6', 'left');
    expect(endValue(board)).toBe(12);

    board = mustPlace(board, '3-6', 'right'); // chain: [6-6][6-3], ends: [6, 3]
    expect(getBoardEnds(board)).toEqual([6, 3]);
    expect(endValue(board)).toBe(15); // 12 + 3

    // Double on right end too: play 3-3 on right -> [6-6][6-3][3-3]
    const bothDoubles = mustPlace(board, '3-3', 'right');
    expect(getBoardEnds(bothDoubles)).toEqual([6, 3]);
    expect(endValue(bothDoubles)).toBe(18); // 12 + 6

    // Double on right end only: [4-6][6-6] -> 4 + 12 = 16
    const rightDoubleOnly = mustPlace(mustPlace(emptyBoard(), '4-6', 'left'), '6-6', 'right');
    expect(getBoardEnds(rightDoubleOnly)).toEqual([4, 6]);
    expect(endValue(rightDoubleOnly)).toBe(16);

    // Double on left end only after playing from non-double start: [4-4][4-6] -> 8 + 6 = 14
    const leftDoubleOnly = mustPlace(mustPlace(emptyBoard(), '4-6', 'left'), '4-4', 'left');
    expect(getBoardEnds(leftDoubleOnly)).toEqual([4, 6]);
    expect(endValue(leftDoubleOnly)).toBe(14);

    // Double covered later no longer counts 2x: [1-6][6-6][6-3] -> 1 + 3 = 4
    const coveredDouble = mustPlace(board, '1-6', 'left');
    expect(getBoardEnds(coveredDouble)).toEqual([1, 3]);
    expect(endValue(coveredDouble)).toBe(4);
  });

  it('legalPlays lists left plays on empty board and both sides when piece matches both ends', () => {
    const empty = emptyBoard();
    expect(legalPlays(['0-0', '3-5', '6-6'], empty)).toEqual([
      { pieceId: '0-0', side: 'left' },
      { pieceId: '3-5', side: 'left' },
      { pieceId: '6-6', side: 'left' },
    ]);

    // Board ends [4, 6]
    const board = mustPlace(empty, '4-6', 'left');
    const plays = legalPlays(['4-6', '1-4', '2-6', '0-1', '6-6'], board);
    expect(plays).toEqual([
      { pieceId: '4-6', side: 'left' },
      { pieceId: '4-6', side: 'right' },
      { pieceId: '1-4', side: 'left' },
      { pieceId: '2-6', side: 'right' },
      { pieceId: '6-6', side: 'right' },
    ]);
  });

  it('rejects wrong side with ILLEGAL_SIDE and non-matching pieces with ILLEGAL_MOVE', () => {
    const board = mustPlace(emptyBoard(), '4-6', 'left'); // ends [4, 6]

    // 1-4 only matches left, placing on right must fail with ILLEGAL_SIDE
    const wrongRight = placePiece(board, '1-4', 'right');
    expect(wrongRight.ok).toBe(false);
    if (!wrongRight.ok) {
      expect(wrongRight.error.code).toBe('ILLEGAL_SIDE');
    }

    // 2-6 only matches right, placing on left must fail with ILLEGAL_SIDE
    const wrongLeft = placePiece(board, '2-6', 'left');
    expect(wrongLeft.ok).toBe(false);
    if (!wrongLeft.ok) {
      expect(wrongLeft.error.code).toBe('ILLEGAL_SIDE');
    }

    // 'start' on non-empty board must fail with ILLEGAL_SIDE
    const wrongStart = placePiece(board, '1-4', 'start');
    expect(wrongStart.ok).toBe(false);
    if (!wrongStart.ok) {
      expect(wrongStart.error.code).toBe('ILLEGAL_SIDE');
    }

    // 0-1 matches neither end -> ILLEGAL_MOVE
    const noMatch = placePiece(board, '0-1', 'left');
    expect(noMatch.ok).toBe(false);
    if (!noMatch.ok) {
      expect(noMatch.error.code).toBe('ILLEGAL_MOVE');
    }
  });
});
