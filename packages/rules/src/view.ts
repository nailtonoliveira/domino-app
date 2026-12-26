import { buildPlayerViewAids } from './aids.js';
import { getLegalActions } from './game.js';
import type { GameState, PlayerView, Seat } from './types.js';

/**
 * Projects a `GameState` to a per-player `PlayerView`, ensuring zero leakage
 * of opponents' hands or boneyard piece IDs, and filtering `aids` by `config.aids`.
 */
export function projectView(state: GameState, seat: Seat): PlayerView {
  const handCounts: Record<Seat, number> = {
    0: state.hands[0].length,
    1: state.hands[1].length,
    2: state.hands[2].length,
    3: state.hands[3].length,
  };

  const legal = getLegalActions(state, seat);
  const aids = buildPlayerViewAids(state, seat, handCounts);

  const view: PlayerView = {
    seq: state.seq,
    phase: state.phase,
    round: state.round,
    mySeat: seat,
    turnSeat: state.turnSeat,
    myHand: [...(state.hands[seat] ?? [])],
    board: {
      chain: state.board.chain.map((placed) => ({ ...placed })),
      ends: state.board.ends ? [state.board.ends[0], state.board.ends[1]] : null,
    },
    handCounts,
    boneyardCount: state.boneyard.length,
    scores: state.scores.map((entry) => ({
      ...entry,
      seats: [...entry.seats],
    })),
    targetPoints: state.config.targetPoints,
    aids,
    canDraw: legal.canDraw,
    canPass: legal.canPass,
  };

  if (state.lastResult !== undefined) {
    view.lastResult = {
      ...state.lastResult,
      winnerSeats: [...state.lastResult.winnerSeats],
      handTotals: { ...state.lastResult.handTotals },
    };
  }

  return view;
}
