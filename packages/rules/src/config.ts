import type { AidsConfig, GameConfig, HandSize, RuleError, TargetPoints } from './types.js';

const TOTAL_PIECES = 28;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;
const MIN_BONEYARD_WITH_DRAW = 2;

/** Supported match target point thresholds. */
export const TARGET_POINTS_OPTIONS: readonly TargetPoints[] = Object.freeze([50, 100, 150, 200]);

/** Default player assistance toggles (comfort aids on, advantage aids off). */
export const DEFAULT_AIDS_CONFIG: AidsConfig = {
  highlightPlayable: true,
  turnAlert: true,
  showEnds: true,
  showBoneyardCount: true,
  showHandCounts: true,
  scoringHint: false,
  remainingCount: false,
  suggestBestMove: false,
};

/** Default individual mode preset (2-4 players, 7 pieces, no draw). */
export const PRESET_INDIVIDUAL: GameConfig = {
  schemaVersion: 1,
  modeId: 'cinco-pontos',
  teamMode: 'individual',
  targetPoints: 100,
  handSize: 7,
  drawEnabled: false,
  firstRoundStarter: 'highest-double',
  nextRoundStarter: 'last-round-winner',
  turnTimerSeconds: null,
  spinner: false,
  aids: { ...DEFAULT_AIDS_CONFIG },
};

/** Pairs mode preset (4 players in 2v2 teams, 7 pieces, no draw). */
export const PRESET_PAIRS: GameConfig = {
  ...PRESET_INDIVIDUAL,
  teamMode: 'pairs',
  aids: { ...DEFAULT_AIDS_CONFIG },
};

/** Individual mode preset with boneyard draw enabled (5 pieces per hand). */
export const PRESET_INDIVIDUAL_COM_COMPRA: GameConfig = {
  ...PRESET_INDIVIDUAL,
  drawEnabled: true,
  handSize: 5,
  aids: { ...DEFAULT_AIDS_CONFIG },
};

/** Default room configuration. */
export const DEFAULT_GAME_CONFIG: GameConfig = PRESET_INDIVIDUAL;

/** Derives the standard starting hand size from whether drawing is enabled. */
export function deriveHandSize(drawEnabled: boolean): HandSize {
  return drawEnabled ? 5 : 7;
}

/** Validates room game configuration against the active player count. */
export function validateConfig(config: GameConfig, playerCount: number): RuleError[] {
  const errors: RuleError[] = [];

  const validPlayerCount =
    Number.isInteger(playerCount) && playerCount >= MIN_PLAYERS && playerCount <= MAX_PLAYERS;

  if (!validPlayerCount) {
    errors.push({
      code: 'PLAYERS_OUT_OF_RANGE',
      message: `Player count must be an integer between ${MIN_PLAYERS} and ${MAX_PLAYERS}.`,
    });
  }

  if (config.teamMode === 'pairs' && playerCount !== 4) {
    errors.push({
      code: 'PAIRS_REQUIRES_4_PLAYERS',
      message: 'Pairs mode requires exactly 4 players.',
    });
  }

  if (validPlayerCount) {
    const dealtPieces = playerCount * config.handSize;
    if (dealtPieces > TOTAL_PIECES) {
      errors.push({
        code: 'HAND_TOO_BIG',
        message: `Total dealt pieces (${dealtPieces}) exceeds deck size (${TOTAL_PIECES}).`,
      });
    } else if (config.drawEnabled && TOTAL_PIECES - dealtPieces < MIN_BONEYARD_WITH_DRAW) {
      errors.push({
        code: 'BONEYARD_TOO_SMALL',
        message: `Drawing requires at least ${MIN_BONEYARD_WITH_DRAW} pieces in the boneyard.`,
      });
    }
  }

  return errors;
}
