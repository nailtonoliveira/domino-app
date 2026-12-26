import { describe, expect, it } from 'vitest';
import {
  PRESET_CINCO_PONTOS_FAMILIA,
  PRESET_CINCO_PONTOS_MVP,
  PRESET_MODE_IDS,
  PRESET_RULESETS,
  applyOptions,
  getPresetRuleSet,
  validateRuleSet,
  type RoomOptionDef,
  type RuleSet,
} from '../index.js';

function getOptionValues(opt: RoomOptionDef): unknown[] {
  if (opt.type === 'boolean') {
    return [true, false];
  }
  if (opt.type === 'enum') {
    return opt.choices.map((c) => c.value);
  }
  const values: number[] = [opt.default];
  if (opt.min !== undefined && !values.includes(opt.min)) {
    values.push(opt.min);
  }
  if (opt.max !== undefined && !values.includes(opt.max)) {
    values.push(opt.max);
  }
  return values;
}

function cartesianOptions(roomOptions: readonly RoomOptionDef[]): Record<string, unknown>[] {
  let combinations: Record<string, unknown>[] = [{}];
  for (const opt of roomOptions) {
    const values = getOptionValues(opt);
    const next: Record<string, unknown>[] = [];
    for (const combo of combinations) {
      for (const value of values) {
        next.push({ ...combo, [opt.key]: value });
      }
    }
    combinations = next;
  }
  return combinations;
}

