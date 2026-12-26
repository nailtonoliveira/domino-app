import type {
  Action,
  ApplyActionResult,
  BoardState,
  GameConfig,
  GameState,
  LegalActions,
  PieceId,
  PlayerView,
  Rng,
  Seat,
  StateTransition,
  SuggestedMove,
} from './types.js';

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
  handTotal,
  resolveBlocked,
  resolveDomino,
  roundToNearest5,
  scoreAfterPlay,
} from './scoring.js';

export function createGame(
  _seatsPresent: Seat[],
  _config: GameConfig,
  _rng?: Rng,
): GameState {
  throw new Error('not implemented');
}

export function applyAction(_state: GameState, _action: Action): ApplyActionResult {
  throw new Error('not implemented');
}

export function startNextRound(_state: GameState, _rng?: Rng): StateTransition {
  throw new Error('not implemented');
}

export function getLegalActions(_state: GameState, _seat: Seat): LegalActions {
  throw new Error('not implemented');
}

export function projectView(_state: GameState, _seat: Seat): PlayerView {
  throw new Error('not implemented');
}

export function endGameByAbandon(_state: GameState, _absentSeat: Seat): StateTransition {
  throw new Error('not implemented');
}

export function suggestBestMove(_hand: PieceId[], _board: BoardState): SuggestedMove | null {
  throw new Error('not implemented');
}
