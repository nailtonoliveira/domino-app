/** Pip value on one half of a domino piece (0 to 6). */
export type Pip = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Player seat index (up to 4 seats). */
export type Seat = 0 | 1 | 2 | 3;

/** Canonical piece identifier in "a-b" format (0 <= a <= b <= 6). */
export type PieceId = `${Pip}-${Pip}`;

/** Open end of the domino line where a piece can be placed. */
export type Side = 'left' | 'right';

/** Placement side recorded on the board chain ('start' for the first piece). */
export type PlacementSide = 'start' | Side;

/** Deterministic or injectable PRNG returning a float in [0, 1). */
export type Rng = () => number;

/** Game format: individual free-for-all or 2v2 pairs (0&2 vs 1&3). */
export type TeamMode = 'individual' | 'pairs';

/** Target score to win a match. */
export type TargetPoints = 50 | 100 | 150 | 200;

/** Starting hand size per player (5 with boneyard draw, 7 without). */
export type HandSize = 5 | 7;

/** Room-level player assistance toggles. */
export type AidsConfig = {
  // Comfort group (default true)
  highlightPlayable: boolean;
  turnAlert: boolean;
  showEnds: boolean;
  showBoneyardCount: boolean;
  showHandCounts: boolean;
  // Advantage group (default false)
  scoringHint: boolean;
  remainingCount: boolean;
  suggestBestMove: boolean;
};

/** Room and rules configuration for a "Cinco Pontos" match. */
export type GameConfig = {
  schemaVersion: 1;
  modeId: 'cinco-pontos';
  teamMode: TeamMode;
  targetPoints: TargetPoints;
  handSize: HandSize;
  drawEnabled: boolean;
  firstRoundStarter: 'highest-double';
  nextRoundStarter: 'last-round-winner';
  turnTimerSeconds: null;
  spinner: false;
  aids: AidsConfig;
};

/** Error codes produced by `validateConfig`. */
export type ConfigErrorCode =
  | 'PAIRS_REQUIRES_4_PLAYERS'
  | 'PLAYERS_OUT_OF_RANGE'
  | 'HAND_TOO_BIG'
  | 'BONEYARD_TOO_SMALL';

/** Error codes produced by `applyAction` / round transitions. */
export type ActionErrorCode =
  | 'NOT_YOUR_TURN'
  | 'PIECE_NOT_IN_HAND'
  | 'ILLEGAL_MOVE'
  | 'ILLEGAL_SIDE'
  | 'MUST_PLAY'
  | 'MUST_DRAW'
  | 'CANNOT_DRAW'
  | 'ROUND_OVER'
  | 'GAME_OVER';

/** Error codes introduced in RuleSet v2 / modes / rooms API. */
export type RuleV2ErrorCode =
  | 'ARM_LOCKED'
  | 'ILLEGAL_ARM'
  | 'INVALID_OPTIONS'
  | 'MODE_NOT_FOUND'
  | 'LEGACY_GAME_UNSUPPORTED';

/** Union of v1 rule engine error codes (backwards-compatible with protocol v1 until GP1). */
export type RuleErrorCode = ConfigErrorCode | ActionErrorCode;

/** Union of all v2 rule engine error codes. */
export type RuleErrorCodeV2 = RuleErrorCode | RuleV2ErrorCode;

/** Structured domain error returned by config validation and action application. */
export type RuleError = {
  code: RuleErrorCode;
  message: string;
};

/** Structured domain error returned by v2 rule engine operations. */
export type RuleErrorV2 = {
  code: RuleErrorCodeV2;
  message: string;
};

/** Open ends `[left, right]` of a non-empty domino line. */
export type BoardEnds = [number, number];

/** A piece placed on the board with its logical orientation. */
export type PlacedPiece = {
  pieceId: PieceId;
  flipped: boolean;
  side: PlacementSide;
};

/** Straight-line board state (no spinner in MVP). */
export type BoardState = {
  chain: PlacedPiece[];
  ends: BoardEnds | null;
};

/** A single legal play option (piece + side). */
export type LegalPlay = {
  pieceId: PieceId;
  side: Side;
};

/** Full set of legal actions available to a seat. */
export type LegalActions = {
  plays: LegalPlay[];
  canDraw: boolean;
  canPass: boolean;
};

/** Playable piece summary used by `aids.playable` in `PlayerView`. */
export type PlayablePiece = {
  pieceId: PieceId;
  sides: Side[];
};

/** A legal move that yields immediate Five Points (`points > 0`). */
export type ScoringMove = {
  pieceId: PieceId;
  side: Side;
  points: number;
};

