import { describe, expect, it } from 'vitest';
import {
  PRESET_CINCO_PONTOS_FAMILIA,
  PRESET_CINCO_PONTOS_MVP,
  applyOptions,
  simulate,
  type RuleSet,
  type TeamMode,
} from './index.js';

const FUZZ_GAMES_PER_COMBINATION = 2000;

type FuzzCase = {
  label: string;
  ruleSet: RuleSet;
  playerCount: number;
  teamMode: TeamMode;
  seed: number;
};

function withOptions(base: RuleSet, options: Record<string, unknown>): RuleSet {
  const res = applyOptions(base, options);
  if (!res.ok) {
    throw new Error(`Failed to apply options: ${res.errors.map((e) => e.message).join('; ')}`);
  }
  return res.ruleSet;
}

const SEAT_MODES: readonly { playerCount: number; teamMode: TeamMode; label: string }[] = [
  { playerCount: 2, teamMode: 'individual', label: '2 individual' },
  { playerCount: 3, teamMode: 'individual', label: '3 individual' },
  { playerCount: 4, teamMode: 'individual', label: '4 individual' },
  { playerCount: 4, teamMode: 'pairs', label: '4 pairs' },
];

function buildFuzzCases(): FuzzCase[] {
  const cases: FuzzCase[] = [];
  let seedCounter = 10_000;

  for (const bucho of [true, false]) {
    for (const compra of [false, true]) {
      const ruleSet = withOptions(PRESET_CINCO_PONTOS_FAMILIA, { bucho, compra });
      for (const seatMode of SEAT_MODES) {
        seedCounter += 1000;
        cases.push({
          label: `familia bucho=${bucho} compra=${compra} ${seatMode.label}`,
          ruleSet,
          playerCount: seatMode.playerCount,
          teamMode: seatMode.teamMode,
          seed: seedCounter,
        });
      }
    }
  }

  for (const compra of [false, true]) {
    const ruleSet = withOptions(PRESET_CINCO_PONTOS_MVP, { compra });
    for (const seatMode of SEAT_MODES) {
      seedCounter += 1000;
      cases.push({
        label: `mvp compra=${compra} ${seatMode.label}`,
        ruleSet,
        playerCount: seatMode.playerCount,
        teamMode: seatMode.teamMode,
        seed: seedCounter,
      });
    }
  }

  return cases;
}

const FUZZ_CASES = buildFuzzCases();

describe('simulate() & fuzz matrix (GR9)', () => {
  it('is deterministically reproducible for the same seed', () => {
    const first = simulate(PRESET_CINCO_PONTOS_FAMILIA, {
      games: 120,
      seed: 424242,
    });
    const second = simulate(PRESET_CINCO_PONTOS_FAMILIA, {
      games: 120,
      seed: 424242,
    });

    expect(first).toEqual(second);
    expect(first.games).toBe(120);
    expect(first.completed).toBe(120);
    expect(first.stuck).toBe(0);
    expect(first.invariantViolations).toEqual([]);
  });

  it('handles 0 games cleanly', () => {
    const report = simulate(PRESET_CINCO_PONTOS_MVP, {
      games: 0,
      seed: 123,
    });

    expect(report).toEqual({
      games: 0,
      completed: 0,
      endedByTarget: 0,
      stuck: 0,
      invariantViolations: [],
      avgRounds: 0,
      avgSteps: 0,
      bonusCounts: {},
      errors: [],
    });
  });

  it('records pass, all-others-pass, and win-with-double bonuses on familia preset', () => {
    const report = simulate(PRESET_CINCO_PONTOS_FAMILIA, {
      games: 1000,
      seed: 98765,
      playerCounts: [4],
      teamModes: ['individual', 'pairs'],
    });

    expect(report.stuck).toBe(0);
    expect(report.invariantViolations).toEqual([]);
    expect(report.completed).toBe(1000);
    expect(report.bonusCounts['pass']).toBeGreaterThan(0);
    expect(report.bonusCounts['all-others-pass']).toBeGreaterThan(0);
    expect(report.bonusCounts['win-with-double']).toBeGreaterThan(0);
  });

  it('detects stuck games when maxStepsPerGame or targetPoints prevents termination', () => {
    const lowStepReport = simulate(PRESET_CINCO_PONTOS_MVP, {
      games: 25,
      seed: 777,
      maxStepsPerGame: 3,
    });

    expect(lowStepReport.games).toBe(25);
    expect(lowStepReport.stuck).toBeGreaterThan(0);
    expect(lowStepReport.completed).toBeLessThan(25);
    expect(lowStepReport.avgRounds).toBeGreaterThan(0);
    expect(lowStepReport.avgSteps).toBeGreaterThan(0);

    const nonTerminatingRuleSet: RuleSet = {
      ...structuredClone(PRESET_CINCO_PONTOS_MVP),
      playScoring: {
        enabled: false,
        sumMultipleOf: 5,
        pointsMode: 'sum',
        doubleTipCountsBoth: true,
      },
      match: {
        targetPoints: 1000,
        endsAtOnce: true,
      },
    };

    const highTargetReport = simulate(nonTerminatingRuleSet, {
      games: 20,
      seed: 888,
      maxStepsPerGame: 40,
    });

    expect(highTargetReport.stuck).toBeGreaterThan(0);
    expect(highTargetReport.completed).toBeLessThan(20);
  });

  it('reports validation failures cleanly when an invalid RuleSet is passed', () => {
    const invalidRuleSet = {
      ...structuredClone(PRESET_CINCO_PONTOS_MVP),
      players: {
        min: 4,
        max: 2,
        teamModes: ['individual'],
      },
    } as unknown as RuleSet;

    const report = simulate(invalidRuleSet, {
      games: 15,
      seed: 555,
    });

    expect(report.games).toBe(15);
    expect(report.completed).toBe(0);
    expect(report.endedByTarget).toBe(0);
    expect(report.stuck).toBe(15);
    expect(report.invariantViolations.length).toBeGreaterThan(0);
    expect(report.errors.length).toBeGreaterThan(0);
  });

  it('reports invariant violation when no valid (playerCount, teamMode) combo matches filters', () => {
    const report = simulate(PRESET_CINCO_PONTOS_MVP, {
      games: 10,
      seed: 333,
      playerCounts: [2],
      teamModes: ['pairs'],
    });

    expect(report.stuck).toBe(10);
    expect(report.completed).toBe(0);
    expect(report.invariantViolations.length).toBeGreaterThan(0);
    expect(report.errors.length).toBeGreaterThan(0);
  });

  for (const fuzzCase of FUZZ_CASES) {
    it(
      `fuzzes ${FUZZ_GAMES_PER_COMBINATION} games for ${fuzzCase.label}`,
      { timeout: 30_000 },
      () => {
        const report = simulate(fuzzCase.ruleSet, {
          games: FUZZ_GAMES_PER_COMBINATION,
          seed: fuzzCase.seed,
          playerCounts: [fuzzCase.playerCount],
          teamModes: [fuzzCase.teamMode],
        });

        expect(report.games).toBe(FUZZ_GAMES_PER_COMBINATION);
        expect(report.invariantViolations).toEqual([]);
        expect(report.errors).toEqual([]);
        expect(report.stuck).toBe(0);
        expect(report.completed).toBe(FUZZ_GAMES_PER_COMBINATION);
        expect(report.endedByTarget).toBe(FUZZ_GAMES_PER_COMBINATION);
        expect(report.avgRounds).toBeGreaterThan(0);
        expect(report.avgSteps).toBeGreaterThan(0);
      },
    );
  }
});
