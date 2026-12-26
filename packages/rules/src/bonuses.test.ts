import { describe, expect, it } from 'vitest';
import {
  accumulateBonusTotals,
  getSideIndex,
  getTeamIndex,
  initialPassChainState,
  resolveBonusesOnPlay,
  resolvePassChainOnBlock,
  resolvePassChainOnPass,
  type BonusAward,
  type PassChainState,
} from './index.js';
import type { PieceId, RuleSet, Seat, TeamMode } from './types.js';

const BONUSES_FAMILIA: RuleSet['bonuses'] = {
  winWithDouble: { enabled: true, points: 20 },
  passChain: { enabled: true, points: 20, cancelOnBlock: true },
  allOthersPass: {
    enabled: true,
    points: 50,
    stacking: 'replace-pass-bonus',
    cancelOnBlock: true,
  },
};

const BONUSES_ADD: RuleSet['bonuses'] = {
  ...BONUSES_FAMILIA,
  allOthersPass: {
    ...BONUSES_FAMILIA.allOthersPass,
    stacking: 'add',
  },
};

const BONUSES_IMMEDIATE: RuleSet['bonuses'] = {
  winWithDouble: { enabled: true, points: 20 },
  passChain: { enabled: true, points: 20, cancelOnBlock: false },
  allOthersPass: {
    enabled: true,
    points: 50,
    stacking: 'replace-pass-bonus',
    cancelOnBlock: false,
  },
};

type Step =
  | { kind: 'play'; seat: Seat; pieceId?: PieceId; isDominoWin?: boolean }
  | { kind: 'pass' };

function runSequence(
  steps: Step[],
  opts: {
    playerCount?: number;
    teamMode?: TeamMode;
    bonuses?: RuleSet['bonuses'];
    blockedDetection?: RuleSet['roundEnd']['blocked']['detection'];
  } = {},
): {
  chain: PassChainState;
  stepAwards: BonusAward[][];
  allAwards: BonusAward[];
  totals: Record<number, number>;
} {
  const playerCount = opts.playerCount ?? 4;
  const teamMode = opts.teamMode ?? 'individual';
  const bonuses = opts.bonuses ?? BONUSES_FAMILIA;
  const blockedDetection = opts.blockedDetection ?? 'no-player-can-play';

  let chain = initialPassChainState();
  let totals: Record<number, number> = {};
  const stepAwards: BonusAward[][] = [];
  const allAwards: BonusAward[] = [];

  for (const step of steps) {
    const res =
      step.kind === 'play'
        ? resolveBonusesOnPlay(
            chain,
            step.seat,
            step.pieceId ?? '1-2',
            step.isDominoWin ?? false,
            playerCount,
            teamMode,
            bonuses,
            blockedDetection,
          )
        : resolvePassChainOnPass(chain, playerCount, teamMode, bonuses, blockedDetection);

    chain = res.chain;
    expect(res.events).toHaveLength(res.awards.length);
    for (let i = 0; i < res.events.length; i++) {
      expect(res.events[i]).toEqual({
        type: 'bonus',
        seat: res.awards[i]!.seat,
        team: res.awards[i]!.team,
        kind: res.awards[i]!.kind,
        points: res.awards[i]!.points,
      });
    }
    stepAwards.push(res.awards);
    allAwards.push(...res.awards);
    totals = accumulateBonusTotals(totals, res.awards, teamMode);
  }

  return { chain, stepAwards, allAwards, totals };
}

