import { describe, expect, it } from 'vitest';
import {
  BONUS_POINTS_MAX,
  BONUS_POINTS_MIN,
  DISPLAY_MAX_CHARS,
  HAND_SIZE_MAX,
  HAND_SIZE_MIN,
  MAX_ROOM_OPTIONS,
  MAX_RULESET_BYTES,
  TARGET_POINTS_MAX,
  TARGET_POINTS_MIN,
  validateRuleSet,
  type Arm,
  type BoardView,
  type BonusEvent,
  type RoomOptionDef,
  type RuleSet,
  type SimulationReport,
} from '../index.js';

function makeFamiliaRuleSet(): RuleSet {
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
        help: 'Libera braços laterais no carro inicial.',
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
    ],
    display: {
      name: 'Cinco Pontos da Família',
      description: 'Modo tradicional com bucho, passe e bater de carro.',
    },
  };
}

function makeMvpRuleSet(): RuleSet {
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
        kind: 'highest-double-then-highest-piece',
        mustPlayOpeningPiece: false,
      },
      nextRoundsAfterDomino: 'winner-lowest-hand',
      nextRoundsAfterBlocked: 'next-after-previous-opener',
    },
    spinner: {
      enabled: false,
      trigger: 'first-round-opening',
      arms: 2,
      sideArmsUnlock: 'immediately',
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
        detection: 'first-stuck-player',
        winner: 'lowest-hand-total',
        formula: 'others-minus-own',
        tieNobodyScores: true,
        minPoints: 5,
      },
    },
    bonuses: {
      winWithDouble: { enabled: false, points: 0 },
      passChain: { enabled: false, points: 0, cancelOnBlock: true },
      allOthersPass: {
        enabled: false,
        points: 0,
        stacking: 'replace-pass-bonus',
        cancelOnBlock: true,
      },
    },
    match: {
      targetPoints: 100,
      endsAtOnce: true,
    },
    roomOptions: [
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
        key: 'targetCustom',
        label: 'Meta customizada',
        type: 'number',
        default: 100,
        min: 50,
        max: 200,
        step: 50,
        binds: {
          type: 'number',
          paths: ['/match/targetPoints'],
        },
      },
    ],
    display: {
      name: 'Cinco Pontos MVP',
      description: 'Regras originais do MVP sem bucho e sem bônus.',
    },
  };
}

