import { describe, expect, it } from 'vitest';
import { emptyBoardV2, placeOnBoardV2, type BoardStateV2 } from './board-v2.js';
import {
  resolveBlockedV2,
  resolveDominoV2,
  roundScore,
  scorePlayV2,
} from './index.js';
import type { Arm, PieceId, RuleSet } from './types.js';

const SPINNER_FAMILY: RuleSet['spinner'] = {
  enabled: true,
  trigger: 'any-opening-double',
  arms: 4,
  sideArmsUnlock: 'after-both-main-arms-played',
  emptySideArmsCount: false,
};

const SPINNER_IMMEDIATE: RuleSet['spinner'] = {
  ...SPINNER_FAMILY,
  sideArmsUnlock: 'immediately',
};

const SPINNER_DISABLED: RuleSet['spinner'] = {
  ...SPINNER_FAMILY,
  enabled: false,
};

const PLAY_SCORING_DEFAULT: RuleSet['playScoring'] = {
  enabled: true,
  sumMultipleOf: 5,
  pointsMode: 'sum',
  doubleTipCountsBoth: true,
};

const MVP_ROUND_END: RuleSet['roundEnd'] = {
  rounding: { mode: 'down', multiple: 5 },
  domino: { gets: 'opponents-hands' },
  blocked: {
    detection: 'first-stuck-player',
    winner: 'lowest-hand-total',
    formula: 'others-minus-own',
    tieNobodyScores: true,
    minPoints: 5,
  },
};

const FAMILY_ROUND_END: RuleSet['roundEnd'] = {
  rounding: { mode: 'down', multiple: 5 },
  domino: { gets: 'opponents-hands' },
  blocked: {
    detection: 'no-player-can-play',
    winner: 'lowest-hand-total',
    formula: 'others-total',
    tieNobodyScores: true,
    minPoints: 0,
  },
};

function buildBoard(
  steps: Array<[PieceId, Arm]>,
  spinnerConfig: RuleSet['spinner'] = SPINNER_FAMILY,
): BoardStateV2 {
  let board = emptyBoardV2();
  for (const [pieceId, arm] of steps) {
    const res = placeOnBoardV2(board, pieceId, arm, spinnerConfig);
    if ('error' in res) {
      throw new Error(`Failed placing ${pieceId} on '${arm}': ${res.error.code}`);
    }
    board = res.board;
  }
  return board;
}

