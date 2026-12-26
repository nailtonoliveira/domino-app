import { emptyBoard, legalPlays, placePiece } from './board.js';
import { validateConfig } from './config.js';
import { ALL_PIECES, shuffle } from './pieces.js';
import { resolveBlocked, resolveDomino, scoreAfterPlay } from './scoring.js';
import { findFirstRoundStarter, findNextRoundStarter, nextTurnSeat } from './turn.js';
import type {
  Action,
  ApplyActionResult,
  GameConfig,
  GameEvent,
  GameState,
  LegalActions,
  PieceId,
  Rng,
  RuleError,
  Score,
  Seat,
  StateTransition,
} from './types.js';

const ALL_SEATS: readonly Seat[] = [0, 1, 2, 3];
const TEAM_A_SEATS: readonly Seat[] = [0, 2];
const TEAM_B_SEATS: readonly Seat[] = [1, 3];

function normalizeSeats(seatsPresent: readonly Seat[]): Seat[] {
  const unique = new Set<Seat>();
  for (const seat of seatsPresent) {
    if (seat !== 0 && seat !== 1 && seat !== 2 && seat !== 3) {
      throw new Error(`Invalid seat index: ${String(seat)}`);
    }
    if (unique.has(seat)) {
      throw new Error(`Duplicate seat index: ${seat}`);
    }
    unique.add(seat);
  }
  return [...unique].sort((a, b) => a - b);
}

function createInitialScores(seatsPresent: readonly Seat[], config: GameConfig): Score[] {
  if (config.teamMode === 'pairs') {
    return [
      { key: 'team-0', label: 'Dupla 0 & 2', seats: [...TEAM_A_SEATS], points: 0 },
      { key: 'team-1', label: 'Dupla 1 & 3', seats: [...TEAM_B_SEATS], points: 0 },
    ];
  }
  return seatsPresent.map((seat) => ({
    key: `seat-${seat}`,
    label: `P${seat + 1}`,
    seats: [seat],
    points: 0,
  }));
}

function dealHands(
  seatsPresent: readonly Seat[],
  handSize: number,
  rng?: Rng,
): { hands: Record<Seat, PieceId[]>; boneyard: PieceId[] } {
  const deck = shuffle(ALL_PIECES, rng);
  const hands: Record<Seat, PieceId[]> = { 0: [], 1: [], 2: [], 3: [] };

  let cursor = 0;
  for (const seat of seatsPresent) {
    hands[seat] = deck.slice(cursor, cursor + handSize);
    cursor += handSize;
  }

  return {
    hands,
    boneyard: deck.slice(cursor),
  };
}

function cloneHands(hands: Record<Seat, readonly PieceId[]>): Record<Seat, PieceId[]> {
  return {
    0: [...hands[0]],
    1: [...hands[1]],
    2: [...hands[2]],
    3: [...hands[3]],
  };
}

function addPointsForSeats(
  scores: readonly Score[],
  targetSeats: readonly Seat[],
  points: number,
): Score[] {
  return scores.map((entry) => {
    const matches = targetSeats.some((seat) => entry.seats.includes(seat));
    if (!matches) {
      return { ...entry, seats: [...entry.seats] };
    }
    return {
      ...entry,
      seats: [...entry.seats],
      points: entry.points + points,
    };
  });
}

function findTargetWinner(scores: readonly Score[], targetPoints: number): Score | undefined {
  return scores.find((entry) => entry.points >= targetPoints);
}

function teamIndexForSeat(state: GameState, seat: Seat): number | null {
  if (state.config.teamMode !== 'pairs') {
    return null;
  }
  return TEAM_A_SEATS.includes(seat) ? 0 : 1;
}

function isRound1OpeningTurn(state: GameState): boolean {
  return (
    state.round === 1 &&
    state.board.chain.length === 0 &&
    state.config.firstRoundStarter === 'highest-double'
  );
}

function errorResult(code: RuleError['code'], message: string): ApplyActionResult {
  return { error: { code, message } };
}

/**
 * Creates a new match state, validates config, shuffles and deals hands,
 * and determines the Round 1 starter.
 */
