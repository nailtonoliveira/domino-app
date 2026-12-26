import { describe, expect, it } from 'vitest';
import { getBoardEnds } from './board.js';
import {
  DEFAULT_AIDS_CONFIG,
  PRESET_INDIVIDUAL,
  PRESET_INDIVIDUAL_COM_COMPRA,
  PRESET_PAIRS,
  validateConfig,
} from './config.js';
import { applyAction, createGame, getLegalActions, startNextRound } from './game.js';
import { ALL_PIECES, mulberry32 } from './pieces.js';
import type { Action, GameConfig, GameState, PieceId, Rng, Seat } from './types.js';

const PIECE_INDEX = new Map<PieceId, number>(ALL_PIECES.map((id, idx) => [id, idx]));
const GAMES_PER_COMBINATION = 5000;
const MAX_STEPS_PER_GAME = 5000;

type FuzzCombination = {
  name: string;
  seats: Seat[];
  config: GameConfig;
  seedBase: number;
};

const COMBINATIONS: readonly FuzzCombination[] = [
  {
    name: '2 individual (drawEnabled: false)',
    seats: [0, 1],
    config: { ...PRESET_INDIVIDUAL, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 100_000,
  },
  {
    name: '3 individual (drawEnabled: false)',
    seats: [0, 1, 2],
    config: { ...PRESET_INDIVIDUAL, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 200_000,
  },
  {
    name: '4 individual (drawEnabled: false)',
    seats: [0, 1, 2, 3],
    config: { ...PRESET_INDIVIDUAL, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 300_000,
  },
  {
    name: '4 pairs (drawEnabled: false)',
    seats: [0, 1, 2, 3],
    config: { ...PRESET_PAIRS, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 400_000,
  },
  {
    name: '2 individual (drawEnabled: true)',
    seats: [0, 1],
    config: { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 500_000,
  },
  {
    name: '3 individual (drawEnabled: true)',
    seats: [0, 1, 2],
    config: { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 600_000,
  },
  {
    name: '4 individual (drawEnabled: true)',
    seats: [0, 1, 2, 3],
    config: { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 700_000,
  },
  {
    name: '4 pairs (drawEnabled: true)',
    seats: [0, 1, 2, 3],
    config: { ...PRESET_PAIRS, drawEnabled: true, handSize: 5, aids: { ...DEFAULT_AIDS_CONFIG } },
    seedBase: 800_000,
  },
];

function assertPieceConservation(state: GameState, seen: Uint8Array, context: string): void {
  seen.fill(0);
  let total = 0;

  for (const placed of state.board.chain) {
    const idx = PIECE_INDEX.get(placed.pieceId);
    if (idx === undefined || seen[idx] !== 0) {
      throw new Error(`Conservation failure on board (${context}): ${placed.pieceId}`);
    }
    seen[idx] = 1;
    total += 1;
  }

  for (const seat of state.seatsPresent) {
    for (const piece of state.hands[seat]) {
      const idx = PIECE_INDEX.get(piece);
      if (idx === undefined || seen[idx] !== 0) {
        throw new Error(`Conservation failure in seat ${seat} (${context}): ${piece}`);
      }
      seen[idx] = 1;
      total += 1;
    }
  }

  for (const piece of state.boneyard) {
    const idx = PIECE_INDEX.get(piece);
    if (idx === undefined || seen[idx] !== 0) {
      throw new Error(`Conservation failure in boneyard (${context}): ${piece}`);
    }
    seen[idx] = 1;
    total += 1;
  }

  if (total !== 28) {
    throw new Error(`Conservation failure (${context}): expected 28 pieces, got ${total}`);
  }

  const expectedEnds = getBoardEnds(state.board);
  if (expectedEnds === null) {
    if (state.board.ends !== null) {
      throw new Error(`Board ends mismatch (${context}): expected null`);
    }
  } else if (
    !state.board.ends ||
    state.board.ends[0] !== expectedEnds[0] ||
    state.board.ends[1] !== expectedEnds[1]
  ) {
    throw new Error(`Board ends mismatch (${context})`);
  }
}

function assertScoresValid(
  state: GameState,
  prevScores: number[],
  context: string,
): void {
  for (let i = 0; i < state.scores.length; i++) {
    const points = state.scores[i]!.points;
    if (points < 0 || points % 5 !== 0) {
      throw new Error(`Invalid score ${points} (${context})`);
    }
    const prev = prevScores[i] ?? 0;
    if (points < prev || (points - prev) % 5 !== 0) {
      throw new Error(`Invalid score delta from ${prev} to ${points} (${context})`);
    }
    prevScores[i] = points;
  }
}

function pickRandomLegalAction(state: GameState, rng: Rng, context: string): Action {
  const seat = state.turnSeat;
  if (seat === null) {
    throw new Error(`Missing turnSeat while playing (${context})`);
  }
  const legal = getLegalActions(state, seat);

  if (legal.plays.length > 0) {
    const index = Math.min(legal.plays.length - 1, Math.floor(rng() * legal.plays.length));
    const chosen = legal.plays[index]!;
    return { type: 'play', seat, pieceId: chosen.pieceId, side: chosen.side };
  }
  if (legal.canDraw) {
    return { type: 'draw', seat };
  }
  if (legal.canPass) {
    return { type: 'pass', seat };
  }

  throw new Error(`No legal actions available for seat ${seat} (${context})`);
}

function simulateGame(combo: FuzzCombination, seed: number, seen: Uint8Array): void {
  const rng = mulberry32(seed);
  let state = createGame(combo.seats, combo.config, rng);
  const contextBase = `${combo.name} seed=${seed}`;
  const prevScores = state.scores.map((s) => s.points);

  assertPieceConservation(state, seen, `${contextBase} init`);
  assertScoresValid(state, prevScores, `${contextBase} init`);

  let steps = 0;
  while (state.phase !== 'game-over') {
    steps += 1;
    if (steps > MAX_STEPS_PER_GAME) {
      throw new Error(`Exceeded step cap ${MAX_STEPS_PER_GAME} (${contextBase})`);
    }

    if (state.phase === 'round-over') {
      if (!state.lastResult) {
        throw new Error(`Missing lastResult on round-over (${contextBase} step=${steps})`);
      }
      const next = startNextRound(state, rng);
      state = next.state;
      assertPieceConservation(state, seen, `${contextBase} step=${steps} nextRound`);
      assertScoresValid(state, prevScores, `${contextBase} step=${steps} nextRound`);
      continue;
    }

    const action = pickRandomLegalAction(state, rng, `${contextBase} step=${steps}`);
    const result = applyAction(state, action);
    if ('error' in result) {
      throw new Error(
        `Unexpected RuleError ${result.error.code}: ${result.error.message} (${contextBase} step=${steps})`,
      );
    }

    state = result.state;
    assertPieceConservation(state, seen, `${contextBase} step=${steps}`);
    assertScoresValid(state, prevScores, `${contextBase} step=${steps}`);
  }

  if (state.endReason !== 'target') {
    throw new Error(`Expected endReason 'target', got ${String(state.endReason)} (${contextBase})`);
  }
  if (!state.winners || state.winners.length === 0) {
    throw new Error(`Missing winners on game-over (${contextBase})`);
  }

  const winningEntry = state.scores.find(
    (entry) =>
      entry.seats.length === state.winners!.length &&
      entry.seats.every((s) => state.winners!.includes(s)),
  );
  if (!winningEntry || winningEntry.points < combo.config.targetPoints) {
    throw new Error(
      `Winner did not reach targetPoints=${combo.config.targetPoints} (${contextBase})`,
    );
  }
}

describe('Fuzz simulation (A8)', () => {
  it('validates all 8 fuzz combinations up front', () => {
    for (const combo of COMBINATIONS) {
      expect(validateConfig(combo.config, combo.seats.length)).toEqual([]);
    }
  });

  for (const combo of COMBINATIONS) {
    it(`simulates ${GAMES_PER_COMBINATION} games cleanly for ${combo.name}`, { timeout: 30_000 }, () => {
      const seen = new Uint8Array(28);
      for (let i = 0; i < GAMES_PER_COMBINATION; i++) {
        simulateGame(combo, combo.seedBase + i + 1, seen);
      }
      expect(true).toBe(true);
    });
  }
});
