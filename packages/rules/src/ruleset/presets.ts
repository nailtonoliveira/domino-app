import type { RoomOptionDef, RuleSet } from '../types.js';

/** Canonical seeded game mode identifiers. */
export const PRESET_MODE_IDS = ['cinco-pontos-familia', 'cinco-pontos-mvp'] as const;

/** Union of seeded preset mode identifiers. */
export type PresetModeId = (typeof PRESET_MODE_IDS)[number];

function createCompraOption(): RoomOptionDef {
  return {
    key: 'compra',
    label: 'Compra de pedras',
    type: 'boolean',
    default: false,
    binds: {
      type: 'boolean',
      true: [{ path: '/deal/drawEnabled', value: true }],
      false: [{ path: '/deal/drawEnabled', value: false }],
    },
  };
}

function createMetaOption(): RoomOptionDef {
  return {
    key: 'meta',
    label: 'Meta de pontos',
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
  };
}

/**
 * Default family table preset (`cinco-pontos-familia`) matching contract §9.
 * Features optional 4-arm spinner ("bucho"), pass chain & double-win bonuses, and end-of-round match check.
 */
export const PRESET_CINCO_PONTOS_FAMILIA: RuleSet = {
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
    firstRound: { kind: 'forced-piece', piece: '6-6', ifNoHolder: 'redeal' },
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
      label: 'Bucho (4 pontas)',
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
            value: { kind: 'highest-double-then-highest-piece', mustPlayOpeningPiece: true },
          },
        ],
      },
    },
    createCompraOption(),
    createMetaOption(),
  ],
  display: {
    name: 'Cinco Pontos (Família)',
    description:
      'Modo da mesa em família com bucho opcional, bônus de passe e batida com carro.',
  },
};

/**
 * Classic MVP preset (`cinco-pontos-mvp`) matching contract §9.
 * No spinner, no bonuses, first-stuck-player block detection, and immediate match termination.
 */
export const PRESET_CINCO_PONTOS_MVP: RuleSet = {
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
    firstRound: { kind: 'highest-double-then-highest-piece', mustPlayOpeningPiece: false },
    nextRoundsAfterDomino: 'winner-lowest-hand',
    nextRoundsAfterBlocked: 'next-after-previous-opener',
  },
  spinner: {
    enabled: false,
    trigger: 'first-round-opening',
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
  roomOptions: [createCompraOption(), createMetaOption()],
  display: {
    name: 'Cinco Pontos (Clássico)',
    description:
      'Modo clássico sem bucho e sem bônus de passe, com trava no primeiro jogador sem jogada.',
  },
};

/** Lookup table mapping each seeded preset mode ID to its RuleSet definition. */
export const PRESET_RULESETS: Record<PresetModeId, RuleSet> = {
  'cinco-pontos-familia': PRESET_CINCO_PONTOS_FAMILIA,
  'cinco-pontos-mvp': PRESET_CINCO_PONTOS_MVP,
};

/** Returns a deep clone of a seeded preset RuleSet so callers cannot mutate shared constants. */
export function getPresetRuleSet(modeId: PresetModeId): RuleSet {
  return structuredClone(PRESET_RULESETS[modeId]);
}