export function createGame(
  seatsPresent: readonly Seat[],
  config: GameConfig,
  rng?: Rng,
): GameState {
  const orderedSeats = normalizeSeats(seatsPresent);
  const configErrors = validateConfig(config, orderedSeats.length);
  if (configErrors.length > 0) {
    const summary = configErrors.map((err) => `${err.code}: ${err.message}`).join('; ');
    throw new Error(`Invalid game config: ${summary}`);
  }

  const { hands, boneyard } = dealHands(orderedSeats, config.handSize, rng);
  const { starterSeat } = findFirstRoundStarter(hands, orderedSeats);

  return {
    schemaVersion: 1,
    seq: 0,
    phase: 'playing',
    round: 1,
    config: {
      ...config,
      aids: { ...config.aids },
    },
    seatsPresent: orderedSeats,
    starterSeat,
    turnSeat: starterSeat,
    hands,
    boneyard,
    board: emptyBoard(),
    scores: createInitialScores(orderedSeats, config),
    consecutivePasses: 0,
  };
}

/** Computes all legal actions (`plays`, `canDraw`, `canPass`) for `seat` in the current state. */
export function getLegalActions(state: GameState, seat: Seat): LegalActions {
  if (state.phase !== 'playing' || state.turnSeat !== seat) {
    return { plays: [], canDraw: false, canPass: false };
  }

  const hand = state.hands[seat] ?? [];
  if (isRound1OpeningTurn(state)) {
    const { pieceId: requiredPiece } = findFirstRoundStarter(state.hands, state.seatsPresent);
    if (requiredPiece && hand.includes(requiredPiece)) {
      return {
        plays: [{ pieceId: requiredPiece, side: 'left' }],
        canDraw: false,
        canPass: false,
      };
    }
  }

  const plays = legalPlays(hand, state.board);
  if (plays.length > 0) {
    return { plays, canDraw: false, canPass: false };
  }

  if (state.config.drawEnabled && state.boneyard.length > 0) {
    return { plays: [], canDraw: true, canPass: false };
  }

  return { plays: [], canDraw: false, canPass: true };
}

function handlePlayAction(
  state: GameState,
  action: Extract<Action, { type: 'play' }>,
): ApplyActionResult {
  const seat = action.seat;
  const hand = state.hands[seat];
  const pieceIndex = hand.indexOf(action.pieceId);
  if (pieceIndex === -1) {
    return errorResult(
      'PIECE_NOT_IN_HAND',
      `Piece ${action.pieceId} is not in seat ${seat}'s hand.`,
    );
  }

  if (isRound1OpeningTurn(state)) {
    const { pieceId: requiredPiece } = findFirstRoundStarter(state.hands, state.seatsPresent);
    if (requiredPiece && action.pieceId !== requiredPiece) {
      return errorResult(
        'ILLEGAL_MOVE',
        `Round 1 must open with ${requiredPiece}.`,
      );
    }
  }

  const placed = placePiece(state.board, action.pieceId, action.side);
  if (!placed.ok) {
    return { error: placed.error };
  }

  const newHands = cloneHands(state.hands);
  newHands[seat].splice(pieceIndex, 1);

  const newBoard = placed.board;
  const nextSeq = state.seq + 1;
  const events: GameEvent[] = [
    { type: 'played', seat, pieceId: action.pieceId, side: action.side },
  ];

  let newScores = state.scores.map((s) => ({ ...s, seats: [...s.seats] }));
  const immediatePoints = scoreAfterPlay(newBoard);
  if (immediatePoints > 0 && newBoard.ends) {
    newScores = addPointsForSeats(newScores, [seat], immediatePoints);
    events.push({
      type: 'scored',
      seat,
      team: teamIndexForSeat(state, seat),
      points: immediatePoints,
      ends: [newBoard.ends[0], newBoard.ends[1]],
    });

    const targetWinner = findTargetWinner(newScores, state.config.targetPoints);
    if (targetWinner) {
      const winners = [...targetWinner.seats];
      events.push({
        type: 'game-ended',
        winners,
        finalScores: newScores,
        reason: 'target',
      });
      return {
        state: {
          ...state,
          seq: nextSeq,
          phase: 'game-over',
          turnSeat: null,
          hands: newHands,
          board: newBoard,
          scores: newScores,
          consecutivePasses: 0,
          winners,
          endReason: 'target',
        },
        events,
      };
    }
  }

  if (newHands[seat].length === 0) {
    const result = resolveDomino(newHands, seat, state.config.teamMode, state.seatsPresent);
    if (result.pointsAwarded > 0) {
      newScores = addPointsForSeats(newScores, result.winnerSeats, result.pointsAwarded);
    }
    events.push({ type: 'round-ended', result });

    const targetWinner = findTargetWinner(newScores, state.config.targetPoints);
    if (targetWinner) {
      const winners = [...targetWinner.seats];
      events.push({
        type: 'game-ended',
        winners,
        finalScores: newScores,
        reason: 'target',
      });
      return {
        state: {
          ...state,
          seq: nextSeq,
          phase: 'game-over',
          turnSeat: null,
          hands: newHands,
          board: newBoard,
          scores: newScores,
          consecutivePasses: 0,
          lastResult: result,
          winners,
          endReason: 'target',
        },
        events,
      };
    }

    return {
      state: {
        ...state,
        seq: nextSeq,
        phase: 'round-over',
        turnSeat: null,
        hands: newHands,
        board: newBoard,
        scores: newScores,
        consecutivePasses: 0,
        lastResult: result,
      },
      events,
    };
  }

  return {
    state: {
      ...state,
      seq: nextSeq,
      turnSeat: nextTurnSeat(state.seatsPresent, seat),
      hands: newHands,
      board: newBoard,
      scores: newScores,
      consecutivePasses: 0,
    },
    events,
  };
}