describe('bonuses (GR4)', () => {
  describe('side and team helpers + immutability', () => {
    it('computes side and team indices for individual and pairs modes', () => {
      expect(getSideIndex(0, 'individual')).toBe(0);
      expect(getSideIndex(2, 'individual')).toBe(2);
      expect(getSideIndex(3, 'individual')).toBe(3);
      expect(getTeamIndex(0, 'individual')).toBeNull();
      expect(getTeamIndex(3, 'individual')).toBeNull();

      expect(getSideIndex(0, 'pairs')).toBe(0);
      expect(getSideIndex(2, 'pairs')).toBe(0);
      expect(getSideIndex(1, 'pairs')).toBe(1);
      expect(getSideIndex(3, 'pairs')).toBe(1);
      expect(getTeamIndex(0, 'pairs')).toBe(0);
      expect(getTeamIndex(2, 'pairs')).toBe(0);
      expect(getTeamIndex(1, 'pairs')).toBe(1);
      expect(getTeamIndex(3, 'pairs')).toBe(1);
    });

    it('accumulateBonusTotals does not mutate input totals and aggregates by side', () => {
      const initial: Record<number, number> = { 0: 10 };
      const awards: BonusAward[] = [
        { seat: 0, team: 0, kind: 'pass', points: 20 },
        { seat: 2, team: 0, kind: 'win-with-double', points: 20 },
        { seat: 3, team: 1, kind: 'pass', points: 20 },
      ];
      const next = accumulateBonusTotals(initial, awards, 'pairs');
      expect(initial).toEqual({ 0: 10 });
      expect(next).toEqual({ 0: 50, 1: 20 });
    });
  });

  describe('contract §7 vectors P1–P9', () => {
    it('P1: 0 plays, 1 passes, 2 plays -> seat 0 gets +20 when 2 plays (not on pass)', () => {
      const { stepAwards, totals } = runSequence([
        { kind: 'play', seat: 0 },
        { kind: 'pass' }, // 1 passes
        { kind: 'play', seat: 2 },
      ]);

      expect(stepAwards[0]).toEqual([]);
      expect(stepAwards[1]).toEqual([]); // pending with cancelOnBlock=true
      expect(stepAwards[2]).toEqual([{ seat: 0, team: null, kind: 'pass', points: 20 }]);
      expect(totals).toEqual({ 0: 20 });
    });

    it('P2: 0 plays, 1 passes, 2 passes, 3 plays -> seat 0 gets +20 total (not 40)', () => {
      const { stepAwards, totals } = runSequence([
        { kind: 'play', seat: 0 },
        { kind: 'pass' }, // 1 passes
        { kind: 'pass' }, // 2 passes
        { kind: 'play', seat: 3 },
      ]);

      expect(stepAwards[1]).toEqual([]);
      expect(stepAwards[2]).toEqual([]);
      expect(stepAwards[3]).toEqual([{ seat: 0, team: null, kind: 'pass', points: 20 }]);
      expect(totals).toEqual({ 0: 20 });
    });

    it('P3: 0 plays, 1..3 pass, 0 plays (N-1=3) -> +50 replace-pass-bonus; +70 (20+50) with add', () => {
      const replaceRes = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'play', seat: 0 },
        ],
        { bonuses: BONUSES_FAMILIA },
      );

      expect(replaceRes.stepAwards[4]).toEqual([
        { seat: 0, team: null, kind: 'all-others-pass', points: 50 },
      ]);
      expect(replaceRes.totals).toEqual({ 0: 50 });

      const addRes = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'play', seat: 0 },
        ],
        { bonuses: BONUSES_ADD },
      );

      expect(addRes.stepAwards[4]).toEqual([
        { seat: 0, team: null, kind: 'pass', points: 20 },
        { seat: 0, team: null, kind: 'all-others-pass', points: 50 },
      ]);
      expect(addRes.totals).toEqual({ 0: 70 });
    });

    it('P3b: 0 plays, 1..3 pass, 0 passes (game blocked) -> 0 bonus when cancelOnBlock=true', () => {
      const { chain, allAwards, totals } = runSequence([
        { kind: 'play', seat: 0 },
        { kind: 'pass' }, // 1
        { kind: 'pass' }, // 2
        { kind: 'pass' }, // 3
      ]);

      expect(allAwards).toEqual([]);
      expect(totals).toEqual({});
      expect(chain.consecutivePasses).toBe(3);

      // 0 also passes -> round blocks
      const blocked = resolvePassChainOnBlock(chain);
      expect(blocked).toEqual(initialPassChainState());
    });

    it('P4: 0 plays, 1 passes, 2 plays, 3 passes, 0 plays -> two independent chains (+20 each)', () => {
      const { stepAwards, totals } = runSequence([
        { kind: 'play', seat: 0 },
        { kind: 'pass' }, // 1 passes
        { kind: 'play', seat: 2 }, // settles seat 0 (+20)
        { kind: 'pass' }, // 3 passes
        { kind: 'play', seat: 0 }, // settles seat 2 (+20)
      ]);

      expect(stepAwards[2]).toEqual([{ seat: 0, team: null, kind: 'pass', points: 20 }]);
      expect(stepAwards[4]).toEqual([{ seat: 2, team: null, kind: 'pass', points: 20 }]);
      expect(totals).toEqual({ 0: 20, 2: 20 });
    });

    it('P5: N=2 players: 0 plays, 1 passes, 0 plays -> +50; if 0 also passes -> blocked, 0 bonus', () => {
      const playRes = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // 1 passes (N-1 = 1)
          { kind: 'play', seat: 0 },
        ],
        { playerCount: 2 },
      );

      expect(playRes.stepAwards[1]).toEqual([]);
      expect(playRes.stepAwards[2]).toEqual([
        { seat: 0, team: null, kind: 'all-others-pass', points: 50 },
      ]);
      expect(playRes.totals).toEqual({ 0: 50 });

      const blockRes = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // 1 passes
        ],
        { playerCount: 2 },
      );
      expect(blockRes.allAwards).toEqual([]);
      expect(resolvePassChainOnBlock(blockRes.chain)).toEqual(initialPassChainState());
    });

    it('P6: pairs (0&2 vs 1&3): 0 plays, 1 passes, 2 plays -> side 0 (team 0) gets +20', () => {
      const { stepAwards, totals } = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // 1 passes
          { kind: 'play', seat: 2 },
        ],
        { teamMode: 'pairs' },
      );

      expect(stepAwards[2]).toEqual([{ seat: 0, team: 0, kind: 'pass', points: 20 }]);
      expect(totals).toEqual({ 0: 20 });
    });

    it('P7: domino win with double 5-5 -> +20 win-with-double bonus', () => {
      const { stepAwards, totals } = runSequence(
        [{ kind: 'play', seat: 3, pieceId: '5-5', isDominoWin: true }],
        { teamMode: 'pairs' },
      );

      expect(stepAwards[0]).toEqual([
        { seat: 3, team: 1, kind: 'win-with-double', points: 20 },
      ]);
      expect(totals).toEqual({ 1: 20 });
    });

    it('P8: domino win with non-double 4-1 -> no win-with-double bonus', () => {
      const { allAwards, totals } = runSequence([
        { kind: 'play', seat: 3, pieceId: '1-4', isDominoWin: true },
      ]);
      expect(allAwards).toEqual([]);
      expect(totals).toEqual({});

      // Also double played mid-round (not domino win) -> no win-with-double
      const midRound = runSequence([
        { kind: 'play', seat: 3, pieceId: '5-5', isDominoWin: false },
      ]);
      expect(midRound.allAwards).toEqual([]);
    });

    it('P9: blocked.detection = first-stuck-player -> pass bonuses never trigger', () => {
      const { chain, allAwards, totals } = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'play', seat: 0 },
        ],
        {
          bonuses: BONUSES_IMMEDIATE,
          blockedDetection: 'first-stuck-player',
        },
      );

      expect(allAwards).toEqual([]);
      expect(totals).toEqual({});
      expect(chain).toEqual({ lastPlaySeat: 0, consecutivePasses: 0, creditedSoFar: 0 });

      // winWithDouble still triggers on domino win
      const winRes = runSequence(
        [{ kind: 'play', seat: 1, pieceId: '6-6', isDominoWin: true }],
        { blockedDetection: 'first-stuck-player' },
      );
      expect(winRes.totals).toEqual({ 1: 20 });
    });
  });

  describe('cancelOnBlock = false (immediate credit & incremental deltas)', () => {
    it('credits passChain immediately on first pass and incremental delta on N-1 pass (replace)', () => {
      const { stepAwards, totals } = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // k=1 -> +20 immediately
          { kind: 'pass' }, // k=2 -> 0 (already credited 20)
          { kind: 'pass' }, // k=3 (N-1) -> +30 delta (50 - 20)
          { kind: 'play', seat: 0 }, // 0 already credited 50 -> no duplicate
        ],
        { bonuses: BONUSES_IMMEDIATE },
      );

      expect(stepAwards[1]).toEqual([{ seat: 0, team: null, kind: 'pass', points: 20 }]);
      expect(stepAwards[2]).toEqual([]);
      expect(stepAwards[3]).toEqual([
        { seat: 0, team: null, kind: 'all-others-pass', points: 30 },
      ]);
      expect(stepAwards[4]).toEqual([]);
      expect(totals).toEqual({ 0: 50 });
    });

    it('credits passChain (+20) and allOthersPass (+50) incrementally with stacking=add', () => {
      const immediateAdd: RuleSet['bonuses'] = {
        ...BONUSES_IMMEDIATE,
        allOthersPass: { ...BONUSES_IMMEDIATE.allOthersPass, stacking: 'add' },
      };

      const { stepAwards, totals } = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // k=1 -> +20 pass
          { kind: 'pass' }, // k=2 -> 0
          { kind: 'pass' }, // k=3 -> +50 all-others-pass
          { kind: 'play', seat: 0 }, // 0 -> no duplicate
        ],
        { bonuses: immediateAdd },
      );

      expect(stepAwards[1]).toEqual([{ seat: 0, team: null, kind: 'pass', points: 20 }]);
      expect(stepAwards[2]).toEqual([]);
      expect(stepAwards[3]).toEqual([
        { seat: 0, team: null, kind: 'all-others-pass', points: 50 },
      ]);
      expect(stepAwards[4]).toEqual([]);
      expect(totals).toEqual({ 0: 70 });
    });

    it('N=2 immediate with stacking=add emits pass and all-others-pass on single pass', () => {
      const immediateAdd: RuleSet['bonuses'] = {
        ...BONUSES_IMMEDIATE,
        allOthersPass: { ...BONUSES_IMMEDIATE.allOthersPass, stacking: 'add' },
      };

      const { stepAwards, totals } = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // k=1 === N-1
          { kind: 'play', seat: 0 },
        ],
        { playerCount: 2, bonuses: immediateAdd },
      );

      expect(stepAwards[1]).toEqual([
        { seat: 0, team: null, kind: 'pass', points: 20 },
        { seat: 0, team: null, kind: 'all-others-pass', points: 50 },
      ]);
      expect(stepAwards[2]).toEqual([]);
      expect(totals).toEqual({ 0: 70 });
    });

    it('handles mixed cancelOnBlock: passChain immediate (+20), allOthersPass pending (+30 on play)', () => {
      const mixed: RuleSet['bonuses'] = {
        winWithDouble: { enabled: true, points: 20 },
        passChain: { enabled: true, points: 20, cancelOnBlock: false },
        allOthersPass: {
          enabled: true,
          points: 50,
          stacking: 'replace-pass-bonus',
          cancelOnBlock: true,
        },
      };

      const { stepAwards, totals } = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // k=1 -> +20 immediately
          { kind: 'pass' }, // k=2 -> 0
          { kind: 'pass' }, // k=3 -> allOthersPass pending
          { kind: 'play', seat: 0 }, // credits remaining +30
        ],
        { bonuses: mixed },
      );

      expect(stepAwards[1]).toEqual([{ seat: 0, team: null, kind: 'pass', points: 20 }]);
      expect(stepAwards[2]).toEqual([]);
      expect(stepAwards[3]).toEqual([]);
      expect(stepAwards[4]).toEqual([
        { seat: 0, team: null, kind: 'all-others-pass', points: 30 },
      ]);
      expect(totals).toEqual({ 0: 50 });
    });
  });

  describe('edge cases', () => {
    it('handles passes before any play (lastPlaySeat === null) and disabled bonuses', () => {
      const passBeforePlay = resolvePassChainOnPass(
        initialPassChainState(),
        4,
        'individual',
        BONUSES_IMMEDIATE,
        'no-player-can-play',
      );
      expect(passBeforePlay).toEqual({
        chain: { lastPlaySeat: null, consecutivePasses: 1, creditedSoFar: 0 },
        events: [],
        awards: [],
      });

      const disabledBonuses: RuleSet['bonuses'] = {
        winWithDouble: { enabled: false, points: 20 },
        passChain: { enabled: false, points: 20, cancelOnBlock: false },
        allOthersPass: {
          enabled: false,
          points: 50,
          stacking: 'replace-pass-bonus',
          cancelOnBlock: false,
        },
      };

      const res = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'pass' },
          { kind: 'play', seat: 0, pieceId: '6-6', isDominoWin: true },
        ],
        { bonuses: disabledBonuses },
      );
      expect(res.allAwards).toEqual([]);
      expect(res.totals).toEqual({});
    });

    it('falls back to passChain when allOthersPass is disabled on N-1 passes', () => {
      const onlyPassChain: RuleSet['bonuses'] = {
        winWithDouble: { enabled: false, points: 0 },
        passChain: { enabled: true, points: 20, cancelOnBlock: true },
        allOthersPass: {
          enabled: false,
          points: 50,
          stacking: 'replace-pass-bonus',
          cancelOnBlock: true,
        },
      };

      const res = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // k=1 === N-1
          { kind: 'play', seat: 0 },
        ],
        { playerCount: 2, bonuses: onlyPassChain },
      );
      expect(res.stepAwards[2]).toEqual([{ seat: 0, team: null, kind: 'pass', points: 20 }]);
      expect(res.totals).toEqual({ 0: 20 });
    });

    it('simultaneously awards pending pass bonus and win-with-double on same play', () => {
      const { stepAwards, totals } = runSequence(
        [
          { kind: 'play', seat: 0 },
          { kind: 'pass' }, // 1 passes
          { kind: 'play', seat: 2, pieceId: '4-4', isDominoWin: true },
        ],
        { teamMode: 'individual' },
      );

      expect(stepAwards[2]).toEqual([
        { seat: 0, team: null, kind: 'pass', points: 20 },
        { seat: 2, team: null, kind: 'win-with-double', points: 20 },
      ]);
      expect(totals).toEqual({ 0: 20, 2: 20 });
    });
  });
});