describe('presets (GR7)', () => {
  it('exports PRESET_MODE_IDS and PRESET_RULESETS matching contract §9', () => {
    expect(PRESET_MODE_IDS).toEqual(['cinco-pontos-familia', 'cinco-pontos-mvp']);
    expect(Object.keys(PRESET_RULESETS)).toEqual([...PRESET_MODE_IDS]);
    expect(PRESET_RULESETS['cinco-pontos-familia']).toBe(PRESET_CINCO_PONTOS_FAMILIA);
    expect(PRESET_RULESETS['cinco-pontos-mvp']).toBe(PRESET_CINCO_PONTOS_MVP);
  });

  it('validates both presets cleanly via validateRuleSet', () => {
    for (const modeId of PRESET_MODE_IDS) {
      const result = validateRuleSet(PRESET_RULESETS[modeId]);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.ruleSet).toEqual(PRESET_RULESETS[modeId]);
      }
    }
  });

  it('verifies exact contract §9 defaults for cinco-pontos-familia', () => {
    const familia = PRESET_CINCO_PONTOS_FAMILIA;
    expect(familia.schemaVersion).toBe(2);
    expect(familia.players).toEqual({ min: 2, max: 4, teamModes: ['individual', 'pairs'] });
    expect(familia.deal).toEqual({ drawEnabled: false, handSize: { drawOff: 7, drawOn: 5 } });
    expect(familia.opening).toEqual({
      firstRound: { kind: 'forced-piece', piece: '6-6', ifNoHolder: 'redeal' },
      nextRoundsAfterDomino: 'round-winner-any-double',
      nextRoundsAfterBlocked: 'reset-to-first-round',
    });
    expect(familia.spinner).toEqual({
      enabled: true,
      trigger: 'any-opening-double',
      arms: 4,
      sideArmsUnlock: 'after-both-main-arms-played',
      emptySideArmsCount: false,
    });
    expect(familia.playScoring).toEqual({
      enabled: true,
      sumMultipleOf: 5,
      pointsMode: 'sum',
      doubleTipCountsBoth: true,
    });
    expect(familia.roundEnd).toEqual({
      rounding: { mode: 'down', multiple: 5 },
      domino: { gets: 'opponents-hands' },
      blocked: {
        detection: 'no-player-can-play',
        winner: 'lowest-hand-total',
        formula: 'others-total',
        tieNobodyScores: true,
        minPoints: 0,
      },
    });
    expect(familia.bonuses).toEqual({
      winWithDouble: { enabled: true, points: 20 },
      passChain: { enabled: true, points: 20, cancelOnBlock: true },
      allOthersPass: {
        enabled: true,
        points: 50,
        stacking: 'replace-pass-bonus',
        cancelOnBlock: true,
      },
    });
    expect(familia.match).toEqual({ targetPoints: 100, endsAtOnce: false });
    expect(familia.roomOptions.map((o) => o.key)).toEqual(['bucho', 'compra', 'meta']);
    expect(familia.display.name).toBe('Cinco Pontos (Família)');
  });

  it('verifies exact contract §9 defaults for cinco-pontos-mvp', () => {
    const mvp = PRESET_CINCO_PONTOS_MVP;
    expect(mvp.schemaVersion).toBe(2);
    expect(mvp.players).toEqual({ min: 2, max: 4, teamModes: ['individual', 'pairs'] });
    expect(mvp.deal).toEqual({ drawEnabled: false, handSize: { drawOff: 7, drawOn: 5 } });
    expect(mvp.opening).toEqual({
      firstRound: { kind: 'highest-double-then-highest-piece', mustPlayOpeningPiece: false },
      nextRoundsAfterDomino: 'winner-lowest-hand',
      nextRoundsAfterBlocked: 'next-after-previous-opener',
    });
    expect(mvp.spinner).toEqual({
      enabled: false,
      trigger: 'first-round-opening',
      arms: 4,
      sideArmsUnlock: 'after-both-main-arms-played',
      emptySideArmsCount: false,
    });
    expect(mvp.playScoring).toEqual({
      enabled: true,
      sumMultipleOf: 5,
      pointsMode: 'sum',
      doubleTipCountsBoth: true,
    });
    expect(mvp.roundEnd).toEqual({
      rounding: { mode: 'down', multiple: 5 },
      domino: { gets: 'opponents-hands' },
      blocked: {
        detection: 'first-stuck-player',
        winner: 'lowest-hand-total',
        formula: 'others-minus-own',
        tieNobodyScores: true,
        minPoints: 5,
      },
    });
    expect(mvp.bonuses).toEqual({
      winWithDouble: { enabled: false, points: 0 },
      passChain: { enabled: false, points: 0, cancelOnBlock: true },
      allOthersPass: {
        enabled: false,
        points: 0,
        stacking: 'replace-pass-bonus',
        cancelOnBlock: true,
      },
    });
    expect(mvp.match).toEqual({ targetPoints: 100, endsAtOnce: true });
    expect(mvp.roomOptions.map((o) => o.key)).toEqual(['compra', 'meta']);
    expect(mvp.display.name).toBe('Cinco Pontos (Clássico)');
  });

  it('validates exhaustive Cartesian product of roomOptions for cinco-pontos-familia', () => {
    const combos = cartesianOptions(PRESET_CINCO_PONTOS_FAMILIA.roomOptions);
    expect(combos).toHaveLength(2 * 2 * 4);

    for (const combo of combos) {
      const result = applyOptions(PRESET_CINCO_PONTOS_FAMILIA, combo);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        continue;
      }

      const rs: RuleSet = result.ruleSet;
      expect(rs.spinner.enabled).toBe(combo.bucho);
      if (combo.bucho === true) {
        expect(rs.opening.firstRound).toEqual({
          kind: 'forced-piece',
          piece: '6-6',
          ifNoHolder: 'redeal',
        });
      } else {
        expect(rs.opening.firstRound).toEqual({
          kind: 'highest-double-then-highest-piece',
          mustPlayOpeningPiece: true,
        });
      }
      expect(rs.deal.drawEnabled).toBe(combo.compra);
      expect(rs.match.targetPoints).toBe(Number(combo.meta));
    }
  });

  it('validates exhaustive Cartesian product of roomOptions for cinco-pontos-mvp', () => {
    const combos = cartesianOptions(PRESET_CINCO_PONTOS_MVP.roomOptions);
    expect(combos).toHaveLength(2 * 4);

    for (const combo of combos) {
      const result = applyOptions(PRESET_CINCO_PONTOS_MVP, combo);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        continue;
      }

      const rs: RuleSet = result.ruleSet;
      expect(rs.spinner.enabled).toBe(false);
      expect(rs.deal.drawEnabled).toBe(combo.compra);
      expect(rs.match.targetPoints).toBe(Number(combo.meta));
    }
  });

  it('returns an independent deep clone from getPresetRuleSet', () => {
    for (const modeId of PRESET_MODE_IDS) {
      const cloned = getPresetRuleSet(modeId);
      const original = PRESET_RULESETS[modeId];

      expect(cloned).toEqual(original);
      expect(cloned).not.toBe(original);

      cloned.match.targetPoints = 200;
      cloned.bonuses.winWithDouble.points = 99;
      cloned.players.teamModes.pop();
      cloned.roomOptions[0]!.label = 'Mutated';

      expect(original.match.targetPoints).toBe(100);
      expect(original.players.teamModes).toEqual(['individual', 'pairs']);
      expect(original.roomOptions[0]!.label).not.toBe('Mutated');
    }
  });
});