function handleDrawAction(
  state: GameState,
  action: Extract<Action, { type: 'draw' }>,
): ApplyActionResult {
  const seat = action.seat;
  const plays = legalPlays(state.hands[seat], state.board);
  if (plays.length > 0) {
    return errorResult('MUST_PLAY', 'Cannot draw when a legal play is available.');
  }
  if (!state.config.drawEnabled || state.boneyard.length === 0) {
    return errorResult(
      'CANNOT_DRAW',
      state.config.drawEnabled ? 'Boneyard is empty.' : 'Drawing is disabled in this game.',
    );
  }

  const drawnPiece = state.boneyard[0] as PieceId;
  const newHands = cloneHands(state.hands);
  newHands[seat].push(drawnPiece);

  return {
    state: {
      ...state,
      seq: state.seq + 1,
      hands: newHands,
      boneyard: state.boneyard.slice(1),
      consecutivePasses: 0,
    },
    events: [{ type: 'drew', seat }],
  };
}

function handlePassAction(
  state: GameState,
  action: Extract<Action, { type: 'pass' }>,
): ApplyActionResult {
  const seat = action.seat;
  const plays = legalPlays(state.hands[seat], state.board);
  if (plays.length > 0) {
    return errorResult('MUST_PLAY', 'Cannot pass when a legal play is available.');
  }
  if (state.config.drawEnabled && state.boneyard.length > 0) {
    return errorResult('MUST_DRAW', 'Must draw from boneyard before passing.');
  }

  const nextSeq = state.seq + 1;
  const consecutivePasses = state.consecutivePasses + 1;
  const events: GameEvent[] = [{ type: 'passed', seat }];

  if (consecutivePasses >= state.seatsPresent.length) {
    const result = resolveBlocked(state.hands, state.config.teamMode, state.seatsPresent);
    let newScores = state.scores.map((s) => ({ ...s, seats: [...s.seats] }));
    if (result.kind === 'blocked' && result.pointsAwarded > 0) {
      newScores = addPointsForSeats(newScores, result.winnerSeats, result.pointsAwarded);
    }
    events.push({ type: 'round-ended', result });

    const targetWinner = findTargetWinner(newScores, state.config.targetPoints);
    if (targetWinner) {
      const winners = [...targetWinner.seats];
      events.push({
        type: 'game-ended',
        winners,
        finalScores: newScores,
        reason: 'target',
      });
      return {
        state: {
          ...state,
          seq: nextSeq,
          phase: 'game-over',
          turnSeat: null,
          scores: newScores,
          consecutivePasses,
          lastResult: result,
          winners,
          endReason: 'target',
        },
        events,
      };
    }

    return {
      state: {
        ...state,
        seq: nextSeq,
        phase: 'round-over',
        turnSeat: null,
        scores: newScores,
        consecutivePasses,
        lastResult: result,
      },
      events,
    };
  }

  return {
    state: {
      ...state,
      seq: nextSeq,
      turnSeat: nextTurnSeat(state.seatsPresent, seat),
      consecutivePasses,
    },
    events,
  };
}

