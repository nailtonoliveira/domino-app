import { describe, expect, it } from 'vitest';
import { emptyBoard, endValue, placePiece } from './board.js';
import {
  emptyBoardV2,
  getArmExposedPip,
  getEndsSum,
  getLockedArms,
  getOpenEnds,
  legalPlaysV2,
  placeOnBoardV2,
  toBoardView,
  type BoardStateV2,
} from './board-v2.js';
import type { Arm, PieceId, RuleSet } from './types.js';

const DEFAULT_SPINNER: RuleSet['spinner'] = {
  enabled: true,
  trigger: 'any-opening-double',
  arms: 4,
  sideArmsUnlock: 'after-both-main-arms-played',
  emptySideArmsCount: false,
};

const IMMEDIATE_SPINNER: RuleSet['spinner'] = {
  ...DEFAULT_SPINNER,
  sideArmsUnlock: 'immediately',
};

const DISABLED_SPINNER: RuleSet['spinner'] = {
  ...DEFAULT_SPINNER,
  enabled: false,
};

function mustPlaceV2(
  board: BoardStateV2,
  pieceId: PieceId,
  arm: Arm,
  spinnerConfig: RuleSet['spinner'] = DEFAULT_SPINNER,
  context?: { isFirstRound?: boolean },
): BoardStateV2 {
  const result = placeOnBoardV2(board, pieceId, arm, spinnerConfig, context);
  if ('error' in result) {
    throw new Error(
      `Expected placement of ${pieceId} on '${arm}' to succeed, got ${result.error.code}: ${result.error.message}`,
    );
  }
  return result.board;
}

