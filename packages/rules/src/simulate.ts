import {
  applyActionV2,
  createGameV2,
  getLegalActionsV2,
  startNextRoundV2,
  type ActionV2,
  type GameStateV2,
} from './game-v2.js';
import { ALL_PIECES, mulberry32 } from './pieces.js';
import { validateRuleSet } from './ruleset/schema.js';
import type { Arm, PieceId, Rng, RuleSet, Seat, SimulationReport, TeamMode } from './types.js';

const DEFAULT_MAX_STEPS_PER_GAME = 2000;
const MAX_INVARIANT_VIOLATIONS = 50;
const ALL_SEATS: readonly Seat[] = [0, 1, 2, 3];
const ALL_ARMS: readonly Arm[] = ['left', 'right', 'up', 'down'];
const PIECE_INDEX = new Map<PieceId, number>(ALL_PIECES.map((id, idx) => [id, idx]));

/** Configuration options for `simulate()`. */
export type SimulateOptions = {
  games: number;
  seed: number;
  teamModes?: TeamMode[];
  playerCounts?: number[];
  maxStepsPerGame?: number;
};

type SimulationCombo = {
  playerCount: number;
  teamMode: TeamMode;
};

function recordViolation(
  violations: string[],
  seenViolations: Set<string>,
  message: string,
): void {
  if (violations.length < MAX_INVARIANT_VIOLATIONS && !seenViolations.has(message)) {
    seenViolations.add(message);
    violations.push(message);
  }
}

function incrementError(errorCounts: Map<string, number>, code: string): void {
  errorCounts.set(code, (errorCounts.get(code) ?? 0) + 1);
}

function formatErrors(errorCounts: Map<string, number>): { code: string; count: number }[] {
  return [...errorCounts.entries()].map(([code, count]) => ({ code, count }));
}

function buildCombinations(ruleSet: RuleSet, options: SimulateOptions): SimulationCombo[] {
  const allowedTeamModes = options.teamModes
    ? ruleSet.players.teamModes.filter((mode) => options.teamModes?.includes(mode))
    : ruleSet.players.teamModes;

  const allowedPlayerCounts = options.playerCounts ? new Set(options.playerCounts) : null;
  const combos: SimulationCombo[] = [];

  for (let playerCount = ruleSet.players.min; playerCount <= ruleSet.players.max; playerCount++) {
    if (allowedPlayerCounts && !allowedPlayerCounts.has(playerCount)) {
      continue;
    }
    for (const teamMode of allowedTeamModes) {
      if (teamMode === 'pairs' && playerCount !== 4) {
        continue;
      }
      combos.push({ playerCount, teamMode });
    }
  }

  return combos;
}

function markPiece(
  pieceId: PieceId,
  location: string,
  seen: Uint8Array,
): string | null {
  const idx = PIECE_INDEX.get(pieceId);
  if (idx === undefined) {
    return `Invalid canonical piece "${String(pieceId)}" in ${location}.`;
  }
  if (seen[idx] !== 0) {
    return `Duplicate piece "${pieceId}" in ${location}.`;
  }
  seen[idx] = 1;
  return null;
}

function checkStateInvariants(state: GameStateV2, seen: Uint8Array): string | null {
  seen.fill(0);
  let total = 0;

  for (const seat of ALL_SEATS) {
    for (const pieceId of state.hands[seat]) {
      const err = markPiece(pieceId, `hands[${seat}]`, seen);
      if (err) {
        return err;
      }
      total += 1;
    }
  }

  for (const pieceId of state.boneyard) {
    const err = markPiece(pieceId, 'boneyard', seen);
    if (err) {
      return err;
    }
    total += 1;
  }

  if (state.board.center !== null) {
    const err = markPiece(state.board.center.pieceId, 'board.center', seen);
    if (err) {
      return err;
    }
    total += 1;
  }

  for (const arm of ALL_ARMS) {
    for (const placed of state.board.arms[arm]) {
      const err = markPiece(placed.pieceId, `board.arms.${arm}`, seen);
      if (err) {
        return err;
      }
      total += 1;
    }
  }

  if (total !== ALL_PIECES.length) {
    return `Expected ${ALL_PIECES.length} unique pieces, found ${total}.`;
  }

  for (const score of state.scores) {
    if (!Number.isFinite(score.points) || score.points < 0) {
      return `Invalid score ${String(score.points)} for ${score.key}.`;
    }
  }

  return null;
}

function pickRandomAction(state: GameStateV2, seat: Seat, rng: Rng): ActionV2 | null {
  const legal = getLegalActionsV2(state, seat);

  if (legal.plays.length > 0) {
    const playIdx = Math.min(legal.plays.length - 1, Math.floor(rng() * legal.plays.length));
    const chosenPlay = legal.plays[playIdx]!;
    const armIdx = Math.min(
      chosenPlay.arms.length - 1,
      Math.floor(rng() * chosenPlay.arms.length),
    );
    const chosenArm = chosenPlay.arms[armIdx]!;
    return {
      type: 'play',
      seat,
      pieceId: chosenPlay.pieceId,
      arm: chosenArm,
    };
  }

  if (legal.canDraw) {
    return { type: 'draw', seat };
  }

  if (legal.canPass) {
    return { type: 'pass', seat };
  }

  return null;
}