/** Purely validates and applies a player action (`play`, `draw`, or `pass`). */
export function applyAction(state: GameState, action: Action): ApplyActionResult {
  if (state.phase === 'game-over') {
    return errorResult('GAME_OVER', 'Game is already over.');
  }
  if (state.phase === 'round-over') {
    return errorResult('ROUND_OVER', 'Round is already over.');
  }
  if (!state.seatsPresent.includes(action.seat) || state.turnSeat !== action.seat) {
    return errorResult('NOT_YOUR_TURN', `It is not seat ${action.seat}'s turn.`);
  }

  switch (action.type) {
    case 'play':
      return handlePlayAction(state, action);
    case 'draw':
      return handleDrawAction(state, action);
    case 'pass':
      return handlePassAction(state, action);
  }
}

/** Starts the next round after `'round-over'`, preserving accumulated scores. */
export function startNextRound(state: GameState, rng?: Rng): StateTransition {
  if (state.phase !== 'round-over') {
    throw new Error(`Cannot start next round when phase is '${state.phase}'.`);
  }

  const starterSeat = findNextRoundStarter(state);
  const { hands, boneyard } = dealHands(state.seatsPresent, state.config.handSize, rng);
  const round = state.round + 1;

  const nextState: GameState = {
    schemaVersion: 1,
    seq: state.seq + 1,
    phase: 'playing',
    round,
    config: {
      ...state.config,
      aids: { ...state.config.aids },
    },
    seatsPresent: [...state.seatsPresent],
    starterSeat,
    turnSeat: starterSeat,
    hands,
    boneyard,
    board: emptyBoard(),
    scores: state.scores.map((s) => ({ ...s, seats: [...s.seats] })),
    consecutivePasses: 0,
  };

  return {
    state: nextState,
    events: [{ type: 'round-started', round, starterSeat }],
  };
}

/** Ends the match due to a player abandoning / timing out on reconnect. */
export function endGameByAbandon(state: GameState, absentSeat: Seat): StateTransition {
  if (state.phase === 'game-over') {
    throw new Error('Cannot abandon a game that is already over.');
  }
  if (!ALL_SEATS.includes(absentSeat) || !state.seatsPresent.includes(absentSeat)) {
    throw new Error(`Seat ${absentSeat} is not present in this game.`);
  }

  let winners: Seat[] = [];
  if (state.config.teamMode === 'pairs') {
    winners = TEAM_A_SEATS.includes(absentSeat) ? [...TEAM_B_SEATS] : [...TEAM_A_SEATS];
  } else {
    const remaining = state.seatsPresent.filter((seat) => seat !== absentSeat);
    winners = remaining.length === 1 ? remaining : [];
  }

  const finalScores = state.scores.map((s) => ({ ...s, seats: [...s.seats] }));

  const nextState: GameState = {
    ...state,
    seq: state.seq + 1,
    phase: 'game-over',
    turnSeat: null,
    scores: finalScores,
    winners,
    endReason: 'abandoned',
    abandonedBy: absentSeat,
  };

  return {
    state: nextState,
    events: [
      {
        type: 'game-ended',
        winners,
        finalScores,
        reason: 'abandoned',
      },
    ],
  };
}