describe('RuleSet v2 schema validation (GR0)', () => {
  it('accepts valid familia-like and mvp-like RuleSets', () => {
    const familia = makeFamiliaRuleSet();
    const resFamilia = validateRuleSet(familia);
    expect(resFamilia.ok).toBe(true);
    if (resFamilia.ok) {
      expect(resFamilia.ruleSet).toEqual(familia);
    }

    const mvp = makeMvpRuleSet();
    const resMvp = validateRuleSet(mvp);
    expect(resMvp.ok).toBe(true);
    if (resMvp.ok) {
      expect(resMvp.ruleSet).toEqual(mvp);
    }
  });

  it('rejects unknown/extra keys at root and nested objects', () => {
    const atRoot = { ...makeFamiliaRuleSet(), extraRoot: true };
    expect(validateRuleSet(atRoot).ok).toBe(false);

    const nestedTargets: Array<(rs: RuleSet) => unknown> = [
      (rs) => ({ ...rs, players: { ...rs.players, extra: 1 } }),
      (rs) => ({ ...rs, deal: { ...rs.deal, extra: 1 } }),
      (rs) => ({ ...rs, deal: { ...rs.deal, handSize: { ...rs.deal.handSize, extra: 1 } } }),
      (rs) => ({ ...rs, opening: { ...rs.opening, extra: 1 } }),
      (rs) => ({
        ...rs,
        opening: { ...rs.opening, firstRound: { ...rs.opening.firstRound, extra: 1 } },
      }),
      (rs) => ({ ...rs, spinner: { ...rs.spinner, extra: 1 } }),
      (rs) => ({ ...rs, playScoring: { ...rs.playScoring, extra: 1 } }),
      (rs) => ({ ...rs, roundEnd: { ...rs.roundEnd, extra: 1 } }),
      (rs) => ({
        ...rs,
        roundEnd: { ...rs.roundEnd, rounding: { ...rs.roundEnd.rounding, extra: 1 } },
      }),
      (rs) => ({
        ...rs,
        roundEnd: { ...rs.roundEnd, domino: { ...rs.roundEnd.domino, extra: 1 } },
      }),
      (rs) => ({
        ...rs,
        roundEnd: { ...rs.roundEnd, blocked: { ...rs.roundEnd.blocked, extra: 1 } },
      }),
      (rs) => ({ ...rs, bonuses: { ...rs.bonuses, extra: 1 } }),
      (rs) => ({
        ...rs,
        bonuses: { ...rs.bonuses, winWithDouble: { ...rs.bonuses.winWithDouble, extra: 1 } },
      }),
      (rs) => ({ ...rs, match: { ...rs.match, extra: 1 } }),
      (rs) => ({ ...rs, display: { ...rs.display, extra: 1 } }),
      (rs) => ({
        ...rs,
        roomOptions: [{ ...rs.roomOptions[0]!, extra: 1 }],
      }),
      (rs) => {
        const opt = rs.roomOptions[0]!;
        if (opt.type !== 'boolean') return rs;
        return {
          ...rs,
          roomOptions: [
            {
              ...opt,
              binds: {
                ...opt.binds,
                true: [{ path: '/spinner/enabled', value: true, extra: 1 }],
              },
            },
          ],
        };
      },
    ];

    for (const mutate of nestedTargets) {
      const res = validateRuleSet(mutate(makeFamiliaRuleSet()));
      expect(res.ok).toBe(false);
    }
  });

  it('rejects out-of-limit numeric values and invalid literals', () => {
    const base = makeFamiliaRuleSet();

    // Bonus points bounds
    expect(
      validateRuleSet({
        ...base,
        bonuses: { ...base.bonuses, winWithDouble: { enabled: true, points: BONUS_POINTS_MAX + 1 } },
      }).ok,
    ).toBe(false);
    expect(
      validateRuleSet({
        ...base,
        bonuses: {
          ...base.bonuses,
          passChain: { enabled: true, points: BONUS_POINTS_MIN - 1, cancelOnBlock: true },
        },
      }).ok,
    ).toBe(false);
    expect(
      validateRuleSet({
        ...base,
        bonuses: {
          ...base.bonuses,
          allOthersPass: {
            enabled: true,
            points: BONUS_POINTS_MAX + 10,
            stacking: 'add',
            cancelOnBlock: true,
          },
        },
      }).ok,
    ).toBe(false);

    // Target points bounds (20..1000)
    expect(validateRuleSet({ ...base, match: { targetPoints: TARGET_POINTS_MIN, endsAtOnce: false } }).ok).toBe(true);
    expect(validateRuleSet({ ...base, match: { targetPoints: TARGET_POINTS_MAX, endsAtOnce: false } }).ok).toBe(true);
    expect(validateRuleSet({ ...base, match: { targetPoints: TARGET_POINTS_MIN - 1, endsAtOnce: false } }).ok).toBe(false);
    expect(validateRuleSet({ ...base, match: { targetPoints: TARGET_POINTS_MAX + 1, endsAtOnce: false } }).ok).toBe(false);

    // sumMultipleOf in {1, 5, 10}
    expect(
      validateRuleSet({
        ...base,
        playScoring: { ...base.playScoring, sumMultipleOf: 3 },
      }).ok,
    ).toBe(false);

    // rounding.multiple in {1, 5, 10}
    expect(
      validateRuleSet({
        ...base,
        roundEnd: {
          ...base.roundEnd,
          rounding: { mode: 'nearest', multiple: 2 },
        },
      }).ok,
    ).toBe(false);

    // display.* max 400 chars
    expect(
      validateRuleSet({
        ...base,
        display: { ...base.display, name: 'a'.repeat(DISPLAY_MAX_CHARS + 1) },
      }).ok,
    ).toBe(false);
    expect(
      validateRuleSet({
        ...base,
        display: { ...base.display, description: 'b'.repeat(DISPLAY_MAX_CHARS + 1) },
      }).ok,
    ).toBe(false);

    // roomOptions <= 12
    const manyOptions: RoomOptionDef[] = Array.from({ length: MAX_ROOM_OPTIONS + 1 }, (_, i) => ({
      key: `opt${i}x`,
      label: `Option ${i}`,
      type: 'boolean',
      default: false,
      binds: { type: 'boolean', true: [], false: [] },
    }));
    expect(validateRuleSet({ ...base, roomOptions: manyOptions }).ok).toBe(false);

    // handSize outside 3..7
    expect(
      validateRuleSet({
        ...base,
        deal: { drawEnabled: false, handSize: { drawOff: HAND_SIZE_MAX + 1, drawOn: 5 } },
      }).ok,
    ).toBe(false);
    expect(
      validateRuleSet({
        ...base,
        deal: { drawEnabled: true, handSize: { drawOff: 7, drawOn: HAND_SIZE_MIN - 1 } },
      }).ok,
    ).toBe(false);

    // invalid schemaVersion
    expect(validateRuleSet({ ...base, schemaVersion: 1 }).ok).toBe(false);
    expect(validateRuleSet({ ...base, schemaVersion: 3 }).ok).toBe(false);

    // invalid PieceId (non-canonical or out of range)
    expect(
      validateRuleSet({
        ...base,
        opening: {
          ...base.opening,
          firstRound: { kind: 'forced-piece', piece: '6-0', ifNoHolder: 'redeal' },
        },
      }).ok,
    ).toBe(false);
    expect(
      validateRuleSet({
        ...base,
        opening: {
          ...base.opening,
          firstRound: { kind: 'forced-piece', piece: '7-7', ifNoHolder: 'redeal' },
        },
      }).ok,
    ).toBe(false);
  });

  it('rejects JSON payloads larger than 16 KB and handles unserializable inputs gracefully', () => {
    const oversized = makeFamiliaRuleSet();
    // Add 12 options with long labels/helps to exceed 16384 bytes while staying under 12 options
    oversized.roomOptions = Array.from({ length: 10 }, (_, i) => ({
      key: `opt${i}x`,
      label: 'L'.repeat(200),
      help: 'H'.repeat(1600),
      type: 'boolean',
      default: false,
      binds: { type: 'boolean', true: [], false: [] },
    }));

    expect(Buffer.byteLength(JSON.stringify(oversized), 'utf8')).toBeGreaterThan(MAX_RULESET_BYTES);
    const largeResult = validateRuleSet(oversized);
    expect(largeResult.ok).toBe(false);
    if (!largeResult.ok) {
      expect(largeResult.errors[0]?.code).toBe('RULESET_TOO_LARGE');
    }

    // Circular object
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const circularRes = validateRuleSet(circular);
    expect(circularRes.ok).toBe(false);
    if (!circularRes.ok) {
      expect(circularRes.errors[0]?.code).toBe('UNSERIALIZABLE');
    }

    // Undefined / null / primitive
    expect(validateRuleSet(undefined).ok).toBe(false);
    expect(validateRuleSet(null).ok).toBe(false);
    expect(validateRuleSet('not-an-object').ok).toBe(false);
  });

  it('rejects invalid RoomOptionDef keys, duplicate keys, missing enum choices, and bad number bounds', () => {
    const base = makeFamiliaRuleSet();

    const badKeys = ['A', 'a', '1abc', 'BadKey', 'bad_key', 'bad-key', 'a'.repeat(25)];
    for (const key of badKeys) {
      const res = validateRuleSet({
        ...base,
        roomOptions: [
          {
            key,
            label: 'Test',
            type: 'boolean',
            default: false,
            binds: { type: 'boolean', true: [], false: [] },
          },
        ],
      });
      expect(res.ok).toBe(false);
    }

    // Missing choices for enum
    expect(
      validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'meta',
            label: 'Meta',
            type: 'enum',
            default: '100',
            binds: { type: 'enum', byValue: { '100': [] } },
          },
        ],
      }).ok,
    ).toBe(false);

    // Empty choices for enum
    expect(
      validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'meta',
            label: 'Meta',
            type: 'enum',
            default: '100',
            choices: [],
            binds: { type: 'enum', byValue: {} },
          },
        ],
      }).ok,
    ).toBe(false);

    // Default not in enum choices
    expect(
      validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'meta',
            label: 'Meta',
            type: 'enum',
            default: '999',
            choices: [{ value: '100', label: '100' }],
            binds: { type: 'enum', byValue: { '100': [] } },
          },
        ],
      }).ok,
    ).toBe(false);

    // Duplicate option keys
    expect(
      validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'bucho',
            label: 'A',
            type: 'boolean',
            default: true,
            binds: { type: 'boolean', true: [], false: [] },
          },
          {
            key: 'bucho',
            label: 'B',
            type: 'boolean',
            default: false,
            binds: { type: 'boolean', true: [], false: [] },
          },
        ],
      }).ok,
    ).toBe(false);

    // Invalid number min/max/default
    expect(
      validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'target',
            label: 'Target',
            type: 'number',
            default: 100,
            min: 200,
            max: 100,
            binds: { type: 'number', paths: ['/match/targetPoints'] },
          },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'target',
            label: 'Target',
            type: 'number',
            default: 10,
            min: 20,
            max: 200,
            binds: { type: 'number', paths: ['/match/targetPoints'] },
          },
        ],
      }).ok,
    ).toBe(false);
  });

  it('exports v2 board, event, and simulation types', () => {
    const arm: Arm = 'up';
    const boardView: BoardView = {
      center: { pieceId: '6-6', flipped: false },
      spinner: true,
      arms: { left: [], right: [], up: [], down: [] },
      openEnds: [{ arm: 'left', value: 6, double: true }],
      endsSum: 12,
      lockedArms: ['up', 'down'],
    };
    const bonus: BonusEvent = {
      type: 'bonus',
      seat: 0,
      team: null,
      kind: 'win-with-double',
      points: 20,
      note: '6-6',
    };
    const report: SimulationReport = {
      games: 100,
      completed: 100,
      endedByTarget: 100,
      stuck: 0,
      invariantViolations: [],
      avgRounds: 4.5,
      avgSteps: 62.3,
      bonusCounts: { 'win-with-double': 12 },
      errors: [],
    };

    expect(arm).toBe('up');
    expect(boardView.spinner).toBe(true);
    expect(bonus.points).toBe(20);
    expect(report.stuck).toBe(0);
  });
});

