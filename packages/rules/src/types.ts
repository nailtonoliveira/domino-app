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

/** Union of all rule engine error codes. */
export type RuleErrorCode = ConfigErrorCode | ActionErrorCode;

/** Structured domain error returned by config validation and action application. */
export type RuleError = {
  code: RuleErrorCode;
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
