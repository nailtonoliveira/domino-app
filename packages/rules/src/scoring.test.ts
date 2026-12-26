import { describe, expect, it } from 'vitest';
import { emptyBoard, placePiece } from './board.js';
import {
  handTotal,
  resolveBlocked,
  resolveDomino,
  roundToNearest5,
  scoreAfterPlay,
} from './scoring.js';
import type { BoardState, PieceId, PlacementSide } from './types.js';

function playSequence(steps: Array<[PieceId, PlacementSide]>): BoardState {
  let board = emptyBoard();
  for (const [piece, side] of steps) {
    const res = placePiece(board, piece, side);
    if (!res.ok) {
      throw new Error(`Failed placing ${piece} on ${side}: ${res.error.code}`);
    }
    board = res.board;
  }
  return board;
}

describe('scoring (A4)', () => {
  it('scoreAfterPlay matches all examples in contract §4.1', () => {
    // [6|6] alone -> sum 12 -> 0
    expect(scoreAfterPlay(playSequence([['6-6', 'left']]))).toBe(0);
    // [5|5] alone -> sum 10 -> 10
    expect(scoreAfterPlay(playSequence([['5-5', 'left']]))).toBe(10);
    // [0|5] alone -> sum 5 -> 5
    expect(scoreAfterPlay(playSequence([['0-5', 'left']]))).toBe(5);
    // [0|0] alone -> sum 0 -> 0
    expect(scoreAfterPlay(playSequence([['0-0', 'left']]))).toBe(0);
    // [3|5] -> 3+5=8 -> 0
    expect(scoreAfterPlay(playSequence([['3-5', 'left']]))).toBe(0);
    // Ends 4 and 6 -> 10 -> +10
    expect(scoreAfterPlay(playSequence([['4-6', 'left']]))).toBe(10);
    expect(
      scoreAfterPlay(
        playSequence([
          ['1-4', 'left'],
          ['1-6', 'left'],
        ]),
      ),
    ).toBe(10);
    // Ends 6-6 (double=12) and 3 -> 15 -> +15
    expect(
      scoreAfterPlay(
        playSequence([
          ['6-6', 'left'],
          ['3-6', 'right'],
        ]),
      ),
    ).toBe(15);
    // Ends 5-5 (double=10) and 5-0 (0) -> 10 -> +10
    expect(
      scoreAfterPlay(
        playSequence([
          ['5-5', 'left'],
          ['0-5', 'right'],
        ]),
      ),
    ).toBe(10);
    // Empty board -> 0
    expect(scoreAfterPlay(emptyBoard())).toBe(0);
  });

  it.each([
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 5],
    [4, 5],
    [5, 5],
    [12, 10],
    [13, 15],
    [17, 15],
    [18, 20],
    [22, 20],
    [23, 25],
    [27, 25],
    [28, 30],
    [-3, 0],
  ])('roundToNearest5(%i) === %i', (input, expected) => {
    expect(roundToNearest5(input)).toBe(expected);
    expect(Object.is(roundToNearest5(input), -0)).toBe(false);
  });

  it('handTotal sums both pips of each piece (0-0 = 0, 6-6 = 12)', () => {
    expect(handTotal([])).toBe(0);
    expect(handTotal(['0-0'])).toBe(0);
    expect(handTotal(['6-6'])).toBe(12);
    expect(handTotal(['0-0', '3-5', '6-6'])).toBe(20);
  });

  it('resolveDomino awards rounded opponent pips in individual mode', () => {
    // 3 players: seat 0 emptied hand; seat 1 has 21, seat 2 has 6 -> 27 -> 25
    const result = resolveDomino(
      {
        0: [],
        1: ['6-6', '4-5'], // 12 + 9 = 21
        2: ['3-3'], // 6
        3: [],
      },
      0,
      'individual',
      [0, 1, 2],
    );
    expect(result).toEqual({
      kind: 'domino',
      winnerSeats: [0],
      pointsAwarded: 25,
      handTotals: { 0: 0, 1: 21, 2: 6, 3: 0 },
    });

    // Edge rounding: opponent total 13 -> 15; opponent total 2 -> 0
    const upResult = resolveDomino({ 0: [], 1: ['6-6', '0-1'] }, 0, 'individual');
    expect(upResult.pointsAwarded).toBe(15);

    const zeroResult = resolveDomino({ 0: [], 1: ['0-2'] }, 0, 'individual');
    expect(zeroResult.pointsAwarded).toBe(0);
  });

  it('resolveDomino ignores partner hand and counts only opponents in pairs mode', () => {
    // Seat 2 (team 0&2) wins; partner seat 0 still holds 22 pips (ignored);
    // Opponents seat 1 (6) and seat 3 (7) total 13 -> rounded to 15.
    const result = resolveDomino(
      {
        0: ['6-6', '5-5'], // 22 (partner, ignored)
        1: ['0-6'], // 6 (opponent)
        2: [], // winner
        3: ['2-5'], // 7 (opponent)
      },
      2,
      'pairs',
    );
    expect(result).toEqual({
      kind: 'domino',
      winnerSeats: [0, 2],
      pointsAwarded: 15,
      handTotals: { 0: 22, 1: 6, 2: 0, 3: 7 },
    });

    // Team 1&3 wins when seat 1 empties hand
    const teamBResult = resolveDomino(
      {
        0: ['4-5'], // 9
        1: [], // winner
        2: ['4-5'], // 9 -> opponents = 18 -> 20
        3: ['6-6'], // 12 (partner, ignored)
      },
      1,
      'pairs',
    );
    expect(teamBResult).toEqual({
      kind: 'domino',
      winnerSeats: [1, 3],
      pointsAwarded: 20,
      handTotals: { 0: 9, 1: 0, 2: 9, 3: 12 },
    });
  });

  it('resolveBlocked in individual mode awards lowest-total seat sum of all others rounded to 5', () => {
    // 3 active seats: seat 0 = 5, seat 1 = 12, seat 2 = 11 -> others = 23 -> 25
    // Notice seat 3 is absent and has [] (0), must NOT steal the win when seatsPresent=[0,1,2].
    const result = resolveBlocked(
      {
        0: ['2-3'], // 5
        1: ['6-6'], // 12
        2: ['5-6'], // 11
        3: [],
      },
      'individual',
      [0, 1, 2],
    );
    expect(result).toEqual({
      kind: 'blocked',
      winnerSeats: [0],
      pointsAwarded: 25,
      handTotals: { 0: 5, 1: 12, 2: 11, 3: 0 },
    });

    // Partial hands map without seatsPresent
    const twoPlayers = resolveBlocked(
      {
        0: ['1-1'], // 2
        1: ['6-6', '0-1'], // 13 -> 15
      },
      'individual',
    );
    expect(twoPlayers).toEqual({
      kind: 'blocked',
      winnerSeats: [0],
      pointsAwarded: 15,
      handTotals: { 0: 2, 1: 13, 2: 0, 3: 0 },
    });
  });

  it('resolveBlocked returns blocked-tie with 0 points when lowest totals tie in individual mode', () => {
    const tie = resolveBlocked(
      {
        0: ['2-3'], // 5
        1: ['1-4'], // 5
        2: ['6-6'], // 12
      },
      'individual',
    );
    expect(tie).toEqual({
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals: { 0: 5, 1: 5, 2: 12, 3: 0 },
    });
  });

  it('resolveBlocked in pairs mode compares combined team totals and handles ties', () => {
    // Team A (0&2): 5 + 10 = 15; Team B (1&3): 8 + 10 = 18 -> Team A wins, gets roundToNearest5(18) = 20
    const teamAWins = resolveBlocked(
      {
        0: ['2-3'], // 5
        1: ['4-4'], // 8
        2: ['4-6'], // 10
        3: ['5-5'], // 10
      },
      'pairs',
    );
    expect(teamAWins).toEqual({
      kind: 'blocked',
      winnerSeats: [0, 2],
      pointsAwarded: 20,
      handTotals: { 0: 5, 1: 8, 2: 10, 3: 10 },
    });

    // Team B (1&3) combined lower even though seat 0 individually had the lowest hand (0)
    // Team A (0&2): 0 + 12 = 12; Team B (1&3): 5 + 5 = 10 -> Team B wins, gets roundToNearest5(12) = 10
    const teamBWins = resolveBlocked(
      {
        0: ['0-0'], // 0
        1: ['2-3'], // 5
        2: ['6-6'], // 12
        3: ['1-4'], // 5
      },
      'pairs',
    );
    expect(teamBWins).toEqual({
      kind: 'blocked',
      winnerSeats: [1, 3],
      pointsAwarded: 10,
      handTotals: { 0: 0, 1: 5, 2: 12, 3: 5 },
    });

    // Tie: Team A = 10, Team B = 10
    const pairsTie = resolveBlocked(
      {
        0: ['1-3'], // 4
        1: ['2-3'], // 5
        2: ['2-4'], // 6
        3: ['1-4'], // 5
      },
      'pairs',
    );
    expect(pairsTie).toEqual({
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals: { 0: 4, 1: 5, 2: 6, 3: 5 },
    });
  });
});
