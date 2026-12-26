# `@domino/rules`

Pure, deterministic rules engine for **Dominó Cinco Pontos (v1)** with zero runtime dependencies and JSON-serializable state.

## Usage

```ts
import {
  PRESET_INDIVIDUAL,
  applyAction,
  createGame,
  getLegalActions,
  mulberry32,
  projectView,
  startNextRound,
  suggestBestMove,
} from '@domino/rules';

// 1. Create a 2-player game with a deterministic RNG seed
const rng = mulberry32(42);
let state = createGame([0, 1], PRESET_INDIVIDUAL, rng);

// 2. Inspect legal actions and project a leak-free view for the current player
const seat = state.turnSeat!;
const legal = getLegalActions(state, seat);
const view = projectView(state, seat);

// 3. Optional greedy move suggestion
const suggestion = suggestBestMove(view.myHand, view.board);
const chosen = suggestion ?? legal.plays[0];

// 4. Apply an action
if (chosen) {
  const res = applyAction(state, {
    type: 'play',
    seat,
    pieceId: chosen.pieceId,
    side: chosen.side,
  });
  if ('state' in res) {
    state = res.state;
  }
}

// 5. When a round finishes (`state.phase === 'round-over'`), start the next round
if (state.phase === 'round-over') {
  state = startNextRound(state, rng).state;
}
```
