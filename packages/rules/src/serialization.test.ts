import { describe, expect, it } from 'vitest';
import { PRESET_INDIVIDUAL_COM_COMPRA, PRESET_PAIRS } from './config.js';
import { applyAction, createGame, getLegalActions, startNextRound } from './game.js';
import { mulberry32 } from './pieces.js';
import type { Action, GameState } from './types.js';

function pickFirstLegalAction(state: GameState): Action {
  const seat = state.turnSeat;
  if (seat === null) {
    throw new Error('Expected active turnSeat while phase is playing');
  }
  const legal = getLegalActions(state, seat);
  if (legal.plays.length > 0) {
    const play = legal.plays[0]!;
    return { type: 'play', seat, pieceId: play.pieceId, side: play.side };
  }
  if (legal.canDraw) {
    return { type: 'draw', seat };
  }
  return { type: 'pass', seat };
}

describe('Pure JSON serialization (A9)', () => {
  it('GameState survives JSON.parse(JSON.stringify(state)) with deep equality', () => {
    const initial = createGame([0, 1, 2, 3], PRESET_PAIRS, mulberry32(2026));
    const roundTripped = JSON.parse(JSON.stringify(initial)) as GameState;
    expect(roundTripped).toEqual(initial);
  });

  it('save -> restore mid-round -> continue playing produces identical states and events', () => {
    let original = createGame([0, 1, 2], PRESET_INDIVIDUAL_COM_COMPRA, mulberry32(909));

    // Advance 6 actions mid-round
    for (let i = 0; i < 6 && original.phase === 'playing'; i++) {
      const action = pickFirstLegalAction(original);
      const res = applyAction(original, action);
      expect('state' in res).toBe(true);
      if (!('state' in res)) return;
      original = res.state;
    }

    // Serialize and restore
    const serialized = JSON.stringify(original);
    let restored = JSON.parse(serialized) as GameState;
    expect(restored).toEqual(original);

    // Continue playing identical actions on both original and restored until round/game end
    let steps = 0;
    while (original.phase === 'playing' && steps < 100) {
      const action = pickFirstLegalAction(original);
      const origRes = applyAction(original, action);
      const restRes = applyAction(restored, action);

      expect(restRes).toEqual(origRes);
      if (!('state' in origRes) || !('state' in restRes)) {
        throw new Error('Unexpected rule error during replay');
      }

      original = origRes.state;
      restored = restRes.state;
      expect(JSON.parse(JSON.stringify(restored))).toEqual(original);
      steps++;
      if (original.phase !== 'playing') {
        if (original.phase === 'round-over') {
          const origNext = startNextRound(original, mulberry32(77));
          const restNext = startNextRound(restored, mulberry32(77));
          expect(restNext).toEqual(origNext);
          expect(JSON.parse(JSON.stringify(restNext.state))).toEqual(origNext.state);
        }
        break;
      }
    }

    expect(steps).toBeGreaterThan(0);
  });
});
