export const PROTOCOL_VERSION = 2 as const;
export const SUPPORTED_RULES_VERSION = 2 as const;

export * from './pieces.js';
export * from './errors.js';
export * from './http.js';
export * from './ws.js';
export * from './admin.js';

export type {
  AidsConfig,
  Arm,
  BoardOpenEnd,
  BoardView,
  BonusEvent,
  BonusKind,
  GamePhase,
  PieceId,
  Pip,
  Placed,
  Placed as PlacedTile,
  RoundResult,
  RoundingMode,
  RuleErrorCodeV2,
  RuleValidationError,
  Score,
  Seat,
  SimulationReport,
  TeamMode,
} from '@domino/rules';

/** Team identifier (integer index or side key). */
export type TeamId = number;
