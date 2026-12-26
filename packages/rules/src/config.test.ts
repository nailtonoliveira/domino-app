import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AIDS_CONFIG,
  DEFAULT_GAME_CONFIG,
  PRESET_INDIVIDUAL,
  PRESET_INDIVIDUAL_COM_COMPRA,
  PRESET_PAIRS,
  TARGET_POINTS_OPTIONS,
  deriveHandSize,
  validateConfig,
} from './config.js';
import type { AidsConfig, GameConfig, HandSize, RuleErrorCode, TargetPoints } from './types.js';

describe('config & validation (A2)', () => {
  it('exposes defaults and presets matching contract §2 and §6', () => {
    expect(DEFAULT_AIDS_CONFIG).toEqual({
      highlightPlayable: true,
      turnAlert: true,
      showEnds: true,
      showBoneyardCount: true,
      showHandCounts: true,
      scoringHint: false,
      remainingCount: false,
      suggestBestMove: false,
    });

    expect(DEFAULT_GAME_CONFIG).toEqual(PRESET_INDIVIDUAL);
    expect(PRESET_INDIVIDUAL.teamMode).toBe('individual');
    expect(PRESET_INDIVIDUAL.handSize).toBe(7);
    expect(PRESET_INDIVIDUAL.drawEnabled).toBe(false);
    expect(PRESET_INDIVIDUAL.targetPoints).toBe(100);

    expect(PRESET_PAIRS.teamMode).toBe('pairs');
    expect(PRESET_PAIRS.handSize).toBe(7);
    expect(PRESET_PAIRS.drawEnabled).toBe(false);

    expect(PRESET_INDIVIDUAL_COM_COMPRA.teamMode).toBe('individual');
    expect(PRESET_INDIVIDUAL_COM_COMPRA.handSize).toBe(5);
    expect(PRESET_INDIVIDUAL_COM_COMPRA.drawEnabled).toBe(true);

    expect(deriveHandSize(true)).toBe(5);
    expect(deriveHandSize(false)).toBe(7);
  });

  type ValidationCase = {
    name: string;
    config: GameConfig;
    playerCount: number;
    expectedCodes: RuleErrorCode[];
  };

  const cases: ValidationCase[] = [
    {
      name: 'individual 2 players without draw',
      config: PRESET_INDIVIDUAL,
      playerCount: 2,
      expectedCodes: [],
    },
    {
      name: 'individual 3 players without draw',
      config: PRESET_INDIVIDUAL,
      playerCount: 3,
      expectedCodes: [],
    },
    {
      name: 'individual 4 players without draw',
      config: PRESET_INDIVIDUAL,
      playerCount: 4,
      expectedCodes: [],
    },
    {
      name: 'individual 0 players is out of range',
      config: PRESET_INDIVIDUAL,
      playerCount: 0,
      expectedCodes: ['PLAYERS_OUT_OF_RANGE'],
    },
    {
      name: 'individual 1 player is out of range',
      config: PRESET_INDIVIDUAL,
      playerCount: 1,
      expectedCodes: ['PLAYERS_OUT_OF_RANGE'],
    },
    {
      name: 'individual 5 players is out of range',
      config: PRESET_INDIVIDUAL,
      playerCount: 5,
      expectedCodes: ['PLAYERS_OUT_OF_RANGE'],
    },
    {
      name: 'negative player count is out of range',
      config: PRESET_INDIVIDUAL,
      playerCount: -2,
      expectedCodes: ['PLAYERS_OUT_OF_RANGE'],
    },
    {
      name: 'fractional player count is out of range',
      config: PRESET_INDIVIDUAL,
      playerCount: 2.5,
      expectedCodes: ['PLAYERS_OUT_OF_RANGE'],
    },
    {
      name: 'pairs with 1 player fails both range and pairs requirement',
      config: PRESET_PAIRS,
      playerCount: 1,
      expectedCodes: ['PLAYERS_OUT_OF_RANGE', 'PAIRS_REQUIRES_4_PLAYERS'],
    },
    {
      name: 'pairs with 2 players fails',
      config: PRESET_PAIRS,
      playerCount: 2,
      expectedCodes: ['PAIRS_REQUIRES_4_PLAYERS'],
    },
    {
      name: 'pairs with 3 players fails',
      config: PRESET_PAIRS,
      playerCount: 3,
      expectedCodes: ['PAIRS_REQUIRES_4_PLAYERS'],
    },
    {
      name: 'pairs with 4 players is valid',
      config: PRESET_PAIRS,
      playerCount: 4,
      expectedCodes: [],
    },
    {
      name: '4x7 with draw enabled fails BONEYARD_TOO_SMALL',
      config: { ...PRESET_INDIVIDUAL, drawEnabled: true, handSize: 7 },
      playerCount: 4,
      expectedCodes: ['BONEYARD_TOO_SMALL'],
    },
    {
      name: 'pairs 4x7 with draw enabled fails BONEYARD_TOO_SMALL',
      config: { ...PRESET_PAIRS, drawEnabled: true, handSize: 7 },
      playerCount: 4,
      expectedCodes: ['BONEYARD_TOO_SMALL'],
    },
    {
      name: '2x7 with draw enabled is valid (14 pieces in boneyard)',
      config: { ...PRESET_INDIVIDUAL, drawEnabled: true, handSize: 7 },
      playerCount: 2,
      expectedCodes: [],
    },
    {
      name: '3x7 with draw enabled is valid (7 pieces in boneyard)',
      config: { ...PRESET_INDIVIDUAL, drawEnabled: true, handSize: 7 },
      playerCount: 3,
      expectedCodes: [],
    },
    {
      name: '4x5 with draw enabled is valid (8 pieces in boneyard)',
      config: PRESET_INDIVIDUAL_COM_COMPRA,
      playerCount: 4,
      expectedCodes: [],
    },
    {
      name: 'pairs 4x5 with draw enabled is valid',
      config: { ...PRESET_PAIRS, drawEnabled: true, handSize: 5 },
      playerCount: 4,
      expectedCodes: [],
    },
    {
      name: '4x8 handSize exceeds deck size (HAND_TOO_BIG)',
      config: { ...PRESET_INDIVIDUAL, handSize: 8 as HandSize },
      playerCount: 4,
      expectedCodes: ['HAND_TOO_BIG'],
    },
  ];

  it.each(cases)('$name', ({ config, playerCount, expectedCodes }) => {
    const errors = validateConfig(config, playerCount);
    expect(errors.map((error) => error.code)).toEqual(expectedCodes);
    for (const error of errors) {
      expect(error.message.length).toBeGreaterThan(0);
    }
  });

  it.each<TargetPoints>([50, 100, 150, 200])(
    'accepts targetPoints=%i across valid configurations',
    (targetPoints) => {
      expect(TARGET_POINTS_OPTIONS).toContain(targetPoints);
      expect(validateConfig({ ...PRESET_INDIVIDUAL, targetPoints }, 2)).toEqual([]);
      expect(validateConfig({ ...PRESET_PAIRS, targetPoints }, 4)).toEqual([]);
    },
  );

  it.each<HandSize>([5, 7])('validates handSize=%i for 2 players with draw off/on', (handSize) => {
    expect(validateConfig({ ...PRESET_INDIVIDUAL, handSize, drawEnabled: false }, 2)).toEqual([]);
    expect(validateConfig({ ...PRESET_INDIVIDUAL, handSize, drawEnabled: true }, 2)).toEqual([]);
  });

  it('supports custom AidsConfig toggles without altering defaults', () => {
    const customAids: AidsConfig = {
      ...DEFAULT_AIDS_CONFIG,
      highlightPlayable: false,
      scoringHint: true,
      remainingCount: true,
      suggestBestMove: true,
    };
    const config: GameConfig = { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: customAids };

    expect(validateConfig(config, 4)).toEqual([]);
    expect(DEFAULT_AIDS_CONFIG.scoringHint).toBe(false);
    expect(DEFAULT_AIDS_CONFIG.highlightPlayable).toBe(true);
    expect(PRESET_INDIVIDUAL.aids).not.toBe(DEFAULT_AIDS_CONFIG);
  });
});
