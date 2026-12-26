import { describe, expect, it } from 'vitest';
import {
  ALL_PIECES,
  PRESET_CINCO_PONTOS_FAMILIA,
  PRESET_CINCO_PONTOS_MVP,
  applyActionV2,
  createGameV2,
  endGameByAbandonV2,
  getLegalActionsV2,
  getPresetRuleSet,
  isDouble,
  mulberry32,
  startNextRoundV2,
  type GameEventV2,
  type GameStateV2,
  type PieceId,
  type Rng,
  type RuleSet,
  type Seat,
} from './index.js';

function withRemainingInBoneyard(
  hands: Record<Seat, PieceId[]>,
  board: GameStateV2['board'],
): PieceId[] {
  const used = new Set<PieceId>();
  for (const seat of [0, 1, 2, 3] as const) {
    for (const p of hands[seat]) {
      used.add(p);
    }
  }
  if (board.center) {
    used.add(board.center.pieceId);
  }
  for (const arm of ['left', 'right', 'up', 'down'] as const) {
    for (const placed of board.arms[arm]) {
      used.add(placed.pieceId);
    }
  }
  return ALL_PIECES.filter((p) => !used.has(p));
}

function assertPieceConservation(state: GameStateV2): void {
  const seen: PieceId[] = [];
  for (const seat of [0, 1, 2, 3] as const) {
    seen.push(...state.hands[seat]);
  }
  seen.push(...state.boneyard);
  if (state.board.center) {
    seen.push(state.board.center.pieceId);
  }
  for (const arm of ['left', 'right', 'up', 'down'] as const) {
    for (const placed of state.board.arms[arm]) {
      seen.push(placed.pieceId);
    }
  }
  expect(seen).toHaveLength(ALL_PIECES.length);
  expect(new Set(seen).size).toBe(ALL_PIECES.length);
}

function mustApply(
  state: GameStateV2,
  action: Parameters<typeof applyActionV2>[1],
): { state: GameStateV2; events: GameEventV2[] } {
  const result = applyActionV2(state, action);
  if ('error' in result) {
    throw new Error(`Expected action ${action.type} to succeed, got ${result.error.code}: ${result.error.message}`);
  }
  assertPieceConservation(result.state);
  return result;
}

function mustStartNextRound(
  state: GameStateV2,
  rng?: Rng,
): { state: GameStateV2; events: GameEventV2[] } {
  const result = startNextRoundV2(state, rng);
  if ('error' in result) {
    throw new Error(`Expected startNextRoundV2 to succeed, got ${result.error.code}: ${result.error.message}`);
  }
  assertPieceConservation(result.state);
  return result;
}

function findSeedWhereFirstDealLacks66(playerCount: 2 | 3): number {
  const rs = getPresetRuleSet('cinco-pontos-familia');
  const seats = ([0, 1, 2, 3] as const).slice(0, playerCount);
  for (let seed = 1; seed < 500; seed++) {
    // Compare one-shot deal without redeal vs redeal rule
    const noRedealRs: RuleSet = {
      ...rs,
      opening: {
        ...rs.opening,
        firstRound: {
          kind: 'forced-piece',
          piece: '6-6',
          ifNoHolder: 'highest-double-then-highest-piece',
        },
      },
    };
    const probe = createGameV2(seats, 'individual', noRedealRs, mulberry32(seed));
    const anyoneHas66 = seats.some((s) => probe.hands[s].includes('6-6'));
    if (!anyoneHas66) {
      return seed;
    }
  }
  throw new Error('Could not find a seed lacking 6-6 in initial deal');
}

