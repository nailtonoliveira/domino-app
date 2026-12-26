import {
  emptyBoardV2,
  getEndsSum,
  getOpenEnds,
  legalPlaysV2,
  placeOnBoardV2,
  type BoardStateV2,
  type LegalPlayV2,
} from './board-v2.js';
import {
  accumulateBonusTotals,
  getTeamIndex,
  initialPassChainState,
  resolveBonusesOnPlay,
  resolvePassChainOnBlock,
  resolvePassChainOnPass,
  type PassChainState,
} from './bonuses.js';
import { ALL_PIECES, isDouble, shuffle } from './pieces.js';
import { resolveBlockedV2, resolveDominoV2, scorePlayV2 } from './scoring-v2.js';
import { findFirstRoundStarter, nextTurnSeat } from './turn.js';
import type {
  Arm,
  BonusEvent,
  FirstRoundOpeningRule,
  GamePhase,
  PieceId,
  Rng,
  RoundResult,
  RuleErrorV2,
  RuleSet,
  Score,
  Seat,
  TeamMode,
} from './types.js';

const ALL_SEATS: readonly Seat[] = [0, 1, 2, 3];
const TEAM_A_SEATS: readonly Seat[] = [0, 2];
const TEAM_B_SEATS: readonly Seat[] = [1, 3];
const MAX_FORCED_PIECE_REDEALS = 20;

/** Player action dispatched to the v2 multi-arm rules engine. */
export type ActionV2 =
  | { type: 'play'; seat: Seat; pieceId: PieceId; arm: Arm }
  | { type: 'draw'; seat: Seat }
  | { type: 'pass'; seat: Seat };

/** Domain events emitted by v2 engine transitions. */
export type GameEventV2 =
  | { type: 'round-started'; round: number; starterSeat: Seat }
  | { type: 'played'; seat: Seat; pieceId: PieceId; arm: Arm }
  | { type: 'drew'; seat: Seat }
  | { type: 'passed'; seat: Seat }
  | { type: 'scored'; seat: Seat; team: number | null; points: number; endsSum: number }
  | BonusEvent
  | { type: 'round-ended'; result: RoundResult }
  | { type: 'game-ended'; winners: Seat[]; finalScores: Score[]; reason: 'target' | 'abandoned' };

/** Constraint placed on the opening play of a round when the board is empty. */
export type OpeningConstraint =
  | { kind: 'exact-piece'; pieceId: PieceId }
  | { kind: 'any-double' }
  | { kind: 'any-piece' };

/** Pure JSON-serializable state of a v2 match with embedded effective RuleSet. */
export type GameStateV2 = {
  schemaVersion: 2;
  seq: number;
  phase: GamePhase;
  round: number;
  ruleSet: RuleSet;
  teamMode: TeamMode;
  seatsPresent: Seat[];
  starterSeat: Seat;
  turnSeat: Seat | null;
  openingConstraint: OpeningConstraint | null;
  isResetRound: boolean;
  hands: Record<Seat, PieceId[]>;
  boneyard: PieceId[];
  board: BoardStateV2;
  scores: Score[];
  passChain: PassChainState;
  roundBonusTotals: Record<number, number>;
  lastDominoSeat?: Seat;
  lastResult?: RoundResult;
  winners?: Seat[];
  endReason?: 'target' | 'abandoned';
  abandonedBy?: Seat;
};

/** Full set of legal actions available to a seat in v2. */
export type LegalActionsV2 = {
  plays: LegalPlayV2[];
  canDraw: boolean;
  canPass: boolean;
};

/** Result of a v2 state transition that cannot fail with a `RuleErrorV2`. */
export type StateTransitionV2 = {
  state: GameStateV2;
  events: GameEventV2[];
};

/** Result of applying a v2 player action or starting the next round. */
export type ApplyActionResultV2 = StateTransitionV2 | { error: RuleErrorV2 };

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