/** Deterministic best-move suggestion returned by `suggestBestMove`. */
export type SuggestedMove = {
  pieceId: PieceId;
  side: Side;
};

/** Score entry per player (individual) or per team (pairs). */
export type Score = {
  key: string;
  label: string;
  seats: Seat[];
  points: number;
};

/** Outcome summary of a completed round. */
export type RoundResult = {
  kind: 'domino' | 'blocked' | 'blocked-tie';
  winnerSeats: Seat[];
  pointsAwarded: number;
  handTotals: Record<Seat, number>;
  bonusTotals?: Record<number, number>;
  hadBucho?: boolean;
};

/** Bonus categories awarded by v2 rulesets. */
export type BonusKind = 'win-with-double' | 'pass' | 'all-others-pass';

/** Domain event emitted when a bonus is awarded. */
export type BonusEvent = {
  type: 'bonus';
  seat: Seat;
  team: number | null;
  kind: BonusKind;
  points: number;
  note?: string;
};

/** Player action dispatched to the rules engine. */
export type Action =
  | { type: 'play'; seat: Seat; pieceId: PieceId; side: Side }
  | { type: 'draw'; seat: Seat }
  | { type: 'pass'; seat: Seat };

/** Domain events emitted by `applyAction`, `startNextRound`, and `endGameByAbandon`. */
export type GameEvent =
  | { type: 'round-started'; round: number; starterSeat: Seat }
  | { type: 'played'; seat: Seat; pieceId: PieceId; side: Side }
  | { type: 'drew'; seat: Seat }
  | { type: 'passed'; seat: Seat }
  | { type: 'scored'; seat: Seat; team: number | null; points: number; ends: [number, number] }
  | BonusEvent
  | { type: 'round-ended'; result: RoundResult }
  | { type: 'game-ended'; winners: Seat[]; finalScores: Score[]; reason: 'target' | 'abandoned' };

/** Current lifecycle phase of a match. */
export type GamePhase = 'playing' | 'round-over' | 'game-over';

/** Pure JSON-serializable state of a match. */
export type GameState = {
  schemaVersion: 1;
  seq: number;
  phase: GamePhase;
  round: number;
  config: GameConfig;
  seatsPresent: Seat[];
  starterSeat: Seat;
  turnSeat: Seat | null;
  hands: Record<Seat, PieceId[]>;
  boneyard: PieceId[];
  board: BoardState;
  scores: Score[];
  consecutivePasses: number;
  lastResult?: RoundResult;
  winners?: Seat[];
  endReason?: 'target' | 'abandoned';
  abandonedBy?: Seat;
};

/** Optional aid payloads included in `PlayerView` only when enabled in `AidsConfig`. */
export type PlayerViewAids = Partial<{
  playable: PlayablePiece[];
  ends: BoardEnds | null;
  boneyardCount: number;
  handCounts: Record<Seat, number>;
  scoringMoves: ScoringMove[];
  remainingByNumber: number[];
  suggested: SuggestedMove;
}>;

/** Filtered per-player projection with no opponent hands or boneyard contents. */
export type PlayerView = {
  seq: number;
  phase: GamePhase;
  round: number;
  mySeat: Seat;
  turnSeat: Seat | null;
  myHand: PieceId[];
  board: BoardState;
  handCounts: Record<Seat, number>;
  boneyardCount: number;
  scores: Score[];
  targetPoints: number;
  lastResult?: RoundResult;
  finalHands?: Record<Seat, PieceId[]>;
  aids: PlayerViewAids;
  canDraw: boolean;
  canPass: boolean;
};

/** Result of a state transition that cannot fail with a `RuleError`. */
export type StateTransition = {
  state: GameState;
  events: GameEvent[];
};

/** Result of applying a player action. */
export type ApplyActionResult = StateTransition | { error: RuleError };

// ---------------------------------------------------------------------------
// RuleSet v2 & Multi-Arm Board Types (GR0)
// ---------------------------------------------------------------------------

/** Board arm direction (including spinner lateral arms `up` and `down`). */
export type Arm = 'left' | 'right' | 'up' | 'down';

/** Rounding mode applied at round end. */
export type RoundingMode = 'none' | 'down' | 'nearest' | 'up';

/** JSON Pointer binding assigning a value to a RuleSet path when a room option is active. */
export type Bind = {
  path: string;
  value: unknown;
};

/** Selectable choice for an `enum` room option. */
export type RoomOptionChoice = {
  value: string;
  label: string;
};