function roundAverage(total: number, divisor: number): number {
  if (divisor <= 0) {
    return 0;
  }
  return Math.round((total / divisor) * 100) / 100;
}

/**
 * Runs deterministic Monte Carlo simulations of a `RuleSet` using random legal moves,
 * verifying 28-piece conservation, score validity, termination, and bonus tallies.
 */
export function simulate(ruleSet: RuleSet, options: SimulateOptions): SimulationReport {
  const games = Math.max(0, Math.floor(options.games));
  const validation = validateRuleSet(ruleSet);

  if (!validation.ok) {
    const invariantViolations: string[] = [];
    const seenViolations = new Set<string>();
    const errorCounts = new Map<string, number>();

    for (const err of validation.errors) {
      const message = err.path
        ? `Invalid RuleSet (${err.path}): ${err.message}`
        : `Invalid RuleSet: ${err.message}`;
      recordViolation(invariantViolations, seenViolations, message);
      incrementError(errorCounts, err.code);
    }

    return {
      games,
      completed: 0,
      endedByTarget: 0,
      stuck: games,
      invariantViolations,
      avgRounds: 0,
      avgSteps: 0,
      bonusCounts: {},
      errors: formatErrors(errorCounts),
    };
  }

  const validRuleSet = validation.ruleSet;
  const combos = buildCombinations(validRuleSet, options);
  if (combos.length === 0) {
    return {
      games,
      completed: 0,
      endedByTarget: 0,
      stuck: games,
      invariantViolations: [
        'No valid (playerCount, teamMode) combination supported by RuleSet and options.',
      ],
      avgRounds: 0,
      avgSteps: 0,
      bonusCounts: {},
      errors: [{ code: 'NO_VALID_COMBINATION', count: 1 }],
    };
  }

  const rng = mulberry32(options.seed);
  const maxStepsPerGame = Math.max(
    0,
    Math.floor(options.maxStepsPerGame ?? DEFAULT_MAX_STEPS_PER_GAME),
  );
  const seenPieces = new Uint8Array(ALL_PIECES.length);
  const invariantViolations: string[] = [];
  const seenViolations = new Set<string>();
  const errorCounts = new Map<string, number>();
  const bonusCounts: Record<string, number> = {};

  let completed = 0;
  let endedByTarget = 0;
  let stuck = 0;
  let totalRounds = 0;
  let totalSteps = 0;

  for (let i = 0; i < games; i++) {
    const combo = combos[i % combos.length]!;
    const seats = Array.from({ length: combo.playerCount }, (_, idx) => idx as Seat);

    let state: GameStateV2;
    try {
      state = createGameV2(seats, combo.teamMode, validRuleSet, rng);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create v2 game.';
      recordViolation(invariantViolations, seenViolations, msg);
      incrementError(errorCounts, 'CREATE_GAME_ERROR');
      stuck += 1;
      continue;
    }

    let steps = 0;
    let gameTerminated = false;

    while (true) {
      const violation = checkStateInvariants(state, seenPieces);
      if (violation !== null) {
        recordViolation(invariantViolations, seenViolations, violation);
        stuck += 1;
        gameTerminated = true;
        break;
      }

      if (state.phase === 'game-over') {
        completed += 1;
        if (state.endReason === 'target') {
          endedByTarget += 1;
        }
        totalRounds += state.round;
        totalSteps += steps;
        gameTerminated = true;
        break;
      }

      if (steps >= maxStepsPerGame) {
        break;
      }

      if (state.phase === 'round-over') {
        const nextRound = startNextRoundV2(state, rng);
        if ('error' in nextRound) {
          incrementError(errorCounts, nextRound.error.code);
          stuck += 1;
          gameTerminated = true;
          break;
        }
        state = nextRound.state;
        steps += 1;
        continue;
      }

      if (state.turnSeat === null) {
        incrementError(errorCounts, 'NO_LEGAL_ACTION');
        stuck += 1;
        gameTerminated = true;
        break;
      }

      const action = pickRandomAction(state, state.turnSeat, rng);
      if (action === null) {
        incrementError(errorCounts, 'NO_LEGAL_ACTION');
        stuck += 1;
        gameTerminated = true;
        break;
      }

      const result = applyActionV2(state, action);
      if ('error' in result) {
        incrementError(errorCounts, result.error.code);
        stuck += 1;
        gameTerminated = true;
        break;
      }

      for (const event of result.events) {
        if (event.type === 'bonus') {
          bonusCounts[event.kind] = (bonusCounts[event.kind] ?? 0) + 1;
        }
      }

      state = result.state;
      steps += 1;
    }

    if (!gameTerminated) {
      stuck += 1;
      totalRounds += state.round;
      totalSteps += steps;
    }
  }

  const avgDenominator = completed > 0 ? completed : games;

  return {
    games,
    completed,
    endedByTarget,
    stuck,
    invariantViolations,
    avgRounds: games === 0 ? 0 : roundAverage(totalRounds, avgDenominator),
    avgSteps: games === 0 ? 0 : roundAverage(totalSteps, avgDenominator),
    bonusCounts,
    errors: formatErrors(errorCounts),
  };
}