function createInitialScores(seatsPresent: readonly Seat[], teamMode: TeamMode): Score[] {
  if (teamMode === 'pairs') {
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

function cloneScores(scores: readonly Score[]): Score[] {
  return scores.map((entry) => ({
    ...entry,
    seats: [...entry.seats],
  }));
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
  if (points === 0) {
    return cloneScores(scores);
  }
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

function findPieceHolder(
  hands: Record<Seat, readonly PieceId[]>,
  seatsPresent: readonly Seat[],
  targetPiece: PieceId,
): Seat | null {
  for (const seat of seatsPresent) {
    if (hands[seat].includes(targetPiece)) {
      return seat;
    }
  }
  return null;
}

function dealWithFirstRoundRule(
  seatsPresent: readonly Seat[],
  handSize: number,
  rule: FirstRoundOpeningRule,
  rng?: Rng,
): {
  hands: Record<Seat, PieceId[]>;
  boneyard: PieceId[];
  starterSeat: Seat;
  openingConstraint: OpeningConstraint;
} {
  if (rule.kind === 'forced-piece') {
    let dealt = dealHands(seatsPresent, handSize, rng);
    let holder = findPieceHolder(dealt.hands, seatsPresent, rule.piece);

    if (holder === null && rule.ifNoHolder === 'redeal') {
      for (let attempt = 0; attempt < MAX_FORCED_PIECE_REDEALS; attempt++) {
        dealt = dealHands(seatsPresent, handSize, rng);
        holder = findPieceHolder(dealt.hands, seatsPresent, rule.piece);
        if (holder !== null) {
          break;
        }
      }
    }

    if (holder !== null) {
      return {
        ...dealt,
        starterSeat: holder,
        openingConstraint: { kind: 'exact-piece', pieceId: rule.piece },
      };
    }

    const fallback = findFirstRoundStarter(dealt.hands, seatsPresent);
    return {
      ...dealt,
      starterSeat: fallback.starterSeat,
      openingConstraint: fallback.pieceId
        ? { kind: 'exact-piece', pieceId: fallback.pieceId }
        : { kind: 'any-piece' },
    };
  }

  const dealt = dealHands(seatsPresent, handSize, rng);
  const starter = findFirstRoundStarter(dealt.hands, seatsPresent);
  const openingConstraint: OpeningConstraint =
    rule.mustPlayOpeningPiece && starter.pieceId
      ? { kind: 'exact-piece', pieceId: starter.pieceId }
      : { kind: 'any-piece' };

  return {
    ...dealt,
    starterSeat: starter.starterSeat,
    openingConstraint,
  };
}

function handSizeForRuleSet(ruleSet: RuleSet): number {
  return ruleSet.deal.drawEnabled ? ruleSet.deal.handSize.drawOn : ruleSet.deal.handSize.drawOff;
}

function isFirstOrResetRound(state: Pick<GameStateV2, 'round' | 'isResetRound'>): boolean {
  return state.round === 1 || state.isResetRound;
}

function errorResult(code: RuleErrorV2['code'], message: string): ApplyActionResultV2 {
  return { error: { code, message } };
}

function resolveMatchWinners(
  scores: readonly Score[],
  match: RuleSet['match'],
  preferredSeats?: readonly Seat[],
): Seat[] | null {
  const qualified = scores.filter((entry) => entry.points >= match.targetPoints);
  if (qualified.length === 0) {
    return null;
  }

  if (match.endsAtOnce) {
    if (preferredSeats && preferredSeats.length > 0) {
      const preferred = qualified.find((entry) =>
        preferredSeats.some((seat) => entry.seats.includes(seat)),
      );
      if (preferred) {
        return [...preferred.seats];
      }
    }
    const maxQualified = Math.max(...qualified.map((entry) => entry.points));
    const topQualified = qualified.find((entry) => entry.points === maxQualified);
    return topQualified ? [...topQualified.seats] : null;
  }

  const maxPoints = Math.max(...scores.map((entry) => entry.points));
  if (maxPoints < match.targetPoints) {
    return null;
  }
  const topSides = scores.filter((entry) => entry.points === maxPoints);
  if (topSides.length !== 1) {
    return null;
  }
  return [...topSides[0]!.seats];
}

function finishBlockedRound(
  state: GameStateV2,
  events: GameEventV2[],
): StateTransitionV2 {
  const clearedChain = resolvePassChainOnBlock(state.passChain);
  const baseResult = resolveBlockedV2(
    state.hands,
    state.seatsPresent,
    state.teamMode,
    state.ruleSet.roundEnd,
  );
  const result: RoundResult = {
    ...baseResult,
    bonusTotals: { ...state.roundBonusTotals },
    hadBucho: state.board.spinner,
  };

  let newScores = cloneScores(state.scores);
  if (result.kind === 'blocked' && result.pointsAwarded > 0) {
    newScores = addPointsForSeats(newScores, result.winnerSeats, result.pointsAwarded);
  }
  events.push({ type: 'round-ended', result });

  const winners = resolveMatchWinners(newScores, state.ruleSet.match, result.winnerSeats);
  if (winners) {
    events.push({
      type: 'game-ended',
      winners,
      finalScores: newScores,
      reason: 'target',
    });
    return {
      state: {
        ...state,
        phase: 'game-over',
        turnSeat: null,
        scores: newScores,
        passChain: clearedChain,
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
      phase: 'round-over',
      turnSeat: null,
      scores: newScores,
      passChain: clearedChain,
      lastResult: result,
    },
    events,
  };
}

/**
 * Creates a new v2 match state from `seatsPresent`, `teamMode`, and an effective `ruleSet`.
 * Deep-clones `ruleSet` into state so it remains JSON-pure and isolated from external mutation.
 */
export function createGameV2(
  seatsPresent: readonly Seat[],
  teamMode: TeamMode,
  ruleSet: RuleSet,
  rng?: Rng,
): GameStateV2 {
  const orderedSeats = normalizeSeats(seatsPresent);
  if (orderedSeats.length < ruleSet.players.min || orderedSeats.length > ruleSet.players.max) {
    throw new Error(
      `Player count ${orderedSeats.length} is outside allowed range [${ruleSet.players.min}, ${ruleSet.players.max}].`,
    );
  }
  if (!ruleSet.players.teamModes.includes(teamMode)) {
    throw new Error(`Team mode '${teamMode}' is not enabled in this RuleSet.`);
  }
  if (teamMode === 'pairs' && orderedSeats.length !== 4) {
    throw new Error('Pairs team mode requires exactly 4 players.');
  }

  const clonedRuleSet = structuredClone(ruleSet);
  const handSize = handSizeForRuleSet(clonedRuleSet);
  const totalDealt = orderedSeats.length * handSize;
  if (totalDealt > ALL_PIECES.length) {
    throw new Error(`Total dealt pieces (${totalDealt}) exceeds deck size (${ALL_PIECES.length}).`);
  }
  if (clonedRuleSet.deal.drawEnabled && ALL_PIECES.length - totalDealt < 2) {
    throw new Error(
      `Boneyard size (${ALL_PIECES.length - totalDealt}) must be at least 2 when draw is enabled.`,
    );
  }

  const { hands, boneyard, starterSeat, openingConstraint } = dealWithFirstRoundRule(
    orderedSeats,
    handSize,
    clonedRuleSet.opening.firstRound,
    rng,
  );

  return {
    schemaVersion: 2,
    seq: 0,
    phase: 'playing',
    round: 1,
    ruleSet: clonedRuleSet,
    teamMode,
    seatsPresent: orderedSeats,
    starterSeat,
    turnSeat: starterSeat,
    openingConstraint,
    isResetRound: true,
    hands,
    boneyard,
    board: emptyBoardV2(),
    scores: createInitialScores(orderedSeats, teamMode),
    passChain: initialPassChainState(),
    roundBonusTotals: {},
  };
}

/** Computes all legal actions (`plays`, `canDraw`, `canPass`) for `seat` in v2 state. */
export function getLegalActionsV2(state: GameStateV2, seat: Seat): LegalActionsV2 {
  if (state.phase !== 'playing' || state.turnSeat !== seat) {
    return { plays: [], canDraw: false, canPass: false };
  }

  const hand = state.hands[seat] ?? [];
  let plays: LegalPlayV2[];

  if (state.board.center === null) {
    const constraint = state.openingConstraint;
    let allowedPieces: readonly PieceId[];
    if (constraint?.kind === 'exact-piece') {
      allowedPieces = hand.includes(constraint.pieceId) ? [constraint.pieceId] : [];
    } else if (constraint?.kind === 'any-double') {
      const doubles = hand.filter(isDouble);
      allowedPieces = doubles.length > 0 ? doubles : hand;
    } else {
      allowedPieces = hand;
    }
    plays = allowedPieces.map((pieceId) => ({ pieceId, arms: ['left'] }));
  } else {
    plays = legalPlaysV2(state.board, hand, state.ruleSet.spinner, {
      isFirstRound: isFirstOrResetRound(state),
    });
  }

  const canDraw = plays.length === 0 && state.ruleSet.deal.drawEnabled && state.boneyard.length > 0;
  const canPass =
    plays.length === 0 && !canDraw && state.ruleSet.roundEnd.blocked.detection === 'no-player-can-play';

  return { plays, canDraw, canPass };
}

function handlePlayActionV2(
  state: GameStateV2,
  action: Extract<ActionV2, { type: 'play' }>,
): ApplyActionResultV2 {
  const { seat, pieceId, arm } = action;
  const hand = state.hands[seat];
  const pieceIndex = hand.indexOf(pieceId);
  if (pieceIndex === -1) {
    return errorResult('PIECE_NOT_IN_HAND', `Piece ${pieceId} is not in seat ${seat}'s hand.`);
  }

  if (state.board.center === null && state.openingConstraint) {
    if (state.openingConstraint.kind === 'exact-piece' && pieceId !== state.openingConstraint.pieceId) {
      return errorResult(
        'ILLEGAL_MOVE',
        `Round must open with ${state.openingConstraint.pieceId}.`,
      );
    }
    if (
      state.openingConstraint.kind === 'any-double' &&
      !isDouble(pieceId) &&
      hand.some(isDouble)
    ) {
      return errorResult('ILLEGAL_MOVE', 'Round must open with a double when holding one.');
    }
  }

  const firstOrReset = isFirstOrResetRound(state);
  const placed = placeOnBoardV2(state.board, pieceId, arm, state.ruleSet.spinner, {
    isFirstRound: firstOrReset,
  });
  if ('error' in placed) {
    return { error: placed.error };
  }

  const newHands = cloneHands(state.hands);
  newHands[seat].splice(pieceIndex, 1);

  const newBoard = placed.board;
  const nextSeq = state.seq + 1;
  const events: GameEventV2[] = [{ type: 'played', seat, pieceId, arm }];

  let newScores = cloneScores(state.scores);
  const immediatePoints = scorePlayV2(newBoard, state.ruleSet);
  if (immediatePoints > 0) {
    const endsSum =
      getEndsSum(
        getOpenEnds(newBoard, state.ruleSet.spinner),
        state.ruleSet.playScoring.doubleTipCountsBoth,
      ) ?? 0;
    newScores = addPointsForSeats(newScores, [seat], immediatePoints);
    events.push({
      type: 'scored',
      seat,
      team: getTeamIndex(seat, state.teamMode),
      points: immediatePoints,
      endsSum,
    });
  }

  const isDominoWin = newHands[seat].length === 0;
  const bonusStep = resolveBonusesOnPlay(
    state.passChain,
    seat,
    pieceId,
    isDominoWin,
    state.seatsPresent.length,
    state.teamMode,
    state.ruleSet.bonuses,
    state.ruleSet.roundEnd.blocked.detection,
  );
  for (const award of bonusStep.awards) {
    newScores = addPointsForSeats(newScores, [award.seat], award.points);
  }
  const nextBonusTotals = accumulateBonusTotals(
    state.roundBonusTotals,
    bonusStep.awards,
    state.teamMode,
  );
  events.push(...bonusStep.events);

  if (state.ruleSet.match.endsAtOnce && !isDominoWin) {
    const winners = resolveMatchWinners(newScores, state.ruleSet.match, [seat]);
    if (winners) {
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
          openingConstraint: null,
          hands: newHands,
          board: newBoard,
          scores: newScores,
          passChain: bonusStep.chain,
          roundBonusTotals: nextBonusTotals,
          winners,
          endReason: 'target',
        },
        events,
      };
    }
  }

  if (isDominoWin) {
    const baseResult = resolveDominoV2(
      newHands,
      state.seatsPresent,
      state.teamMode,
      seat,
      state.ruleSet.roundEnd,
    );
    const result: RoundResult = {
      ...baseResult,
      bonusTotals: nextBonusTotals,
      hadBucho: newBoard.spinner,
    };
    if (result.pointsAwarded > 0) {
      newScores = addPointsForSeats(newScores, result.winnerSeats, result.pointsAwarded);
    }
    events.push({ type: 'round-ended', result });

    const winners = resolveMatchWinners(newScores, state.ruleSet.match, result.winnerSeats);
    if (winners) {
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
          openingConstraint: null,
          hands: newHands,
          board: newBoard,
          scores: newScores,
          passChain: bonusStep.chain,
          roundBonusTotals: nextBonusTotals,
          lastDominoSeat: seat,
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
        openingConstraint: null,
        hands: newHands,
        board: newBoard,
        scores: newScores,
        passChain: bonusStep.chain,
        roundBonusTotals: nextBonusTotals,
        lastDominoSeat: seat,
        lastResult: result,
      },
      events,
    };
  }

  const nextSeat = nextTurnSeat(state.seatsPresent, seat);
  const nextDraftState: GameStateV2 = {
    ...state,
    seq: nextSeq,
    turnSeat: nextSeat,
    openingConstraint: null,
    hands: newHands,
    board: newBoard,
    scores: newScores,
    passChain: bonusStep.chain,
    roundBonusTotals: nextBonusTotals,
  };

  if (state.ruleSet.roundEnd.blocked.detection === 'first-stuck-player') {
    const nextPlays = legalPlaysV2(newBoard, newHands[nextSeat], state.ruleSet.spinner, {
      isFirstRound: firstOrReset,
    });
    const nextCanDraw = state.ruleSet.deal.drawEnabled && state.boneyard.length > 0;
    if (nextPlays.length === 0 && !nextCanDraw) {
      return finishBlockedRound(nextDraftState, events);
    }
  }

  return {
    state: nextDraftState,
    events,
  };
}

function handleDrawActionV2(
  state: GameStateV2,
  action: Extract<ActionV2, { type: 'draw' }>,
): ApplyActionResultV2 {
  const { seat } = action;
  const legal = getLegalActionsV2(state, seat);
  if (legal.plays.length > 0) {
    return errorResult('MUST_PLAY', 'Cannot draw when a legal play is available.');
  }
  if (!state.ruleSet.deal.drawEnabled || state.boneyard.length === 0) {
    return errorResult(
      'CANNOT_DRAW',
      state.ruleSet.deal.drawEnabled ? 'Boneyard is empty.' : 'Drawing is disabled in this game.',
    );
  }

  const drawnPiece = state.boneyard[0] as PieceId;
  const newHands = cloneHands(state.hands);
  newHands[seat].push(drawnPiece);
  const nextBoneyard = state.boneyard.slice(1);
  const events: GameEventV2[] = [{ type: 'drew', seat }];

  const nextState: GameStateV2 = {
    ...state,
    seq: state.seq + 1,
    hands: newHands,
    boneyard: nextBoneyard,
  };

  if (state.ruleSet.roundEnd.blocked.detection === 'first-stuck-player' && nextBoneyard.length === 0) {
    const playsAfterDraw = legalPlaysV2(state.board, newHands[seat], state.ruleSet.spinner, {
      isFirstRound: isFirstOrResetRound(state),
    });
    if (playsAfterDraw.length === 0) {
      return finishBlockedRound(nextState, events);
    }
  }

  return {
    state: nextState,
    events,
  };
}

function handlePassActionV2(
  state: GameStateV2,
  action: Extract<ActionV2, { type: 'pass' }>,
): ApplyActionResultV2 {
  const { seat } = action;
  const legal = getLegalActionsV2(state, seat);
  if (legal.plays.length > 0) {
    return errorResult('MUST_PLAY', 'Cannot pass when a legal play is available.');
  }
  if (state.ruleSet.deal.drawEnabled && state.boneyard.length > 0) {
    return errorResult('MUST_DRAW', 'Must draw from boneyard before passing.');
  }
  if (state.ruleSet.roundEnd.blocked.detection !== 'no-player-can-play') {
    return errorResult(
      'ILLEGAL_MOVE',
      'Passing is not allowed when blocked detection is first-stuck-player.',
    );
  }

  const nextSeq = state.seq + 1;
  const events: GameEventV2[] = [{ type: 'passed', seat }];

  const bonusStep = resolvePassChainOnPass(
    state.passChain,
    state.seatsPresent.length,
    state.teamMode,
    state.ruleSet.bonuses,
    state.ruleSet.roundEnd.blocked.detection,
  );

  let newScores = cloneScores(state.scores);
  for (const award of bonusStep.awards) {
    newScores = addPointsForSeats(newScores, [award.seat], award.points);
  }
  const nextBonusTotals = accumulateBonusTotals(
    state.roundBonusTotals,
    bonusStep.awards,
    state.teamMode,
  );
  events.push(...bonusStep.events);

  const nextDraftState: GameStateV2 = {
    ...state,
    seq: nextSeq,
    scores: newScores,
    passChain: bonusStep.chain,
    roundBonusTotals: nextBonusTotals,
  };

  if (bonusStep.chain.consecutivePasses >= state.seatsPresent.length) {
    return finishBlockedRound(nextDraftState, events);
  }

  if (state.ruleSet.match.endsAtOnce && bonusStep.awards.length > 0) {
    const winners = resolveMatchWinners(
      newScores,
      state.ruleSet.match,
      bonusStep.awards.map((a) => a.seat),
    );
    if (winners) {
      events.push({
        type: 'game-ended',
        winners,
        finalScores: newScores,
        reason: 'target',
      });
      return {
        state: {
          ...nextDraftState,
          phase: 'game-over',
          turnSeat: null,
          winners,
          endReason: 'target',
        },
        events,
      };
    }
  }

  return {
    state: {
      ...nextDraftState,
      turnSeat: nextTurnSeat(state.seatsPresent, seat),
    },
    events,
  };
}

/** Purely validates and applies a player action (`play`, `draw`, or `pass`) in v2. */
export function applyActionV2(state: GameStateV2, action: ActionV2): ApplyActionResultV2 {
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
      return handlePlayActionV2(state, action);
    case 'draw':
      return handleDrawActionV2(state, action);
    case 'pass':
      return handlePassActionV2(state, action);
  }
}

