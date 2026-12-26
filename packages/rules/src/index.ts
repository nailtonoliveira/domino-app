export const RULES_VERSION = 1 as const;

export * from './types.js';
export {
  ALL_PIECES,
  createDeck,
  isDouble,
  mulberry32,
  parsePiece,
  pieceId,
  pips,
  shuffle,
} from './pieces.js';
export {
  DEFAULT_AIDS_CONFIG,
  DEFAULT_GAME_CONFIG,
  PRESET_INDIVIDUAL,
  PRESET_INDIVIDUAL_COM_COMPRA,
  PRESET_PAIRS,
  TARGET_POINTS_OPTIONS,
  deriveHandSize,
  validateConfig,
} from './config.js';
export {
  emptyBoard,
  endValue,
  getBoardEnds,
  legalPlays,
  placePiece,
  type PlacePieceResult,
} from './board.js';
export {
  emptyBoardV2,
  getArmExposedPip,
  getEndsSum,
  getLockedArms,
  getOpenEnds,
  legalPlaysV2,
  placeOnBoardV2,
  toBoardView,
  type BoardStateV2,
  type LegalPlayV2,
  type PlaceOnBoardV2Result,
} from './board-v2.js';
export {
  handTotal,
  resolveBlocked,
  resolveDomino,
  roundToNearest5,
  scoreAfterPlay,
} from './scoring.js';
export {
  resolveBlockedV2,
  resolveDominoV2,
  roundScore,
  scorePlayV2,
} from './scoring-v2.js';
export {
  accumulateBonusTotals,
  getSideIndex,
  getTeamIndex,
  initialPassChainState,
  resolveBonusesOnPlay,
  resolvePassChainOnBlock,
  resolvePassChainOnPass,
  type BonusAward,
  type BonusStepResult,
  type PassChainState,
} from './bonuses.js';
export {
  applyAction,
  createGame,
  endGameByAbandon,
  getLegalActions,
  startNextRound,
} from './game.js';
export {
  applyActionV2,
  createGameV2,
  endGameByAbandonV2,
  getLegalActionsV2,
  startNextRoundV2,
  type ActionV2,
  type ApplyActionResultV2,
  type GameEventV2,
  type GameStateV2,
  type LegalActionsV2,
  type OpeningConstraint,
  type StateTransitionV2,
} from './game-v2.js';
export { projectView } from './view.js';
export {
  computeAidsV2,
  computeRemainingByNumberV2,
  projectViewV2,
  suggestBestMoveV2,
  type PlayablePieceV2,
  type PlayerViewAidsV2,
  type PlayerViewV2,
  type ScoringMoveV2,
  type SuggestedMoveV2,
} from './view-v2.js';
export { suggestBestMove } from './suggest.js';
export * from './ruleset/limits.js';
export {
  ArmSchema,
  BindSchema,
  PieceIdSchema,
  RoomOptionDefSchema,
  RoundingModeSchema,
  RuleSetSchema,
  validateRuleSet,
} from './ruleset/schema.js';
export { ALLOWED_OPTION_PATHS, isAllowedOptionPath } from './ruleset/paths.js';
export { applyOptions } from './ruleset/options.js';
export {
  PRESET_CINCO_PONTOS_FAMILIA,
  PRESET_CINCO_PONTOS_MVP,
  PRESET_MODE_IDS,
  PRESET_RULESETS,
  getPresetRuleSet,
  type PresetModeId,
} from './ruleset/presets.js';
export { describeRuleSet } from './ruleset/describe.js';
export { simulate, type SimulateOptions } from './simulate.js';