describe('RuleSet v2 semantic & combination validation (GR1)', () => {
  it('enforces players.min <= players.max and PAIRS_REQUIRES_4_PLAYERS', () => {
    const base = makeFamiliaRuleSet();

    const minGtMax = validateRuleSet({
      ...base,
      players: { min: 4, max: 3, teamModes: ['individual'] },
    });
    expect(minGtMax.ok).toBe(false);
    if (!minGtMax.ok) {
      expect(minGtMax.errors.some((e) => e.code === 'PLAYERS_MIN_EXCEEDS_MAX')).toBe(true);
    }

    const pairsWith3 = validateRuleSet({
      ...base,
      players: { min: 2, max: 3, teamModes: ['individual', 'pairs'] },
    });
    expect(pairsWith3.ok).toBe(false);
    if (!pairsWith3.ok) {
      expect(pairsWith3.errors.some((e) => e.code === 'PAIRS_REQUIRES_4_PLAYERS')).toBe(true);
    }

    const pairsWith2 = validateRuleSet({
      ...base,
      players: { min: 2, max: 2, teamModes: ['pairs'] },
    });
    expect(pairsWith2.ok).toBe(false);
    if (!pairsWith2.ok) {
      expect(pairsWith2.errors.some((e) => e.code === 'PAIRS_REQUIRES_4_PLAYERS')).toBe(true);
    }

    const individualWith3 = validateRuleSet({
      ...base,
      players: { min: 2, max: 3, teamModes: ['individual'] },
    });
    expect(individualWith3.ok).toBe(true);
  });

  it('enforces boneyard >= 2 when drawEnabled is true and allows valid hand sizes', () => {
    const base = makeFamiliaRuleSet();

    const drawTooBig = validateRuleSet({
      ...base,
      players: { min: 2, max: 4, teamModes: ['individual'] },
      deal: { drawEnabled: true, handSize: { drawOff: 7, drawOn: 7 } },
    });
    expect(drawTooBig.ok).toBe(false);
    if (!drawTooBig.ok) {
      expect(drawTooBig.errors.some((e) => e.code === 'BONEYARD_TOO_SMALL')).toBe(true);
    }

    const drawValid = validateRuleSet({
      ...base,
      players: { min: 2, max: 4, teamModes: ['individual', 'pairs'] },
      deal: { drawEnabled: true, handSize: { drawOff: 7, drawOn: 5 } },
    });
    expect(drawValid.ok).toBe(true);

    const draw3Players7Tiles = validateRuleSet({
      ...base,
      players: { min: 2, max: 3, teamModes: ['individual'] },
      deal: { drawEnabled: true, handSize: { drawOff: 7, drawOn: 7 } },
    });
    expect(draw3Players7Tiles.ok).toBe(true);

    const drawOff4Players7Tiles = validateRuleSet({
      ...base,
      players: { min: 2, max: 4, teamModes: ['individual', 'pairs'] },
      deal: { drawEnabled: false, handSize: { drawOff: 7, drawOn: 7 } },
    });
    expect(drawOff4Players7Tiles.ok).toBe(true);
  });

  it('rejects disallowed option bind paths across boolean, enum, and number options', () => {
    const base = makeFamiliaRuleSet();
    const disallowedPaths = [
      '/schemaVersion',
      '/display/name',
      '/players/max',
      '/__proto__/x',
      '/bonuses/passChain/cancelOnBlock',
    ];

    for (const badPath of disallowedPaths) {
      const boolRes = validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'badBool',
            label: 'Bad Bool',
            type: 'boolean',
            default: false,
            binds: {
              type: 'boolean',
              true: [{ path: badPath, value: true }],
              false: [],
            },
          },
        ],
      });
      expect(boolRes.ok).toBe(false);
      if (!boolRes.ok) {
        expect(boolRes.errors.some((e) => e.code === 'DISALLOWED_OPTION_PATH')).toBe(true);
      }

      const enumRes = validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'badEnum',
            label: 'Bad Enum',
            type: 'enum',
            default: 'a',
            choices: [{ value: 'a', label: 'A' }],
            binds: {
              type: 'enum',
              byValue: { a: [{ path: badPath, value: 1 }] },
            },
          },
        ],
      });
      expect(enumRes.ok).toBe(false);
      if (!enumRes.ok) {
        expect(enumRes.errors.some((e) => e.code === 'DISALLOWED_OPTION_PATH')).toBe(true);
      }

      const numRes = validateRuleSet({
        ...base,
        roomOptions: [
          {
            key: 'badNum',
            label: 'Bad Num',
            type: 'number',
            default: 100,
            min: 50,
            max: 200,
            step: 50,
            binds: {
              type: 'number',
              paths: [badPath],
            },
          },
        ],
      });
      expect(numRes.ok).toBe(false);
      if (!numRes.ok) {
        expect(numRes.errors.some((e) => e.code === 'DISALLOWED_OPTION_PATH')).toBe(true);
      }
    }
  });

  it('requires every enum choice in binds.byValue and step-aligned number defaults', () => {
    const base = makeFamiliaRuleSet();

    const missingBindRes = validateRuleSet({
      ...base,
      roomOptions: [
        {
          key: 'meta',
          label: 'Meta',
          type: 'enum',
          default: '50',
          choices: [
            { value: '50', label: '50' },
            { value: '100', label: '100' },
          ],
          binds: {
            type: 'enum',
            byValue: {
              '50': [{ path: '/match/targetPoints', value: 50 }],
            },
          },
        },
      ],
    });
    expect(missingBindRes.ok).toBe(false);
    if (!missingBindRes.ok) {
      expect(missingBindRes.errors.some((e) => e.code === 'MISSING_OPTION_BIND')).toBe(true);
    }

    const unalignedDefaultRes = validateRuleSet({
      ...base,
      roomOptions: [
        {
          key: 'target',
          label: 'Target',
          type: 'number',
          default: 75,
          min: 50,
          max: 200,
          step: 50,
          binds: {
            type: 'number',
            paths: ['/match/targetPoints'],
          },
        },
      ],
    });
    expect(unalignedDefaultRes.ok).toBe(false);
    if (!unalignedDefaultRes.ok) {
      expect(unalignedDefaultRes.errors.some((e) => e.code === 'UNALIGNED_OPTION_DEFAULT')).toBe(true);
    }

    const emptyPathsRes = validateRuleSet({
      ...base,
      roomOptions: [
        {
          key: 'target',
          label: 'Target',
          type: 'number',
          default: 100,
          min: 50,
          max: 200,
          step: 50,
          binds: {
            type: 'number',
            paths: [],
          },
        },
      ],
    });
    expect(emptyPathsRes.ok).toBe(false);
  });
});
