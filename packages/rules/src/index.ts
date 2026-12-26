import type {
  Action,
  AidsConfig,
  ApplyActionResult,
  BoardState,
  GameConfig,
  GameState,
  LegalActions,
  PieceId,
  PlayerView,
  Rng,
  RuleError,
  Seat,
  StateTransition,
  SuggestedMove,
} from './types.js';

export const RULES_VERSION = 1 as const;

export * from './types.js';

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

export const PRESET_PAIRS: GameConfig = {
  ...PRESET_INDIVIDUAL,
  teamMode: 'pairs',
  aids: { ...DEFAULT_AIDS_CONFIG },
};

export const PRESET_INDIVIDUAL_COM_COMPRA: GameConfig = {
  ...PRESET_INDIVIDUAL,
  drawEnabled: true,
  handSize: 5,
  aids: { ...DEFAULT_AIDS_CONFIG },
};

export const DEFAULT_GAME_CONFIG: GameConfig = PRESET_INDIVIDUAL;

export function validateConfig(_config: GameConfig, _playerCount: number): RuleError[] {
  throw new Error('not implemented');
}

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