/** Boolean room option definition. */
export type BooleanRoomOptionDef = {
  key: string;
  label: string;
  help?: string;
  type: 'boolean';
  default: boolean;
  binds: { type: 'boolean'; true: Bind[]; false: Bind[] };
};

/** Enum room option definition. */
export type EnumRoomOptionDef = {
  key: string;
  label: string;
  help?: string;
  type: 'enum';
  default: string;
  choices: RoomOptionChoice[];
  binds: { type: 'enum'; byValue: Record<string, Bind[]> };
};

/** Numeric room option definition. */
export type NumberRoomOptionDef = {
  key: string;
  label: string;
  help?: string;
  type: 'number';
  default: number;
  min?: number;
  max?: number;
  step?: number;
  binds: { type: 'number'; paths: string[] };
};

/** Room-level configurable option exposed by a game mode. */
export type RoomOptionDef = BooleanRoomOptionDef | EnumRoomOptionDef | NumberRoomOptionDef;

/** Opening rule for the first round of a v2 match. */
export type FirstRoundOpeningRule =
  | {
      kind: 'forced-piece';
      piece: PieceId;
      ifNoHolder: 'redeal' | 'highest-double-then-highest-piece';
    }
  | {
      kind: 'highest-double-then-highest-piece';
      mustPlayOpeningPiece: boolean;
    };

/** Declarative dynamic ruleset (v2) stored per game mode version. */
export type RuleSet = {
  schemaVersion: 2;
  players: {
    min: number;
    max: number;
    teamModes: TeamMode[];
  };
  deal: {
    drawEnabled: boolean;
    handSize: { drawOff: number; drawOn: number };
  };
  opening: {
    firstRound: FirstRoundOpeningRule;
    nextRoundsAfterDomino:
      | 'round-winner-any-double'
      | 'winner-lowest-hand'
      | 'last-winner'
      | 'next-after-previous-opener';
    nextRoundsAfterBlocked:
      | 'reset-to-first-round'
      | 'winner-lowest-hand'
      | 'next-after-previous-opener'
      | 'same-opener';
  };
  spinner: {
    enabled: boolean;
    trigger: 'first-round-opening' | 'any-opening-double' | 'first-double-played';
    arms: 2 | 4;
    sideArmsUnlock: 'immediately' | 'after-both-main-arms-played';
    emptySideArmsCount: false;
  };
  playScoring: {
    enabled: boolean;
    sumMultipleOf: number;
    pointsMode: 'sum' | 'sum-divided';
    doubleTipCountsBoth: true;
  };
  roundEnd: {
    rounding: { mode: RoundingMode; multiple: number };
    domino: { gets: 'opponents-hands' };
    blocked: {
      detection: 'no-player-can-play' | 'first-stuck-player';
      winner: 'lowest-hand-total' | 'none';
      formula: 'others-total' | 'others-minus-own';
      tieNobodyScores: true;
      minPoints: number;
    };
  };
  bonuses: {
    winWithDouble: { enabled: boolean; points: number };
    passChain: { enabled: boolean; points: number; cancelOnBlock: boolean };
    allOthersPass: {
      enabled: boolean;
      points: number;
      stacking: 'replace-pass-bonus' | 'add';
      cancelOnBlock: boolean;
    };
  };
  match: {
    targetPoints: number;
    endsAtOnce: boolean;
  };
  roomOptions: RoomOptionDef[];
  display: {
    name: string;
    description: string;
  };
};

/** Piece placed on an arm of a v2 board. */
export type Placed = {
  pieceId: PieceId;
  flipped: boolean;
};

/** Open end descriptor on a v2 board. */
export type BoardOpenEnd = {
  arm: Arm;
  value: number;
  double: boolean;
};

/** Multi-arm board projection sent in `PlayerView` (v2). */
export type BoardView = {
  center: Placed | null;
  spinner: boolean;
  arms: Record<Arm, Placed[]>;
  openEnds: BoardOpenEnd[];
  endsSum: number | null;
  lockedArms: Arm[];
};

/** Structured field-level error returned by `validateRuleSet` / `applyOptions`. */
export type RuleValidationError = {
  path: string;
  code: string;
  message: string;
};

/** Result returned by `validateRuleSet` and `applyOptions`. */
export type ValidationResult =
  | { ok: true; ruleSet: RuleSet }
  | { ok: false; errors: RuleValidationError[] };

/** Summary report produced by `simulate()`. */
export type SimulationReport = {
  games: number;
  completed: number;
  endedByTarget: number;
  stuck: number;
  invariantViolations: string[];
  avgRounds: number;
  avgSteps: number;
  bonusCounts: Record<string, number>;
  errors: { code: string; count: number }[];
};