describe('scoring-v2 (GR3)', () => {
  describe('roundScore — contract §4 vectors and edge cases', () => {
    it.each([
      [12, 10],
      [13, 10],
      [17, 15],
      [18, 15],
      [27, 25],
      [4, 0],
    ])('multiple=5 down: %i -> %i', (value, expected) => {
      expect(roundScore(value, { mode: 'down', multiple: 5 })).toBe(expected);
    });

    it.each([
      [12, 10],
      [13, 15],
      [17, 15],
      [18, 20],
      [22, 20],
      [23, 25],
    ])('multiple=5 nearest: %i -> %i', (value, expected) => {
      expect(roundScore(value, { mode: 'nearest', multiple: 5 })).toBe(expected);
    });

    it.each([
      [11, 15],
      [15, 15],
    ])('multiple=5 up: %i -> %i', (value, expected) => {
      expect(roundScore(value, { mode: 'up', multiple: 5 })).toBe(expected);
    });

    it('multiple=5 none: 13 -> 13', () => {
      expect(roundScore(13, { mode: 'none', multiple: 5 })).toBe(13);
    });

    it.each([
      [15, 20],
      [14, 10],
    ])('multiple=10 nearest tie-up: %i -> %i', (value, expected) => {
      expect(roundScore(value, { mode: 'nearest', multiple: 10 })).toBe(expected);
    });

    it('handles <= 0 and multiple <= 1', () => {
      expect(roundScore(0, { mode: 'up', multiple: 5 })).toBe(0);
      expect(roundScore(-7, { mode: 'nearest', multiple: 5 })).toBe(0);
      expect(roundScore(13, { mode: 'down', multiple: 1 })).toBe(13);
      expect(Object.is(roundScore(-5, { mode: 'down', multiple: 5 }), -0)).toBe(false);
    });
  });

  describe('scorePlayV2 — modes, multiples, disabled, and spinner B1–B7', () => {
    it('returns 0 when playScoring.enabled is false or board is empty', () => {
      const b3 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
        ['1-6', 'right'],
      ]);
      expect(
        scorePlayV2(b3, {
          spinner: SPINNER_FAMILY,
          playScoring: { ...PLAY_SCORING_DEFAULT, enabled: false },
        }),
      ).toBe(0);
      expect(
        scorePlayV2(emptyBoardV2(), {
          spinner: SPINNER_FAMILY,
          playScoring: PLAY_SCORING_DEFAULT,
        }),
      ).toBe(0);
    });

    it('supports pointsMode "sum" vs "sum-divided" and sumMultipleOf 1, 5, 10', () => {
      // B4: 6-6, left 4-6, right 1-6, up 5-6 -> open ends sum = 4 + 1 + 5 = 10
      const b4 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
        ['1-6', 'right'],
        ['5-6', 'up'],
      ]);

      expect(
        scorePlayV2(b4, {
          spinner: SPINNER_FAMILY,
          playScoring: { enabled: true, sumMultipleOf: 5, pointsMode: 'sum', doubleTipCountsBoth: true },
        }),
      ).toBe(10);

      expect(
        scorePlayV2(b4, {
          spinner: SPINNER_FAMILY,
          playScoring: {
            enabled: true,
            sumMultipleOf: 5,
            pointsMode: 'sum-divided',
            doubleTipCountsBoth: true,
          },
        }),
      ).toBe(2);

      expect(
        scorePlayV2(b4, {
          spinner: SPINNER_FAMILY,
          playScoring: { enabled: true, sumMultipleOf: 10, pointsMode: 'sum', doubleTipCountsBoth: true },
        }),
      ).toBe(10);

      expect(
        scorePlayV2(b4, {
          spinner: SPINNER_FAMILY,
          playScoring: {
            enabled: true,
            sumMultipleOf: 10,
            pointsMode: 'sum-divided',
            doubleTipCountsBoth: true,
          },
        }),
      ).toBe(1);

      // sumMultipleOf = 10 rejects sum = 5 (B3)
      const b3 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
        ['1-6', 'right'],
      ]);
      expect(
        scorePlayV2(b3, {
          spinner: SPINNER_FAMILY,
          playScoring: { enabled: true, sumMultipleOf: 10, pointsMode: 'sum', doubleTipCountsBoth: true },
        }),
      ).toBe(0);

      // sumMultipleOf = 1 awards exact sum
      expect(
        scorePlayV2(b3, {
          spinner: SPINNER_FAMILY,
          playScoring: { enabled: true, sumMultipleOf: 1, pointsMode: 'sum', doubleTipCountsBoth: true },
        }),
      ).toBe(5);
    });

    it('matches contract §2 spinner vectors B1–B7', () => {
      const b1 = buildBoard([['6-6', 'left']]);
      const b2 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
      ]);
      const b3 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
        ['1-6', 'right'],
      ]);
      const b4 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
        ['1-6', 'right'],
        ['5-6', 'up'],
      ]);
      const b5 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
        ['1-6', 'right'],
        ['5-6', 'up'],
        ['6-6', 'down'],
      ]);
      const b6 = buildBoard([
        ['6-6', 'left'],
        ['4-6', 'left'],
        ['1-6', 'right'],
        ['0-6', 'up'],
      ]);
      const b7 = buildBoard(
        [
          ['6-6', 'left'],
          ['3-6', 'down'],
        ],
        SPINNER_IMMEDIATE,
      );

      const rs5 = { spinner: SPINNER_FAMILY, playScoring: PLAY_SCORING_DEFAULT };
      expect(scorePlayV2(b1, rs5)).toBe(0); // 12
      expect(scorePlayV2(b2, rs5)).toBe(0); // 16
      expect(scorePlayV2(b3, rs5)).toBe(5); // 5
      expect(scorePlayV2(b4, rs5)).toBe(10); // 10
      expect(scorePlayV2(b5, rs5)).toBe(0); // 22
      expect(scorePlayV2(b6, rs5)).toBe(5); // 5
      expect(scorePlayV2(b7, { spinner: SPINNER_IMMEDIATE, playScoring: PLAY_SCORING_DEFAULT })).toBe(0); // 27

      // Verify exact sums when sumMultipleOf=1
      const rs1 = {
        spinner: SPINNER_FAMILY,
        playScoring: { ...PLAY_SCORING_DEFAULT, sumMultipleOf: 1 },
      };
      expect(scorePlayV2(b1, rs1)).toBe(12);
      expect(scorePlayV2(b2, rs1)).toBe(16);
      expect(scorePlayV2(b5, rs1)).toBe(22);
      expect(
        scorePlayV2(b7, {
          spinner: SPINNER_IMMEDIATE,
          playScoring: { ...PLAY_SCORING_DEFAULT, sumMultipleOf: 1 },
        }),
      ).toBe(27);
    });
  });

  describe('resolveDominoV2 — individual (2/3/4) and pairs (2v2)', () => {
    it('individual 2, 3, and 4 players with different rounding modes', () => {
      // 2 players: seat 0 wins, seat 1 has 13
      const p2Down = resolveDominoV2(
        { 0: [], 1: ['6-6', '0-1'], 2: [], 3: [] },
        [0, 1],
        'individual',
        0,
        MVP_ROUND_END,
      );
      expect(p2Down).toEqual({
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 10,
        handTotals: { 0: 0, 1: 13, 2: 0, 3: 0 },
      });

      const p2Nearest = resolveDominoV2(
        { 0: [], 1: ['6-6', '0-1'], 2: [], 3: [] },
        [0, 1],
        'individual',
        0,
        {
          ...MVP_ROUND_END,
          rounding: { mode: 'nearest', multiple: 5 },
        },
      );
      expect(p2Nearest.pointsAwarded).toBe(15);

      // 3 players: seat 1 wins; seat 0 = 9, seat 2 = 4 -> 13 -> none=13, up=15
      // Seat 3 has stray pieces in map but is not in seatsPresent -> ignored and handTotals[3] === 0
      const p3 = resolveDominoV2(
        { 0: ['4-5'], 1: [], 2: ['1-3'], 3: ['6-6'] },
        [0, 1, 2],
        'individual',
        1,
        {
          ...MVP_ROUND_END,
          rounding: { mode: 'up', multiple: 5 },
        },
      );
      expect(p3).toEqual({
        kind: 'domino',
        winnerSeats: [1],
        pointsAwarded: 15,
        handTotals: { 0: 9, 1: 0, 2: 4, 3: 0 },
      });

      // 4 players: seat 3 wins; 0=10, 1=5, 2=12 -> 27 -> down=25
      const p4 = resolveDominoV2(
        { 0: ['5-5'], 1: ['2-3'], 2: ['6-6'], 3: [] },
        [0, 1, 2, 3],
        'individual',
        3,
        MVP_ROUND_END,
      );
      expect(p4).toEqual({
        kind: 'domino',
        winnerSeats: [3],
        pointsAwarded: 25,
        handTotals: { 0: 10, 1: 5, 2: 12, 3: 0 },
      });
    });

    it('pairs 2v2 counts only opposing team hands', () => {
      // Seat 2 (team 0&2) wins; partner seat 0 has 22 (ignored); opponents 1&3 total 13 -> down=10
      const teamA = resolveDominoV2(
        { 0: ['6-6', '5-5'], 1: ['0-6'], 2: [], 3: ['2-5'] },
        [0, 1, 2, 3],
        'pairs',
        2,
        MVP_ROUND_END,
      );
      expect(teamA).toEqual({
        kind: 'domino',
        winnerSeats: [0, 2],
        pointsAwarded: 10,
        handTotals: { 0: 22, 1: 6, 2: 0, 3: 7 },
      });

      // Seat 1 (team 1&3) wins; opponents 0&2 total 18 -> nearest=20
      const teamB = resolveDominoV2(
        { 0: ['4-5'], 1: [], 2: ['4-5'], 3: ['6-6'] },
        [0, 1, 2, 3],
        'pairs',
        1,
        {
          ...MVP_ROUND_END,
          rounding: { mode: 'nearest', multiple: 5 },
        },
      );
      expect(teamB).toEqual({
        kind: 'domino',
        winnerSeats: [1, 3],
        pointsAwarded: 20,
        handTotals: { 0: 9, 1: 0, 2: 9, 3: 12 },
      });
    });
  });

  describe('resolveBlockedV2 — formulas, minPoints, ties, winner=none', () => {
    it('supports others-total vs others-minus-own', () => {
      const hands: Record<0 | 1 | 2 | 3, PieceId[]> = {
        0: ['2-3'], // 5
        1: ['6-6'], // 12
        2: ['5-6'], // 11
        3: [],
      };

      // others-total: 12 + 11 = 23 -> down x5 = 20
      const othersTotal = resolveBlockedV2(hands, [0, 1, 2], 'individual', FAMILY_ROUND_END);
      expect(othersTotal).toEqual({
        kind: 'blocked',
        winnerSeats: [0],
        pointsAwarded: 20,
        handTotals: { 0: 5, 1: 12, 2: 11, 3: 0 },
      });

      // others-minus-own: (12 + 11) - 5 = 18 -> down x5 = 15
      const othersMinusOwn = resolveBlockedV2(hands, [0, 1, 2], 'individual', MVP_ROUND_END);
      expect(othersMinusOwn).toEqual({
        kind: 'blocked',
        winnerSeats: [0],
        pointsAwarded: 15,
        handTotals: { 0: 5, 1: 12, 2: 11, 3: 0 },
      });
    });

    it('enforces minPoints threshold even with rounding mode none', () => {
      // Diff = 3 < minPoints 5 -> winner still recorded, pointsAwarded = 0
      const res = resolveBlockedV2(
        { 0: ['2-3'], 1: ['3-5'], 2: [], 3: [] },
        [0, 1],
        'individual',
        {
          ...MVP_ROUND_END,
          rounding: { mode: 'none', multiple: 1 },
          blocked: { ...MVP_ROUND_END.blocked, minPoints: 5 },
        },
      );
      expect(res).toEqual({
        kind: 'blocked',
        winnerSeats: [0],
        pointsAwarded: 0,
        handTotals: { 0: 5, 1: 8, 2: 0, 3: 0 },
      });
    });

    it('returns blocked-tie when winner="none" or sides tie on lowest total', () => {
      const winnerNone = resolveBlockedV2(
        { 0: ['0-1'], 1: ['6-6'], 2: [], 3: [] },
        [0, 1],
        'individual',
        {
          ...FAMILY_ROUND_END,
          blocked: { ...FAMILY_ROUND_END.blocked, winner: 'none' },
        },
      );
      expect(winnerNone).toEqual({
        kind: 'blocked-tie',
        winnerSeats: [],
        pointsAwarded: 0,
        handTotals: { 0: 1, 1: 12, 2: 0, 3: 0 },
      });

      const indTie = resolveBlockedV2(
        { 0: ['2-3'], 1: ['1-4'], 2: ['6-6'], 3: [] },
        [0, 1, 2],
        'individual',
        FAMILY_ROUND_END,
      );
      expect(indTie).toEqual({
        kind: 'blocked-tie',
        winnerSeats: [],
        pointsAwarded: 0,
        handTotals: { 0: 5, 1: 5, 2: 12, 3: 0 },
      });

      const pairsTie = resolveBlockedV2(
        { 0: ['1-3'], 1: ['2-3'], 2: ['2-4'], 3: ['1-4'] },
        [0, 1, 2, 3],
        'pairs',
        FAMILY_ROUND_END,
      );
      expect(pairsTie).toEqual({
        kind: 'blocked-tie',
        winnerSeats: [],
        pointsAwarded: 0,
        handTotals: { 0: 4, 1: 5, 2: 6, 3: 5 },
      });
    });

    it('pairs blocked with others-total awards full opponent total', () => {
      const res = resolveBlockedV2(
        { 0: ['2-3'], 1: ['4-4'], 2: ['4-6'], 3: ['5-5'] },
        [0, 1, 2, 3],
        'pairs',
        FAMILY_ROUND_END,
      );
      // Team A = 15, Team B = 18 -> Team A wins, others-total = 18 -> down x5 = 15
      expect(res).toEqual({
        kind: 'blocked',
        winnerSeats: [0, 2],
        pointsAwarded: 15,
        handTotals: { 0: 5, 1: 8, 2: 10, 3: 10 },
      });
    });
  });

  describe('PO spec (docs/specs/regras-cinco-pontos.md §12) — mvp config', () => {
    const mvpPlayRuleSet = {
      spinner: SPINNER_DISABLED,
      playScoring: PLAY_SCORING_DEFAULT,
    };

    it('§12.1 J1–J15 play scoring vectors', () => {
      // J1: 6-6 opening -> 12 -> 0
      expect(scorePlayV2(buildBoard([['6-6', 'left']], SPINNER_DISABLED), mvpPlayRuleSet)).toBe(0);
      // J2: 5-5 opening -> 10 -> 10
      expect(scorePlayV2(buildBoard([['5-5', 'left']], SPINNER_DISABLED), mvpPlayRuleSet)).toBe(10);
      // J3: 0-5 opening -> 5 -> 5
      expect(scorePlayV2(buildBoard([['0-5', 'left']], SPINNER_DISABLED), mvpPlayRuleSet)).toBe(5);
      // J4: 0-0 opening -> 0 -> 0
      expect(scorePlayV2(buildBoard([['0-0', 'left']], SPINNER_DISABLED), mvpPlayRuleSet)).toBe(0);
      // J5: 4-6 opening -> 10 -> 10
      expect(scorePlayV2(buildBoard([['4-6', 'left']], SPINNER_DISABLED), mvpPlayRuleSet)).toBe(10);
      // J6: ends 5 and 2, play 5-6 on 5 -> ends 6 and 2 -> 8 -> 0
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['2-5', 'left'],
              ['5-6', 'right'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(0);
      // J7: ends 5 and 2, play 2-5 on 5 -> ends 2 and 2 -> 4 -> 0
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['2-5', 'left'],
              ['2-5', 'right'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(0);
      // J8: ends 5 and 2, play 2-5 on 2 -> ends 5 and 5 -> 10 -> 10
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['2-5', 'left'],
              ['2-5', 'left'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(10);
      // J9: ends 3 and 5, play 5-5 on 5 -> ends 3 and 5 -> 8 -> 0
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['3-5', 'left'],
              ['5-5', 'right'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(0);
      // J10: ends 5 and 5 (non-doubles, e.g. 2-5 + 2-5), play 0-5 on either end -> ends 0 and 5 -> 5 -> 5
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['2-5', 'left'],
              ['2-5', 'left'],
              ['0-5', 'left'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(5);
      // J11: ends 4 and 6, play 4-6 on 6 -> ends 4 and 4 -> 8 -> 0
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['4-6', 'left'],
              ['4-6', 'right'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(0);
      // J12: ends 4 and 6, play 4-6 on 4 -> ends 6 and 6 -> 12 -> 0
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['4-6', 'left'],
              ['4-6', 'left'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(0);
      // J13: ends 2 and 3, play 2-3 on 3 -> ends 2 and 2 -> 4 -> 0
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['2-3', 'left'],
              ['2-3', 'right'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(0);
      // J14: ends 0 and 5, play 5-5 on 5 -> ends 0 and 5 (double tip counts both per v2 §1) -> 0 + 10 = 10 -> 10
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['0-5', 'left'],
              ['5-5', 'right'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(10);
      // J15: ends 1 and 4, play 0-4 on 4 -> ends 1 and 0 -> 1 -> 0
      expect(
        scorePlayV2(
          buildBoard(
            [
              ['1-4', 'left'],
              ['0-4', 'right'],
            ],
            SPINNER_DISABLED,
          ),
          mvpPlayRuleSet,
        ),
      ).toBe(0);
    });

    it('§12.2 B1–B4 domino round-end vectors (down x5)', () => {
      // B1: Individual 3 players; A wins; B has 6-6 (12) + 4-5 (9) = 21; C has 3-3 (6) -> 27 -> 25
      expect(
        resolveDominoV2(
          { 0: [], 1: ['6-6', '4-5'], 2: ['3-3'], 3: [] },
          [0, 1, 2],
          'individual',
          0,
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 25,
        handTotals: { 0: 0, 1: 21, 2: 6, 3: 0 },
      });

      // B2: Pairs; A (seat 0, team 0&2) wins; partner C has 22 (ignored); B=6, D=9 -> 15 -> 15
      expect(
        resolveDominoV2(
          { 0: [], 1: ['0-6'], 2: ['6-6', '5-5'], 3: ['4-5'] },
          [0, 1, 2, 3],
          'pairs',
          0,
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'domino',
        winnerSeats: [0, 2],
        pointsAwarded: 15,
        handTotals: { 0: 0, 1: 6, 2: 22, 3: 9 },
      });

      // B3: Individual 2 players; A wins; B has 4-4 (8) + 0-2 (2) = 10 -> 10
      expect(
        resolveDominoV2(
          { 0: [], 1: ['4-4', '0-2'], 2: [], 3: [] },
          [0, 1],
          'individual',
          0,
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 10,
        handTotals: { 0: 0, 1: 10, 2: 0, 3: 0 },
      });

      // B4: Individual; opponents sum 4 -> 0
      expect(
        resolveDominoV2(
          { 0: [], 1: ['0-4'], 2: [], 3: [] },
          [0, 1],
          'individual',
          0,
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 0,
        handTotals: { 0: 0, 1: 4, 2: 0, 3: 0 },
      });
    });

    it('§12.3 T1–T7 blocked round vectors (down x5, others-minus-own, minPoints=5)', () => {
      // T1: Individual 3 players; A=5, B=12, C=9 -> 21 - 5 = 16 -> 15
      expect(
        resolveBlockedV2(
          { 0: ['2-3'], 1: ['6-6'], 2: ['4-5'], 3: [] },
          [0, 1, 2],
          'individual',
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'blocked',
        winnerSeats: [0],
        pointsAwarded: 15,
        handTotals: { 0: 5, 1: 12, 2: 9, 3: 0 },
      });

      // T2: Individual 3 players; A=5, B=5, C=9 -> tie
      expect(
        resolveBlockedV2(
          { 0: ['2-3'], 1: ['1-4'], 2: ['4-5'], 3: [] },
          [0, 1, 2],
          'individual',
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'blocked-tie',
        winnerSeats: [],
        pointsAwarded: 0,
        handTotals: { 0: 5, 1: 5, 2: 9, 3: 0 },
      });

      // T3: Pairs; Team 1 (0&2) = 5+10=15; Team 2 (1&3) = 8+9=17 -> diff 2 -> 0 (Team 1 wins)
      expect(
        resolveBlockedV2(
          { 0: ['2-3'], 1: ['4-4'], 2: ['4-6'], 3: ['4-5'] },
          [0, 1, 2, 3],
          'pairs',
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'blocked',
        winnerSeats: [0, 2],
        pointsAwarded: 0,
        handTotals: { 0: 5, 1: 8, 2: 10, 3: 9 },
      });

      // T4: Pairs; Team 1 (0&2) = 0+4=4; Team 2 (1&3) = 6+0=6 -> diff 2 -> 0 (Team 1 wins)
      expect(
        resolveBlockedV2(
          { 0: ['0-0'], 1: ['0-6'], 2: ['1-3'], 3: ['0-0'] },
          [0, 1, 2, 3],
          'pairs',
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'blocked',
        winnerSeats: [0, 2],
        pointsAwarded: 0,
        handTotals: { 0: 0, 1: 6, 2: 4, 3: 0 },
      });

      // T5: Individual 2 players; A=6, B=14 -> 14 - 6 = 8 -> 5
      expect(
        resolveBlockedV2(
          { 0: ['1-5'], 1: ['5-5', '0-4'], 2: [], 3: [] },
          [0, 1],
          'individual',
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'blocked',
        winnerSeats: [0],
        pointsAwarded: 5,
        handTotals: { 0: 6, 1: 14, 2: 0, 3: 0 },
      });

      // T6: Pairs; Team 1 total 10, Team 2 total 10 -> tie
      expect(
        resolveBlockedV2(
          { 0: ['1-3'], 1: ['2-3'], 2: ['2-4'], 3: ['1-4'] },
          [0, 1, 2, 3],
          'pairs',
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'blocked-tie',
        winnerSeats: [],
        pointsAwarded: 0,
        handTotals: { 0: 4, 1: 5, 2: 6, 3: 5 },
      });

      // T7: Individual 4 players; A=3, B=7, C=8, D=12 -> 27 - 3 = 24 -> 20
      expect(
        resolveBlockedV2(
          { 0: ['1-2'], 1: ['3-4'], 2: ['3-5'], 3: ['6-6'] },
          [0, 1, 2, 3],
          'individual',
          MVP_ROUND_END,
        ),
      ).toEqual({
        kind: 'blocked',
        winnerSeats: [0],
        pointsAwarded: 20,
        handTotals: { 0: 3, 1: 7, 2: 8, 3: 12 },
      });
    });
  });
});