describe('game-v2 (GR5 v2 game engine)', () => {
  describe('createGameV2 validation and deep cloning', () => {
    it('deep-clones ruleSet into state and initializes individual and pairs scores', () => {
      const rs = getPresetRuleSet('cinco-pontos-familia');
      const stateInd = createGameV2([2, 0], 'individual', rs, mulberry32(1));
      expect(stateInd.schemaVersion).toBe(2);
      expect(stateInd.seatsPresent).toEqual([0, 2]);
      expect(stateInd.scores.map((s) => s.key)).toEqual(['seat-0', 'seat-2']);
      expect(stateInd.isResetRound).toBe(true);
      assertPieceConservation(stateInd);

      // Mutating caller ruleSet must not affect state.ruleSet
      rs.match.targetPoints = 999;
      expect(stateInd.ruleSet.match.targetPoints).toBe(100);

      const statePairs = createGameV2([0, 1, 2, 3], 'pairs', PRESET_CINCO_PONTOS_FAMILIA, mulberry32(2));
      expect(statePairs.scores).toEqual([
        { key: 'team-0', label: 'Dupla 0 & 2', seats: [0, 2], points: 0 },
        { key: 'team-1', label: 'Dupla 1 & 3', seats: [1, 3], points: 0 },
      ]);
      assertPieceConservation(statePairs);
    });

    it('rejects invalid player counts, teamModes, or pairs != 4 seats', () => {
      const rs = getPresetRuleSet('cinco-pontos-familia');
      expect(() => createGameV2([0], 'individual', rs)).toThrow();
      expect(() => createGameV2([0, 1], 'pairs', rs)).toThrow();

      const onlyIndividual: RuleSet = {
        ...rs,
        players: { min: 2, max: 4, teamModes: ['individual'] },
      };
      expect(() => createGameV2([0, 1, 2, 3], 'pairs', onlyIndividual)).toThrow();
    });
  });

  describe('Round 1 opening rules', () => {
    it('familia preset redeals when nobody holds 6-6 in 2-player game, then forces 6-6 as spinner', () => {
      const seed = findSeedWhereFirstDealLacks66(2);
      const state = createGameV2([0, 1], 'individual', PRESET_CINCO_PONTOS_FAMILIA, mulberry32(seed));

      expect(state.hands[state.starterSeat]).toContain('6-6');
      expect(state.openingConstraint).toEqual({ kind: 'exact-piece', pieceId: '6-6' });

      const legal = getLegalActionsV2(state, state.starterSeat);
      expect(legal.plays).toEqual([{ pieceId: '6-6', arms: ['left'] }]);
      expect(legal.canDraw).toBe(false);
      expect(legal.canPass).toBe(false);

      // Playing another piece in hand is rejected
      const otherPiece = state.hands[state.starterSeat].find((p) => p !== '6-6')!;
      const errRes = applyActionV2(state, {
        type: 'play',
        seat: state.starterSeat,
        pieceId: otherPiece,
        arm: 'left',
      });
      expect(errRes).toEqual({
        error: {
          code: 'ILLEGAL_MOVE',
          message: 'Round must open with 6-6.',
        },
      });

      // Playing 6-6 succeeds and becomes spinner
      const afterOpen = mustApply(state, {
        type: 'play',
        seat: state.starterSeat,
        pieceId: '6-6',
        arm: 'left',
      });
      expect(afterOpen.state.board.center).toEqual({ pieceId: '6-6', flipped: false });
      expect(afterOpen.state.board.spinner).toBe(true);
      expect(afterOpen.state.openingConstraint).toBeNull();
      expect(afterOpen.events).toEqual([
        { type: 'played', seat: state.starterSeat, pieceId: '6-6', arm: 'left' },
      ]);
    });

    it('falls back to highest-double-then-highest-piece when 20 redeals still have no holder', () => {
      const rs = getPresetRuleSet('cinco-pontos-familia');
      // Constant rng = 0 always produces identical shuffle where 6-6 is at the end (boneyard) in 2-player game
      const constantRng: Rng = () => 0.999999;
      const state = createGameV2([0, 1], 'individual', rs, constantRng);
      expect(state.hands[0]).not.toContain('6-6');
      expect(state.hands[1]).not.toContain('6-6');
      expect(state.openingConstraint?.kind).toBe('exact-piece');
      if (state.openingConstraint?.kind === 'exact-piece') {
        expect(state.hands[state.starterSeat]).toContain(state.openingConstraint.pieceId);
      }
    });

    it('supports highest-double-then-highest-piece with mustPlayOpeningPiece false (mvp preset)', () => {
      const state = createGameV2([0, 1, 2, 3], 'individual', PRESET_CINCO_PONTOS_MVP, mulberry32(42));
      expect(state.openingConstraint).toEqual({ kind: 'any-piece' });
      const legal = getLegalActionsV2(state, state.starterSeat);
      expect(legal.plays).toHaveLength(7);
      const nonDouble = state.hands[state.starterSeat].find((p) => !isDouble(p))!;
      const opened = mustApply(state, {
        type: 'play',
        seat: state.starterSeat,
        pieceId: nonDouble,
        arm: 'left',
      });
      expect(opened.state.board.spinner).toBe(false);
    });
  });

  describe('Round 2 opening after domino win (round-winner-any-double & fallback)', () => {
    it('winner opens with any double from hand (non-double rejected), and chosen double becomes bucho', () => {
      const base = createGameV2([0, 1, 2, 3], 'individual', PRESET_CINCO_PONTOS_FAMILIA, mulberry32(7));
      // Craft an end-of-round-1 state where seat 2 is about to win by domino
      const nearEndBoard: GameStateV2['board'] = {
        center: { pieceId: '6-6', flipped: false },
        spinner: true,
        arms: {
          left: [{ pieceId: '4-6', flipped: true }],
          right: [{ pieceId: '1-6', flipped: true }],
          up: [],
          down: [],
        },
      };
      const nearEndHands: Record<Seat, PieceId[]> = {
        0: ['0-1'],
        1: ['0-2'],
        2: ['3-4'], // matches left 4 -> 3+1=4 (not %5), empties hand
        3: ['0-5'],
      };
      const nearEnd: GameStateV2 = {
        ...base,
        starterSeat: 0,
        turnSeat: 2,
        openingConstraint: null,
        board: nearEndBoard,
        hands: nearEndHands,
        boneyard: withRemainingInBoneyard(nearEndHands, nearEndBoard),
      };

      const won = mustApply(nearEnd, { type: 'play', seat: 2, pieceId: '3-4', arm: 'left' });
      expect(won.state.phase).toBe('round-over');
      expect(won.state.lastDominoSeat).toBe(2);
      expect(won.state.lastResult?.hadBucho).toBe(true);

      // Find a seed where seat 2 gets at least one double and one non-double in round 2
      let round2Seed = 1;
      for (let s = 1; s < 100; s++) {
        const probe = mustStartNextRound(won.state, mulberry32(s));
        const h2 = probe.state.hands[2];
        if (h2.some(isDouble) && h2.some((p) => !isDouble(p))) {
          round2Seed = s;
          break;
        }
      }

      const r2 = mustStartNextRound(won.state, mulberry32(round2Seed));
      expect(r2.state.round).toBe(2);
      expect(r2.state.starterSeat).toBe(2);
      expect(r2.state.turnSeat).toBe(2);
      expect(r2.state.isResetRound).toBe(false);
      expect(r2.state.openingConstraint).toEqual({ kind: 'any-double' });
      expect(r2.events).toEqual([{ type: 'round-started', round: 2, starterSeat: 2 }]);

      const doublesInHand = r2.state.hands[2].filter(isDouble);
      const nonDouble = r2.state.hands[2].find((p) => !isDouble(p))!;

      const legal = getLegalActionsV2(r2.state, 2);
      expect(legal.plays.map((p) => p.pieceId)).toEqual(doublesInHand);

      // Non-double rejected while holding a double
      expect(
        applyActionV2(r2.state, { type: 'play', seat: 2, pieceId: nonDouble, arm: 'left' }),
      ).toEqual({
        error: {
          code: 'ILLEGAL_MOVE',
          message: 'Round must open with a double when holding one.',
        },
      });

      // Chosen double becomes the round's bucho (spinner)
      const chosenDouble = doublesInHand[0]!;
      const afterR2Open = mustApply(r2.state, {
        type: 'play',
        seat: 2,
        pieceId: chosenDouble,
        arm: 'left',
      });
      expect(afterR2Open.state.board.center).toEqual({ pieceId: chosenDouble, flipped: false });
      expect(afterR2Open.state.board.spinner).toBe(true);
    });

    it('falls back to any-piece (no bucho) when round-winner holds zero doubles in new hand', () => {
      const base = createGameV2([0, 1, 2, 3], 'individual', PRESET_CINCO_PONTOS_FAMILIA, mulberry32(7));
      const roundOver: GameStateV2 = {
        ...base,
        phase: 'round-over',
        turnSeat: null,
        lastDominoSeat: 1,
        lastResult: {
          kind: 'domino',
          winnerSeats: [1],
          pointsAwarded: 20,
          handTotals: { 0: 10, 1: 0, 2: 5, 3: 5 },
          bonusTotals: {},
          hadBucho: true,
        },
      };

      // Find seed where seat 1 has 0 doubles
      let noDoubleSeed = -1;
      for (let s = 1; s < 2000; s++) {
        const probe = mustStartNextRound(roundOver, mulberry32(s));
        if (!probe.state.hands[1].some(isDouble)) {
          noDoubleSeed = s;
          break;
        }
      }
      expect(noDoubleSeed).toBeGreaterThan(0);

      const r2 = mustStartNextRound(roundOver, mulberry32(noDoubleSeed));
      expect(r2.state.starterSeat).toBe(1);
      expect(r2.state.openingConstraint).toEqual({ kind: 'any-piece' });
      const legal = getLegalActionsV2(r2.state, 1);
      expect(legal.plays).toHaveLength(7);

      const firstPiece = r2.state.hands[1][0]!;
      const afterOpen = mustApply(r2.state, {
        type: 'play',
        seat: 1,
        pieceId: firstPiece,
        arm: 'left',
      });
      expect(afterOpen.state.board.spinner).toBe(false);
    });
  });

  describe('Round 2 opening after blocked round', () => {
    it('resets to first-round rule (6-6 forced + bucho) under familia preset', () => {
      const base = createGameV2([0, 1, 2, 3], 'individual', PRESET_CINCO_PONTOS_FAMILIA, mulberry32(9));
      const blockedRoundOver: GameStateV2 = {
        ...base,
        round: 2,
        isResetRound: false,
        starterSeat: 2,
        phase: 'round-over',
        turnSeat: null,
        lastResult: {
          kind: 'blocked',
          winnerSeats: [3],
          pointsAwarded: 25,
          handTotals: { 0: 10, 1: 10, 2: 5, 3: 2 },
          bonusTotals: {},
          hadBucho: true,
        },
      };

      const nextRound = mustStartNextRound(blockedRoundOver, mulberry32(10));
      expect(nextRound.state.round).toBe(3);
      expect(nextRound.state.isResetRound).toBe(true);
      expect(nextRound.state.openingConstraint).toEqual({ kind: 'exact-piece', pieceId: '6-6' });
      expect(nextRound.state.hands[nextRound.state.starterSeat]).toContain('6-6');

      const opened = mustApply(nextRound.state, {
        type: 'play',
        seat: nextRound.state.starterSeat,
        pieceId: '6-6',
        arm: 'left',
      });
      expect(opened.state.board.spinner).toBe(true);
    });

    it('supports next-after-previous-opener, winner-lowest-hand, and same-opener after blocked round', () => {
      const mvp = getPresetRuleSet('cinco-pontos-mvp');
      const base = createGameV2([0, 1, 2, 3], 'individual', mvp, mulberry32(5));
      const blockedState: GameStateV2 = {
        ...base,
        starterSeat: 1,
        phase: 'round-over',
        turnSeat: null,
        lastResult: {
          kind: 'blocked',
          winnerSeats: [3],
          pointsAwarded: 15,
          handTotals: { 0: 10, 1: 10, 2: 10, 3: 2 },
          bonusTotals: {},
          hadBucho: false,
        },
      };

      const nextOpener = mustStartNextRound(blockedState, mulberry32(11));
      expect(nextOpener.state.starterSeat).toBe(2);
      expect(nextOpener.state.isResetRound).toBe(false);

      const winnerLowestState: GameStateV2 = {
        ...blockedState,
        ruleSet: {
          ...mvp,
          opening: { ...mvp.opening, nextRoundsAfterBlocked: 'winner-lowest-hand' },
        },
      };
      expect(mustStartNextRound(winnerLowestState, mulberry32(11)).state.starterSeat).toBe(3);

      const sameOpenerState: GameStateV2 = {
        ...blockedState,
        ruleSet: {
          ...mvp,
          opening: { ...mvp.opening, nextRoundsAfterBlocked: 'same-opener' },
        },
      };
      expect(mustStartNextRound(sameOpenerState, mulberry32(11)).state.starterSeat).toBe(1);
    });
  });

  describe('Blocked detection and pass-chain bonuses', () => {
    it('no-player-can-play: N consecutive passes block round and discard pending pass bonus when cancelOnBlock=true', () => {
      const rs = getPresetRuleSet('cinco-pontos-familia');
      const base = createGameV2([0, 1, 2, 3], 'individual', rs, mulberry32(1));
      // Setup: board has 0-0, seat 0 just played 0-0 (pending pass chain if others pass),
      // seats 1,2,3,0 all hold pieces with no 0s so all 4 pass in sequence.
      const hands: Record<Seat, PieceId[]> = {
        0: ['0-0', '1-2'],
        1: ['1-3'],
        2: ['2-4'],
        3: ['3-5'],
      };
      const state: GameStateV2 = {
        ...base,
        turnSeat: 0,
        openingConstraint: null,
        hands,
        boneyard: withRemainingInBoneyard(hands, base.board),
      };

      const p0 = mustApply(state, { type: 'play', seat: 0, pieceId: '0-0', arm: 'left' });
      expect(p0.state.turnSeat).toBe(1);

      const p1 = mustApply(p0.state, { type: 'pass', seat: 1 });
      const p2 = mustApply(p1.state, { type: 'pass', seat: 2 });
      const p3 = mustApply(p2.state, { type: 'pass', seat: 3 });
      // No bonus awarded yet because cancelOnBlock=true
      expect(p3.events.filter((e) => e.type === 'bonus')).toHaveLength(0);

      // 4th pass closes the round and discards pending pass bonus
      const p4 = mustApply(p3.state, { type: 'pass', seat: 0 });
      expect(p4.state.phase).toBe('round-over');
      expect(p4.events.filter((e) => e.type === 'bonus')).toHaveLength(0);
      const roundEnded = p4.events.find((e) => e.type === 'round-ended');
      expect(roundEnded).toBeDefined();
      if (roundEnded?.type === 'round-ended') {
        expect(roundEnded.result.kind).toBe('blocked');
        expect(roundEnded.result.winnerSeats).toEqual([0]); // handTotal 3 < 4, 6, 8
        expect(roundEnded.result.bonusTotals).toEqual({});
        expect(roundEnded.result.pointsAwarded).toBe(15); // 4+6+8 = 18 -> down multiple 5 = 15
      }
    });

    it('first-stuck-player: blocks immediately when next player cannot play or draw, and disallows pass', () => {
      const rs = getPresetRuleSet('cinco-pontos-mvp');
      const base = createGameV2([0, 1, 2, 3], 'individual', rs, mulberry32(1));
      const hands: Record<Seat, PieceId[]> = {
        0: ['0-0', '1-2'],
        1: ['3-4'], // stuck on 0-0
        2: ['0-5'], // would have had a play, but blocked triggers on seat 1!
        3: ['0-6'],
      };
      const state: GameStateV2 = {
        ...base,
        turnSeat: 0,
        openingConstraint: null,
        hands,
        boneyard: withRemainingInBoneyard(hands, base.board),
      };

      const res = mustApply(state, { type: 'play', seat: 0, pieceId: '0-0', arm: 'left' });
      expect(res.state.phase).toBe('round-over');
      expect(res.state.turnSeat).toBeNull();
      const roundEnded = res.events.find((e) => e.type === 'round-ended');
      expect(roundEnded?.type).toBe('round-ended');
      if (roundEnded?.type === 'round-ended') {
        expect(roundEnded.result.kind).toBe('blocked');
        expect(roundEnded.result.winnerSeats).toEqual([0]); // hand 3 vs 7, 5, 6 -> others-minus-own = 18-3 = 15
        expect(roundEnded.result.pointsAwarded).toBe(15);
      }

      // If seat 1 CAN draw, first-stuck-player waits for draw; once boneyard empties with no play, blocks!
      const drawState: GameStateV2 = {
        ...state,
        ruleSet: { ...rs, deal: { ...rs.deal, drawEnabled: true } },
        boneyard: ['4-5'], // doesn't match 0-0
      };
      const playRes = applyActionV2(drawState, { type: 'play', seat: 0, pieceId: '0-0', arm: 'left' });
      expect('error' in playRes).toBe(false);
      if ('error' in playRes) {
        return;
      }
      expect(playRes.state.phase).toBe('playing');
      expect(playRes.state.turnSeat).toBe(1);
      expect(getLegalActionsV2(playRes.state, 1)).toEqual({
        plays: [],
        canDraw: true,
        canPass: false,
      });

      // Passing is rejected
      expect(applyActionV2(playRes.state, { type: 'pass', seat: 1 })).toEqual({
        error: { code: 'MUST_DRAW', message: 'Must draw from boneyard before passing.' },
      });

      // Drawing the non-matching piece empties boneyard and immediately blocks
      const drawResult = applyActionV2(playRes.state, { type: 'draw', seat: 1 });
      expect('error' in drawResult).toBe(false);
      if (!('error' in drawResult)) {
        expect(drawResult.state.phase).toBe('round-over');
        expect(drawResult.events.map((e) => e.type)).toEqual(['drew', 'round-ended']);
      }
    });

    it('awards win-with-double bonus and pass-chain bonus when next player plays', () => {
      const rs = getPresetRuleSet('cinco-pontos-familia');
      const base = createGameV2([0, 1, 2, 3], 'individual', rs, mulberry32(1));
      const board: GameStateV2['board'] = {
        center: { pieceId: '6-6', flipped: false },
        spinner: true,
        arms: {
          left: [{ pieceId: '1-6', flipped: true }],
          right: [{ pieceId: '2-6', flipped: true }],
          up: [],
          down: [],
        },
      };
      const hands: Record<Seat, PieceId[]> = {
        0: ['1-1', '5-5'],
        1: ['3-4'], // cannot play on left(1), right(2), up(6), down(6) -> passes
        2: ['2-5', '0-3'], // plays 2-5 on right -> settles pass bonus +20 for seat 0
        3: ['2-4'], // cannot play on left(1), right(5), up(6), down(6) -> passes
      };
      const state: GameStateV2 = {
        ...base,
        turnSeat: 0,
        openingConstraint: null,
        board,
        hands,
        boneyard: withRemainingInBoneyard(hands, board),
      };

      const p0 = mustApply(state, { type: 'play', seat: 0, pieceId: '1-1', arm: 'left' });
      const p1 = mustApply(p0.state, { type: 'pass', seat: 1 });
      const p2 = mustApply(p1.state, { type: 'play', seat: 2, pieceId: '2-5', arm: 'right' });

      expect(p2.events).toContainEqual({
        type: 'bonus',
        seat: 0,
        team: null,
        kind: 'pass',
        points: 20,
      });
      expect(p2.state.scores[0]!.points).toBe(20);

      // Seat 0 wins by playing 5-5 on right -> win-with-double +20!
      const p3 = mustApply(p2.state, { type: 'pass', seat: 3 });
      const win = mustApply(p3.state, { type: 'play', seat: 0, pieceId: '5-5', arm: 'right' });
      expect(win.state.phase).toBe('round-over');
      expect(win.events).toContainEqual({
        type: 'bonus',
        seat: 0,
        team: null,
        kind: 'win-with-double',
        points: 20,
      });
      const roundEnd = win.events.find((e) => e.type === 'round-ended');
      if (roundEnd?.type === 'round-ended') {
        expect(roundEnd.result.bonusTotals).toEqual({ 0: 40, 2: 20 });
      }
    });
  });

  describe('match.endsAtOnce behavior and tiebreaker rounds', () => {
    it('endsAtOnce=false: reaching targetPoints mid-round does NOT end match; tie at top triggers extra round', () => {
      const rs = getPresetRuleSet('cinco-pontos-familia');
      const base = createGameV2([0, 1], 'individual', rs, mulberry32(1));
      const board: GameStateV2['board'] = {
        center: { pieceId: '5-5', flipped: false },
        spinner: true,
        arms: {
          left: [{ pieceId: '1-5', flipped: true }],
          right: [{ pieceId: '2-5', flipped: true }],
          up: [],
          down: [],
        },
      };
      const hands: Record<Seat, PieceId[]> = {
        0: ['2-4', '3-3'], // plays 2-4 on right -> open ends: left=1, right=4 => 5 pts (95 -> 100 >= 100!)
        1: ['0-1'], // seat 1 will play 0-1 on left -> open ends: 0 + 4 = 4, and domino wins!
        2: [],
        3: [],
      };
      const midRoundState: GameStateV2 = {
        ...base,
        turnSeat: 0,
        openingConstraint: null,
        board,
        hands,
        scores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 95 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 90 },
        ],
        boneyard: withRemainingInBoneyard(hands, board),
      };

      const afterMidScore = mustApply(midRoundState, {
        type: 'play',
        seat: 0,
        pieceId: '2-4',
        arm: 'right',
      });
      // Reached 100 mid-round, but endsAtOnce=false so game continues!
      expect(afterMidScore.state.scores[0]!.points).toBe(100);
      expect(afterMidScore.state.phase).toBe('playing');
      expect(afterMidScore.events).toContainEqual({
        type: 'scored',
        seat: 0,
        team: null,
        points: 5,
        endsSum: 5,
      });
      expect(afterMidScore.events.find((e) => e.type === 'game-ended')).toBeUndefined();

      // Seat 1 wins round by domino: seat 0 still holds 5-5 (10 pips) -> seat 1 gets +10 => 90 + 10 = 100 -> TIE AT 100!
      const tieHands: Record<Seat, PieceId[]> = {
        0: ['3-3', '0-4'], // 10 pips (doesn't duplicate center 5-5)
        1: ['0-1'],
        2: [],
        3: [],
      };
      const tieSetup: GameStateV2 = {
        ...afterMidScore.state,
        hands: tieHands,
        boneyard: withRemainingInBoneyard(tieHands, afterMidScore.state.board),
      };
      const afterTie = mustApply(tieSetup, { type: 'play', seat: 1, pieceId: '0-1', arm: 'left' });
      expect(afterTie.state.scores[0]!.points).toBe(100);
      expect(afterTie.state.scores[1]!.points).toBe(100);
      // Tied at top >= 100 -> round-over (extra tiebreaker round!), NOT game-over!
      expect(afterTie.state.phase).toBe('round-over');
      expect(afterTie.events.find((e) => e.type === 'game-ended')).toBeUndefined();

      // Start extra tiebreaker round and let seat 1 score to break tie
      const tiebreaker = mustStartNextRound(afterTie.state, mulberry32(3));
      expect(tiebreaker.state.phase).toBe('playing');
      expect(tiebreaker.state.round).toBe(2);
    });

    it('endsAtOnce=true: reaching targetPoints mid-round ends match immediately', () => {
      const rs = getPresetRuleSet('cinco-pontos-mvp');
      const base = createGameV2([0, 1], 'individual', rs, mulberry32(1));
      const board: GameStateV2['board'] = {
        center: { pieceId: '1-5', flipped: false }, // left=1, right=5
        spinner: false,
        arms: { left: [], right: [], up: [], down: [] },
      };
      const hands: Record<Seat, PieceId[]> = {
        0: ['4-5', '0-2'], // plays 4-5 on right -> ends 1 + 4 = 5 pts (95 -> 100)
        1: ['0-1', '2-3'],
        2: [],
        3: [],
      };
      const state: GameStateV2 = {
        ...base,
        turnSeat: 0,
        openingConstraint: null,
        board,
        hands,
        scores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 95 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 80 },
        ],
        boneyard: withRemainingInBoneyard(hands, board),
      };

      const res = mustApply(state, { type: 'play', seat: 0, pieceId: '4-5', arm: 'right' });
      expect(res.state.phase).toBe('game-over');
      expect(res.state.turnSeat).toBeNull();
      expect(res.state.winners).toEqual([0]);
      expect(res.state.endReason).toBe('target');
      expect(res.events).toContainEqual({
        type: 'game-ended',
        winners: [0],
        finalScores: res.state.scores,
        reason: 'target',
      });
    });
  });

  describe('endGameByAbandonV2, piece conservation, and JSON round-trip', () => {
    it('endGameByAbandonV2 handles pairs and individual modes', () => {
      const pairsState = createGameV2(
        [0, 1, 2, 3],
        'pairs',
        PRESET_CINCO_PONTOS_FAMILIA,
        mulberry32(12),
      );
      const abandonedPairs = endGameByAbandonV2(pairsState, 2);
      expect(abandonedPairs.state.phase).toBe('game-over');
      expect(abandonedPairs.state.winners).toEqual([1, 3]);
      expect(abandonedPairs.state.endReason).toBe('abandoned');
      expect(abandonedPairs.state.abandonedBy).toBe(2);

      const twoPlayerState = createGameV2(
        [0, 1],
        'individual',
        PRESET_CINCO_PONTOS_FAMILIA,
        mulberry32(12),
      );
      const abandoned2p = endGameByAbandonV2(twoPlayerState, 0);
      expect(abandoned2p.state.winners).toEqual([1]);
    });

    it('preserves 28-piece conservation and JSON round-trip serialization across scripted gameplay', () => {
      let state = createGameV2(
        [0, 1, 2, 3],
        'pairs',
        PRESET_CINCO_PONTOS_FAMILIA,
        mulberry32(2026),
      );

      // Play 2 full rounds (or until game-over) with deterministic legal picks and JSON round-trip every step
      for (let step = 0; step < 80 && state.phase !== 'game-over'; step++) {
        // Round-trip serialize & restore
        const restored = JSON.parse(JSON.stringify(state)) as GameStateV2;
        expect(restored).toEqual(state);
        assertPieceConservation(restored);

        if (restored.phase === 'round-over') {
          state = mustStartNextRound(restored, mulberry32(3000 + step)).state;
          continue;
        }

        const seat = restored.turnSeat as Seat;
        const legal = getLegalActionsV2(restored, seat);
        if (legal.plays.length > 0) {
          const play = legal.plays[0]!;
          state = mustApply(restored, {
            type: 'play',
            seat,
            pieceId: play.pieceId,
            arm: play.arms[0]!,
          }).state;
        } else if (legal.canDraw) {
          state = mustApply(restored, { type: 'draw', seat }).state;
        } else {
          state = mustApply(restored, { type: 'pass', seat }).state;
        }
      }

      assertPieceConservation(state);
      expect(state.seq).toBeGreaterThan(10);
    });
  });
});