describe('board-v2 (GR2 multi-arm spinner board)', () => {
  it('emptyBoardV2 returns empty center, spinner false, 4 empty arms, and null sum', () => {
    const board = emptyBoardV2();
    expect(board).toEqual({
      center: null,
      spinner: false,
      arms: { left: [], right: [], up: [], down: [] },
    });
    expect(getArmExposedPip(board, 'left')).toBeNull();
    expect(getArmExposedPip(board, 'up')).toBeNull();
    expect(getLockedArms(board, DEFAULT_SPINNER)).toEqual([]);
    const openEnds = getOpenEnds(board, DEFAULT_SPINNER);
    expect(openEnds).toEqual([]);
    expect(getEndsSum(openEnds)).toBeNull();
    expect(toBoardView(board, DEFAULT_SPINNER)).toEqual({
      center: null,
      spinner: false,
      arms: { left: [], right: [], up: [], down: [] },
      openEnds: [],
      endsSum: null,
      lockedArms: [],
    });
  });

  describe('contract §2 test vectors B1–B9', () => {
    it('B1: only 6-6 -> openEnds 6 (double), endsSum = 12', () => {
      const b1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left');
      expect(b1.spinner).toBe(true);
      const openEnds = getOpenEnds(b1, DEFAULT_SPINNER);
      expect(openEnds).toEqual([{ arm: 'left', value: 6, double: true }]);
      expect(getEndsSum(openEnds)).toBe(12);
      expect(getLockedArms(b1, DEFAULT_SPINNER)).toEqual(['up', 'down']);
    });

    it('B2: 6-6 + left 4-6 -> 4 + 12 (right empty = spinner) = 16', () => {
      const b1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left');
      const b2 = mustPlaceV2(b1, '4-6', 'left');
      expect(b2.arms.left).toEqual([{ pieceId: '4-6', flipped: true }]);
      const openEnds = getOpenEnds(b2, DEFAULT_SPINNER);
      expect(openEnds).toEqual([
        { arm: 'left', value: 4, double: false },
        { arm: 'right', value: 6, double: true },
      ]);
      expect(getEndsSum(openEnds)).toBe(16);
      expect(getLockedArms(b2, DEFAULT_SPINNER)).toEqual(['up', 'down']);
    });

    it('B3: 6-6 + left 4-6 + right 1-6 -> 4 + 1 = 5 (unlocks side arms)', () => {
      const b1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left');
      const b2 = mustPlaceV2(b1, '4-6', 'left');
      const b3 = mustPlaceV2(b2, '1-6', 'right');
      expect(b3.arms.right).toEqual([{ pieceId: '1-6', flipped: true }]);
      const openEnds = getOpenEnds(b3, DEFAULT_SPINNER);
      expect(openEnds).toEqual([
        { arm: 'left', value: 4, double: false },
        { arm: 'right', value: 1, double: false },
      ]);
      expect(getEndsSum(openEnds)).toBe(5);
      expect(getLockedArms(b3, DEFAULT_SPINNER)).toEqual([]);
    });

    it('B4: B3 + up 5-6 -> 4 + 1 + 5 = 10', () => {
      let board = mustPlaceV2(emptyBoardV2(), '6-6', 'left');
      board = mustPlaceV2(board, '4-6', 'left');
      board = mustPlaceV2(board, '1-6', 'right');
      const b4 = mustPlaceV2(board, '5-6', 'up');
      const openEnds = getOpenEnds(b4, DEFAULT_SPINNER);
      expect(openEnds).toEqual([
        { arm: 'left', value: 4, double: false },
        { arm: 'right', value: 1, double: false },
        { arm: 'up', value: 5, double: false },
      ]);
      expect(getEndsSum(openEnds)).toBe(10);
    });

    it('B5: B4 + down 6-6 -> 4 + 1 + 5 + 12 = 22', () => {
      let board = mustPlaceV2(emptyBoardV2(), '6-6', 'left');
      board = mustPlaceV2(board, '4-6', 'left');
      board = mustPlaceV2(board, '1-6', 'right');
      board = mustPlaceV2(board, '5-6', 'up');
      const b5 = mustPlaceV2(board, '6-6', 'down');
      const openEnds = getOpenEnds(b5, DEFAULT_SPINNER);
      expect(openEnds).toEqual([
        { arm: 'left', value: 4, double: false },
        { arm: 'right', value: 1, double: false },
        { arm: 'up', value: 5, double: false },
        { arm: 'down', value: 6, double: true },
      ]);
      expect(getEndsSum(openEnds)).toBe(22);
    });

    it('B6: B3 + up 0-6 -> 4 + 1 + 0 = 5', () => {
      let board = mustPlaceV2(emptyBoardV2(), '6-6', 'left');
      board = mustPlaceV2(board, '4-6', 'left');
      board = mustPlaceV2(board, '1-6', 'right');
      const b6 = mustPlaceV2(board, '0-6', 'up');
      const openEnds = getOpenEnds(b6, DEFAULT_SPINNER);
      expect(openEnds).toEqual([
        { arm: 'left', value: 4, double: false },
        { arm: 'right', value: 1, double: false },
        { arm: 'up', value: 0, double: false },
      ]);
      expect(getEndsSum(openEnds)).toBe(5);
    });

    it('B7: 6-6 + down 3-6 with sideArmsUnlock=immediately -> 12 + 12 + 3 = 27', () => {
      const b1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left', IMMEDIATE_SPINNER);
      expect(getLockedArms(b1, IMMEDIATE_SPINNER)).toEqual([]);
      const b7 = mustPlaceV2(b1, '3-6', 'down', IMMEDIATE_SPINNER);
      const openEnds = getOpenEnds(b7, IMMEDIATE_SPINNER);
      expect(openEnds).toEqual([
        { arm: 'left', value: 6, double: true },
        { arm: 'right', value: 6, double: true },
        { arm: 'down', value: 3, double: false },
      ]);
      expect(getEndsSum(openEnds)).toBe(27);
    });

    it('B8: B7 with sideArmsUnlock=after-both-main-arms-played rejects down with ARM_LOCKED until left & right played', () => {
      const b1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left', DEFAULT_SPINNER);
      expect(getLockedArms(b1, DEFAULT_SPINNER)).toEqual(['up', 'down']);

      const lockedOnOpen = placeOnBoardV2(b1, '3-6', 'down', DEFAULT_SPINNER);
      expect(lockedOnOpen).toEqual({
        error: expect.objectContaining({ code: 'ARM_LOCKED' }),
      });

      const afterLeft = mustPlaceV2(b1, '4-6', 'left', DEFAULT_SPINNER);
      expect(getLockedArms(afterLeft, DEFAULT_SPINNER)).toEqual(['up', 'down']);
      const lockedWithOnlyLeft = placeOnBoardV2(afterLeft, '3-6', 'up', DEFAULT_SPINNER);
      expect(lockedWithOnlyLeft).toEqual({
        error: expect.objectContaining({ code: 'ARM_LOCKED' }),
      });

      const afterBoth = mustPlaceV2(afterLeft, '1-6', 'right', DEFAULT_SPINNER);
      expect(getLockedArms(afterBoth, DEFAULT_SPINNER)).toEqual([]);
      const unlockedDown = mustPlaceV2(afterBoth, '3-6', 'down', DEFAULT_SPINNER);
      expect(getEndsSum(getOpenEnds(unlockedDown, DEFAULT_SPINNER))).toBe(4 + 1 + 3);
    });

    it('B9: round 2 post-domino opens with 3-3 (any-opening-double), left 2-3, right 3-5, up 0-3 -> 7', () => {
      let board = mustPlaceV2(emptyBoardV2(), '3-3', 'left', DEFAULT_SPINNER, {
        isFirstRound: false,
      });
      expect(board.spinner).toBe(true);
      expect(getLockedArms(board, DEFAULT_SPINNER)).toEqual(['up', 'down']);

      const blockedUp = placeOnBoardV2(board, '0-3', 'up', DEFAULT_SPINNER);
      expect(blockedUp).toEqual({
        error: expect.objectContaining({ code: 'ARM_LOCKED' }),
      });

      board = mustPlaceV2(board, '2-3', 'left', DEFAULT_SPINNER);
      board = mustPlaceV2(board, '3-5', 'right', DEFAULT_SPINNER);
      expect(getLockedArms(board, DEFAULT_SPINNER)).toEqual([]);

      board = mustPlaceV2(board, '0-3', 'up', DEFAULT_SPINNER);
      const openEnds = getOpenEnds(board, DEFAULT_SPINNER);
      expect(openEnds).toEqual([
        { arm: 'left', value: 2, double: false },
        { arm: 'right', value: 5, double: false },
        { arm: 'up', value: 0, double: false },
      ]);
      expect(getEndsSum(openEnds)).toBe(7);
    });
  });

  describe('non-spinner linear parity with v1', () => {
    it('allows left/right opening and rejects up/down with ILLEGAL_ARM', () => {
      const empty = emptyBoardV2();
      expect(placeOnBoardV2(empty, '6-6', 'up', DISABLED_SPINNER)).toEqual({
        error: expect.objectContaining({ code: 'ILLEGAL_ARM' }),
      });
      expect(placeOnBoardV2(empty, '6-6', 'down', DISABLED_SPINNER)).toEqual({
        error: expect.objectContaining({ code: 'ILLEGAL_ARM' }),
      });

      const rightOpen = mustPlaceV2(empty, '2-5', 'right', DISABLED_SPINNER);
      expect(rightOpen.spinner).toBe(false);
      expect(getOpenEnds(rightOpen, DISABLED_SPINNER)).toEqual([
        { arm: 'left', value: 2, double: false },
        { arm: 'right', value: 5, double: false },
      ]);
      expect(getEndsSum(getOpenEnds(rightOpen, DISABLED_SPINNER))).toBe(7);

      const doubleOpen = mustPlaceV2(empty, '6-6', 'left', DISABLED_SPINNER);
      expect(doubleOpen.spinner).toBe(false);
      expect(placeOnBoardV2(doubleOpen, '4-6', 'up', DISABLED_SPINNER)).toEqual({
        error: expect.objectContaining({ code: 'ILLEGAL_ARM' }),
      });
      expect(placeOnBoardV2(doubleOpen, '4-6', 'down', DISABLED_SPINNER)).toEqual({
        error: expect.objectContaining({ code: 'ILLEGAL_ARM' }),
      });
    });

    it('matches v1 endValue for single pieces, doubles on tips, and covered doubles', () => {
      // Single non-double [2-3] -> 5
      const v2Single = mustPlaceV2(emptyBoardV2(), '2-3', 'left', DISABLED_SPINNER);
      const v1Single = placePiece(emptyBoard(), '2-3', 'left');
      expect(v1Single.ok).toBe(true);
      if (v1Single.ok) {
        expect(getEndsSum(getOpenEnds(v2Single, DISABLED_SPINNER))).toBe(endValue(v1Single.board));
      }

      // Single 0-0 -> 0 (not null)
      const v2Zero = mustPlaceV2(emptyBoardV2(), '0-0', 'left', DISABLED_SPINNER);
      expect(getEndsSum(getOpenEnds(v2Zero, DISABLED_SPINNER))).toBe(0);

      // [6-6] + [3-6 on right] -> 12 + 3 = 15, then + [3-3 on right] -> 12 + 6 = 18, then + [1-6 on left] -> 1 + 6 = 7
      let v2 = mustPlaceV2(emptyBoardV2(), '6-6', 'left', DISABLED_SPINNER);
      let v1 = emptyBoard();
      const r0 = placePiece(v1, '6-6', 'left');
      if (!r0.ok) throw new Error('v1 fail');
      v1 = r0.board;
      expect(getEndsSum(getOpenEnds(v2, DISABLED_SPINNER))).toBe(endValue(v1));

      const steps: Array<[PieceId, 'left' | 'right']> = [
        ['3-6', 'right'],
        ['3-3', 'right'],
        ['1-6', 'left'],
        ['1-4', 'left'],
      ];
      for (const [piece, side] of steps) {
        v2 = mustPlaceV2(v2, piece, side, DISABLED_SPINNER);
        const r = placePiece(v1, piece, side);
        if (!r.ok) throw new Error('v1 fail');
        v1 = r.board;
        expect(getEndsSum(getOpenEnds(v2, DISABLED_SPINNER))).toBe(endValue(v1));
      }
    });

    it('rejects non-matching pieces with ILLEGAL_MOVE', () => {
      const board = mustPlaceV2(emptyBoardV2(), '4-6', 'left', DISABLED_SPINNER);
      expect(placeOnBoardV2(board, '1-2', 'left', DISABLED_SPINNER)).toEqual({
        error: expect.objectContaining({ code: 'ILLEGAL_MOVE' }),
      });
      expect(placeOnBoardV2(board, '1-4', 'right', DISABLED_SPINNER)).toEqual({
        error: expect.objectContaining({ code: 'ILLEGAL_MOVE' }),
      });
    });

    it('respects doubleTipCountsBoth = false in getEndsSum and toBoardView', () => {
      const board = mustPlaceV2(emptyBoardV2(), '6-6', 'left', DISABLED_SPINNER);
      const openEnds = getOpenEnds(board, DISABLED_SPINNER);
      expect(getEndsSum(openEnds, true)).toBe(12);
      expect(getEndsSum(openEnds, false)).toBe(6);
      expect(toBoardView(board, DISABLED_SPINNER, false).endsSum).toBe(6);
    });
  });

  describe('spinner triggers and arm count constraints', () => {
    it('first-round-opening triggers spinner only when isFirstRound is true (or omitted)', () => {
      const cfg: RuleSet['spinner'] = { ...DEFAULT_SPINNER, trigger: 'first-round-opening' };
      const r1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left', cfg, { isFirstRound: true });
      expect(r1.spinner).toBe(true);

      const r1Default = mustPlaceV2(emptyBoardV2(), '6-6', 'left', cfg);
      expect(r1Default.spinner).toBe(true);

      const r2 = mustPlaceV2(emptyBoardV2(), '6-6', 'left', cfg, { isFirstRound: false });
      expect(r2.spinner).toBe(false);
    });

    it('first-double-played triggers spinner only on opening double, never on mid-arm double', () => {
      const cfg: RuleSet['spinner'] = { ...DEFAULT_SPINNER, trigger: 'first-double-played' };
      const openDouble = mustPlaceV2(emptyBoardV2(), '5-5', 'left', cfg);
      expect(openDouble.spinner).toBe(true);

      let nonDoubleStart = mustPlaceV2(emptyBoardV2(), '2-5', 'left', cfg);
      expect(nonDoubleStart.spinner).toBe(false);
      nonDoubleStart = mustPlaceV2(nonDoubleStart, '5-5', 'right', cfg);
      expect(nonDoubleStart.spinner).toBe(false);
    });

    it('rejects lateral arms with ILLEGAL_ARM when spinnerConfig.arms < 4', () => {
      const twoArmCfg: RuleSet['spinner'] = { ...DEFAULT_SPINNER, arms: 2 };
      const board = mustPlaceV2(emptyBoardV2(), '6-6', 'left', twoArmCfg);
      expect(getLockedArms(board, twoArmCfg)).toEqual([]);
      expect(placeOnBoardV2(board, '1-6', 'up', twoArmCfg)).toEqual({
        error: expect.objectContaining({ code: 'ILLEGAL_ARM' }),
      });
    });

    it('tracks outward orientation across multi-piece arms', () => {
      let board = mustPlaceV2(emptyBoardV2(), '6-6', 'left');
      board = mustPlaceV2(board, '2-6', 'left'); // a=2,b=6 -> flipped: true -> outer=2
      expect(getArmExposedPip(board, 'left')).toBe(2);
      board = mustPlaceV2(board, '2-5', 'left'); // a=2,b=5 -> flipped: false -> outer=5
      expect(getArmExposedPip(board, 'left')).toBe(5);
      expect(board.arms.left).toEqual([
        { pieceId: '2-6', flipped: true },
        { pieceId: '2-5', flipped: false },
      ]);
    });
  });

  describe('legalPlaysV2', () => {
    it('lists left for every piece on empty board', () => {
      const hand: PieceId[] = ['0-1', '3-5', '6-6'];
      expect(legalPlaysV2(emptyBoardV2(), hand, DEFAULT_SPINNER)).toEqual([
        { pieceId: '0-1', arms: ['left'] },
        { pieceId: '3-5', arms: ['left'] },
        { pieceId: '6-6', arms: ['left'] },
      ]);
      expect(legalPlaysV2(emptyBoardV2(), [], DEFAULT_SPINNER)).toEqual([]);
    });

    it('respects locked side arms vs unlocked side arms vs non-spinner board', () => {
      const hand: PieceId[] = ['4-6', '1-4', '0-6', '2-3'];

      // Locked side arms: only left/right exposed (both 6 on 6-6)
      const b1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left', DEFAULT_SPINNER);
      expect(legalPlaysV2(b1, hand, DEFAULT_SPINNER)).toEqual([
        { pieceId: '4-6', arms: ['left', 'right'] },
        { pieceId: '0-6', arms: ['left', 'right'] },
      ]);

      // Unlocked side arms (B3: left=4, right=1, up=6, down=6)
      const b2 = mustPlaceV2(b1, '4-6', 'left', DEFAULT_SPINNER);
      const b3 = mustPlaceV2(b2, '1-6', 'right', DEFAULT_SPINNER);
      expect(legalPlaysV2(b3, hand, DEFAULT_SPINNER)).toEqual([
        { pieceId: '4-6', arms: ['left', 'up', 'down'] },
        { pieceId: '1-4', arms: ['left', 'right'] },
        { pieceId: '0-6', arms: ['up', 'down'] },
      ]);

      // Non-spinner board: 6-6 with left=4-6, right=1-6 -> no up/down
      const nonSpinnerB1 = mustPlaceV2(emptyBoardV2(), '6-6', 'left', DISABLED_SPINNER);
      const nonSpinnerB2 = mustPlaceV2(nonSpinnerB1, '4-6', 'left', DISABLED_SPINNER);
      const nonSpinnerB3 = mustPlaceV2(nonSpinnerB2, '1-6', 'right', DISABLED_SPINNER);
      expect(legalPlaysV2(nonSpinnerB3, hand, DISABLED_SPINNER)).toEqual([
        { pieceId: '4-6', arms: ['left'] },
        { pieceId: '1-4', arms: ['left', 'right'] },
      ]);
    });
  });

  describe('toBoardView & immutability', () => {
    it('returns full BoardView projection and never mutates input BoardStateV2', () => {
      const initial = emptyBoardV2();
      const b1 = mustPlaceV2(initial, '6-6', 'left', DEFAULT_SPINNER);
      const b2 = mustPlaceV2(b1, '4-6', 'left', DEFAULT_SPINNER);
      const b3 = mustPlaceV2(b2, '1-6', 'right', DEFAULT_SPINNER);

      // Initial and intermediate states remain untouched
      expect(initial).toEqual({
        center: null,
        spinner: false,
        arms: { left: [], right: [], up: [], down: [] },
      });
      expect(b1.arms.left).toEqual([]);
      expect(b2.arms.right).toEqual([]);

      const view = toBoardView(b3, DEFAULT_SPINNER);
      expect(view).toEqual({
        center: { pieceId: '6-6', flipped: false },
        spinner: true,
        arms: {
          left: [{ pieceId: '4-6', flipped: true }],
          right: [{ pieceId: '1-6', flipped: true }],
          up: [],
          down: [],
        },
        openEnds: [
          { arm: 'left', value: 4, double: false },
          { arm: 'right', value: 1, double: false },
        ],
        endsSum: 5,
        lockedArms: [],
      });

      // Mutating view arrays does not mutate b3
      view.arms.left.push({ pieceId: '0-4', flipped: true });
      expect(b3.arms.left).toHaveLength(1);
    });
  });
});