/** Starts the next round after `'round-over'` according to v2 opening rules. */
export function startNextRoundV2(state: GameStateV2, rng?: Rng): ApplyActionResultV2 {
  if (state.phase === 'game-over') {
    return errorResult('GAME_OVER', 'Cannot start next round when game is already over.');
  }
  if (state.phase !== 'round-over') {
    return errorResult(
      'ILLEGAL_MOVE',
      `Cannot start next round when phase is '${state.phase}'.`,
    );
  }

  const handSize = handSizeForRuleSet(state.ruleSet);
  const lastResult = state.lastResult;
  const round = state.round + 1;

  let hands: Record<Seat, PieceId[]>;
  let boneyard: PieceId[];
  let starterSeat: Seat;
  let openingConstraint: OpeningConstraint;
  let isResetRound = false;

  if (lastResult?.kind === 'domino') {
    const dealt = dealHands(state.seatsPresent, handSize, rng);
    hands = dealt.hands;
    boneyard = dealt.boneyard;

    const afterDomino = state.ruleSet.opening.nextRoundsAfterDomino;
    if (afterDomino === 'round-winner-any-double') {
      starterSeat = state.lastDominoSeat ?? lastResult.winnerSeats[0] ?? state.starterSeat;
      openingConstraint = hands[starterSeat].some(isDouble)
        ? { kind: 'any-double' }
        : { kind: 'any-piece' };
    } else if (afterDomino === 'next-after-previous-opener') {
      starterSeat = nextTurnSeat(state.seatsPresent, state.starterSeat);
      openingConstraint = { kind: 'any-piece' };
    } else {
      // 'last-winner' | 'winner-lowest-hand'
      starterSeat = state.lastDominoSeat ?? lastResult.winnerSeats[0] ?? state.starterSeat;
      openingConstraint = { kind: 'any-piece' };
    }
  } else {
    const afterBlocked = state.ruleSet.opening.nextRoundsAfterBlocked;
    if (afterBlocked === 'reset-to-first-round') {
      const dealt = dealWithFirstRoundRule(
        state.seatsPresent,
        handSize,
        state.ruleSet.opening.firstRound,
        rng,
      );
      hands = dealt.hands;
      boneyard = dealt.boneyard;
      starterSeat = dealt.starterSeat;
      openingConstraint = dealt.openingConstraint;
      isResetRound = true;
    } else {
      const dealt = dealHands(state.seatsPresent, handSize, rng);
      hands = dealt.hands;
      boneyard = dealt.boneyard;
      openingConstraint = { kind: 'any-piece' };

      if (afterBlocked === 'winner-lowest-hand') {
        starterSeat =
          lastResult?.winnerSeats[0] ?? nextTurnSeat(state.seatsPresent, state.starterSeat);
      } else if (afterBlocked === 'next-after-previous-opener') {
        starterSeat = nextTurnSeat(state.seatsPresent, state.starterSeat);
      } else {
        // 'same-opener'
        starterSeat = state.starterSeat;
      }
    }
  }

  const nextState: GameStateV2 = {
    schemaVersion: 2,
    seq: state.seq + 1,
    phase: 'playing',
    round,
    ruleSet: structuredClone(state.ruleSet),
    teamMode: state.teamMode,
    seatsPresent: [...state.seatsPresent],
    starterSeat,
    turnSeat: starterSeat,
    openingConstraint,
    isResetRound,
    hands,
    boneyard,
    board: emptyBoardV2(),
    scores: cloneScores(state.scores),
    passChain: initialPassChainState(),
    roundBonusTotals: {},
  };

  return {
    state: nextState,
    events: [{ type: 'round-started', round, starterSeat }],
  };
}

/** Ends a v2 match due to a player abandoning / timing out on reconnect. */
export function endGameByAbandonV2(state: GameStateV2, abandonedBy: Seat): StateTransitionV2 {
  if (state.phase === 'game-over') {
    throw new Error('Cannot abandon a game that is already over.');
  }
  if (!ALL_SEATS.includes(abandonedBy) || !state.seatsPresent.includes(abandonedBy)) {
    throw new Error(`Seat ${abandonedBy} is not present in this game.`);
  }

  let winners: Seat[] = [];
  if (state.teamMode === 'pairs') {
    winners = TEAM_A_SEATS.includes(abandonedBy) ? [...TEAM_B_SEATS] : [...TEAM_A_SEATS];
  } else {
    const remaining = state.seatsPresent.filter((seat) => seat !== abandonedBy);
    winners = remaining.length === 1 ? remaining : [];
  }

  const finalScores = cloneScores(state.scores);

  const nextState: GameStateV2 = {
    ...state,
    seq: state.seq + 1,
    phase: 'game-over',
    turnSeat: null,
    scores: finalScores,
    winners,
    endReason: 'abandoned',
    abandonedBy,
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
