import { describe, expect, it } from 'vitest';
import {
  ALLOWED_OPTION_PATHS,
  applyOptions,
  isAllowedOptionPath,
  type RuleSet,
} from '../index.js';
import { setByJsonPointer } from './paths.js';

function makeBaseRuleSet(): RuleSet {
  return {
    schemaVersion: 2,
    players: {
      min: 2,
      max: 4,
      teamModes: ['individual', 'pairs'],
    },
    deal: {
      drawEnabled: false,
      handSize: { drawOff: 7, drawOn: 5 },
    },
    opening: {
      firstRound: {
        kind: 'forced-piece',
        piece: '6-6',
        ifNoHolder: 'redeal',
      },
      nextRoundsAfterDomino: 'round-winner-any-double',
      nextRoundsAfterBlocked: 'reset-to-first-round',
    },
    spinner: {
      enabled: true,
      trigger: 'any-opening-double',
      arms: 4,
      sideArmsUnlock: 'after-both-main-arms-played',
      emptySideArmsCount: false,
    },
    playScoring: {
      enabled: true,
      sumMultipleOf: 5,
      pointsMode: 'sum',
      doubleTipCountsBoth: true,
    },
    roundEnd: {
      rounding: { mode: 'down', multiple: 5 },
      domino: { gets: 'opponents-hands' },
      blocked: {
        detection: 'no-player-can-play',
        winner: 'lowest-hand-total',
        formula: 'others-total',
        tieNobodyScores: true,
        minPoints: 0,
      },
    },
    bonuses: {
      winWithDouble: { enabled: true, points: 20 },
      passChain: { enabled: true, points: 20, cancelOnBlock: true },
      allOthersPass: {
        enabled: true,
        points: 50,
        stacking: 'replace-pass-bonus',
        cancelOnBlock: true,
      },
    },
    match: {
      targetPoints: 100,
      endsAtOnce: false,
    },
    roomOptions: [
      {
        key: 'bucho',
        label: 'Bucho (4 braços)',
        type: 'boolean',
        default: true,
        binds: {
          type: 'boolean',
          true: [
            { path: '/spinner/enabled', value: true },
            {
              path: '/opening/firstRound',
              value: { kind: 'forced-piece', piece: '6-6', ifNoHolder: 'redeal' },
            },
          ],
          false: [
            { path: '/spinner/enabled', value: false },
            {
              path: '/opening/firstRound',
              value: { kind: 'highest-double-then-highest-piece', mustPlayOpeningPiece: false },
            },
          ],
        },
      },
      {
        key: 'compra',
        label: 'Compra',
        type: 'boolean',
        default: false,
        binds: {
          type: 'boolean',
          true: [{ path: '/deal/drawEnabled', value: true }],
          false: [{ path: '/deal/drawEnabled', value: false }],
        },
      },
      {
        key: 'meta',
        label: 'Pontuação alvo',
        type: 'enum',
        default: '100',
        choices: [
          { value: '50', label: '50 pontos' },
          { value: '100', label: '100 pontos' },
          { value: '150', label: '150 pontos' },
          { value: '200', label: '200 pontos' },
        ],
        binds: {
          type: 'enum',
          byValue: {
            '50': [{ path: '/match/targetPoints', value: 50 }],
            '100': [{ path: '/match/targetPoints', value: 100 }],
            '150': [{ path: '/match/targetPoints', value: 150 }],
            '200': [{ path: '/match/targetPoints', value: 200 }],
          },
        },
      },
      {
        key: 'bonusDouble',
        label: 'Pontos bater de carro',
        type: 'number',
        default: 20,
        min: 0,
        max: 100,
        step: 10,
        binds: {
          type: 'number',
          paths: ['/bonuses/winWithDouble/points'],
        },
      },
    ],
    display: {
      name: 'Cinco Pontos da Família',
      description: 'Modo tradicional com bucho.',
    },
  };
}

describe('paths allowlist and setByJsonPointer (GR1)', () => {
  it('allows contract §5 paths and rejects disallowed or unsafe paths', () => {
    expect(ALLOWED_OPTION_PATHS.size).toBe(22);
    expect(isAllowedOptionPath('/spinner/enabled')).toBe(true);
    expect(isAllowedOptionPath('/deal/drawEnabled')).toBe(true);
    expect(isAllowedOptionPath('/match/targetPoints')).toBe(true);
    expect(isAllowedOptionPath('/bonuses/winWithDouble/enabled')).toBe(true);
    expect(isAllowedOptionPath('/bonuses/winWithDouble/points')).toBe(true);
    expect(isAllowedOptionPath('/bonuses/passChain/enabled')).toBe(true);
    expect(isAllowedOptionPath('/bonuses/passChain/points')).toBe(true);
    expect(isAllowedOptionPath('/bonuses/allOthersPass/enabled')).toBe(true);
    expect(isAllowedOptionPath('/bonuses/allOthersPass/points')).toBe(true);
    expect(isAllowedOptionPath('/playScoring/enabled')).toBe(true);
    expect(isAllowedOptionPath('/roundEnd/rounding/mode')).toBe(true);
    expect(isAllowedOptionPath('/opening/firstRound')).toBe(true);

    expect(isAllowedOptionPath('/schemaVersion')).toBe(false);
    expect(isAllowedOptionPath('/display/name')).toBe(false);
    expect(isAllowedOptionPath('/players/max')).toBe(false);
    expect(isAllowedOptionPath('/__proto__/x')).toBe(false);
    expect(isAllowedOptionPath('/bonuses/passChain/cancelOnBlock')).toBe(false);
  });

  it('blocks prototype pollution and invalid pointers in setByJsonPointer', () => {
    const obj: Record<string, unknown> = { nested: { ok: 1 } };

    expect(() => setByJsonPointer(obj, '/__proto__/polluted', true)).toThrow();
    expect(() => setByJsonPointer(obj, '/constructor/polluted', true)).toThrow();
    expect(() => setByJsonPointer(obj, '/nested/prototype', true)).toThrow();
    expect(() => setByJsonPointer(obj, 'no-leading-slash', 1)).toThrow();
    expect(() => setByJsonPointer(obj, '/missing/deep', 1)).toThrow();
    expect(() => setByJsonPointer(obj, '/nested//ok', 1)).toThrow();

    setByJsonPointer(obj, '/nested/ok', 42);
    expect((obj.nested as Record<string, unknown>).ok).toBe(42);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('applyOptions (GR1)', () => {
  it('applies defaults when options is empty without mutating base', () => {
    const base = makeBaseRuleSet();
    const res = applyOptions(base, {});
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.ruleSet).toEqual(base);
      expect(res.ruleSet).not.toBe(base);
    }
  });

  it('applies boolean, enum, and number options cleanly', () => {
    const base = makeBaseRuleSet();
    const res = applyOptions(base, {
      bucho: true,
      compra: true,
      meta: '200',
      bonusDouble: 40,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.ruleSet.spinner.enabled).toBe(true);
      expect(res.ruleSet.deal.drawEnabled).toBe(true);
      expect(res.ruleSet.match.targetPoints).toBe(200);
      expect(res.ruleSet.bonuses.winWithDouble.points).toBe(40);
    }

    // Base must remain unmodified
    expect(base.deal.drawEnabled).toBe(false);
    expect(base.match.targetPoints).toBe(100);
    expect(base.bonuses.winWithDouble.points).toBe(20);
  });

  it('writes all linked fields together when toggling bucho on and off', () => {
    const base = makeBaseRuleSet();

    const offRes = applyOptions(base, { bucho: false });
    expect(offRes.ok).toBe(true);
    if (offRes.ok) {
      expect(offRes.ruleSet.spinner.enabled).toBe(false);
      expect(offRes.ruleSet.opening.firstRound).toEqual({
        kind: 'highest-double-then-highest-piece',
        mustPlayOpeningPiece: false,
      });
    }

    // Turning bucho back on from a bucho-off base writes both fields together
    const baseOff = offRes.ok ? offRes.ruleSet : base;
    const onRes = applyOptions(baseOff, { bucho: true });
    expect(onRes.ok).toBe(true);
    if (onRes.ok) {
      expect(onRes.ruleSet.spinner.enabled).toBe(true);
      expect(onRes.ruleSet.opening.firstRound).toEqual({
        kind: 'forced-piece',
        piece: '6-6',
        ifNoHolder: 'redeal',
      });
    }
  });

  it('rejects unknown keys, wrong types, and out-of-domain option values with INVALID_OPTIONS', () => {
    const base = makeBaseRuleSet();

    const unknownRes = applyOptions(base, { extraFlag: true });
    expect(unknownRes.ok).toBe(false);
    if (!unknownRes.ok) {
      expect(unknownRes.errors[0]?.code).toBe('INVALID_OPTIONS');
      expect(unknownRes.errors[0]?.path).toBe('/options/extraFlag');
    }

    const badBoolRes = applyOptions(base, { bucho: 'yes' });
    expect(badBoolRes.ok).toBe(false);
    if (!badBoolRes.ok) {
      expect(badBoolRes.errors[0]?.code).toBe('INVALID_OPTIONS');
      expect(badBoolRes.errors[0]?.path).toBe('/options/bucho');
    }

    const badEnumTypeRes = applyOptions(base, { meta: 100 });
    expect(badEnumTypeRes.ok).toBe(false);
    if (!badEnumTypeRes.ok) {
      expect(badEnumTypeRes.errors[0]?.code).toBe('INVALID_OPTIONS');
      expect(badEnumTypeRes.errors[0]?.path).toBe('/options/meta');
    }

    const badEnumChoiceRes = applyOptions(base, { meta: '999' });
    expect(badEnumChoiceRes.ok).toBe(false);
    if (!badEnumChoiceRes.ok) {
      expect(badEnumChoiceRes.errors[0]?.code).toBe('INVALID_OPTIONS');
      expect(badEnumChoiceRes.errors[0]?.path).toBe('/options/meta');
    }

    const outOfRangeNumCases = [-10, 110, 25, Number.NaN, Number.POSITIVE_INFINITY, '40'];
    for (const val of outOfRangeNumCases) {
      const res = applyOptions(base, { bonusDouble: val });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors[0]?.code).toBe('INVALID_OPTIONS');
        expect(res.errors[0]?.path).toBe('/options/bonusDouble');
      }
    }
  });

  it('rejects options that cause post-apply RuleSet validation failure', () => {
    const base = makeBaseRuleSet();
    base.deal.handSize.drawOn = 7;

    // With drawEnabled=false, base is valid; enabling draw for 4 players with drawOn=7 leaves 0 boneyard tiles
    const res = applyOptions(base, { compra: true });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.code === 'BONEYARD_TOO_SMALL')).toBe(true);
    }
  });

  it('blocks disallowed bind paths as defense-in-depth even if base was not pre-validated', () => {
    const base = makeBaseRuleSet();
    base.roomOptions.push({
      key: 'sneaky',
      label: 'Sneaky',
      type: 'boolean',
      default: false,
      binds: {
        type: 'boolean',
        true: [{ path: '/__proto__/polluted', value: true }],
        false: [],
      },
    });

    const res = applyOptions(base, { sneaky: true });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]?.code).toBe('DISALLOWED_OPTION_PATH');
    }
  });
});
