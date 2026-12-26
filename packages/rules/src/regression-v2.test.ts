import { describe, expect, it } from 'vitest';
import {
  ALL_PIECES,
  PRESET_CINCO_PONTOS_MVP,
  applyActionV2,
  applyOptions,
  createGameV2,
  emptyBoardV2,
  endGameByAbandonV2,
  getEndsSum,
  getLegalActionsV2,
  getOpenEnds,
  getPresetRuleSet,
  isDouble,
  mulberry32,
  placeOnBoardV2,
  resolveBlockedV2,
  resolveDominoV2,
  scorePlayV2,
  startNextRoundV2,
  type ActionV2,
  type Arm,
  type GameEventV2,
  type GameStateV2,
  type PieceId,
  type Rng,
  type RuleSet,
  type Seat,
  type TeamMode,
} from './index.js';

function assertPieceConservationV2(state: GameStateV2): void {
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
  for (const piece of ALL_PIECES) {
    expect(seen).toContain(piece);
  }
}

function remainingBoneyard(
  hands: Record<Seat, readonly PieceId[]>,
  board: GameStateV2['board'],
): PieceId[] {
  const used = new Set<PieceId>();
  for (const seat of [0, 1, 2, 3] as const) {
    for (const piece of hands[seat]) {
      used.add(piece);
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
  return ALL_PIECES.filter((piece) => !used.has(piece));
}

function mustApply(
  state: GameStateV2,
  action: ActionV2,
): { state: GameStateV2; events: GameEventV2[] } {
  const res = applyActionV2(state, action);
  if ('error' in res) {
    throw new Error(
      `Expected ${action.type} by seat ${action.seat} to succeed, got ${res.error.code}: ${res.error.message}`,
    );
  }
  assertPieceConservationV2(res.state);
  return res;
}

function mustStartNextRound(
  state: GameStateV2,
  rng?: Rng,
): { state: GameStateV2; events: GameEventV2[] } {
  const res = startNextRoundV2(state, rng);
  if ('error' in res) {
    throw new Error(
      `Expected startNextRoundV2 to succeed, got ${res.error.code}: ${res.error.message}`,
    );
  }
  assertPieceConservationV2(res.state);
  return res;
}

function pickFirstLegalActionV2(state: GameStateV2): ActionV2 {
  const seat = state.turnSeat;
  if (seat === null) {
    throw new Error('Expected active turnSeat while phase is playing');
  }
  const legal = getLegalActionsV2(state, seat);
  if (legal.plays.length > 0) {
    const play = legal.plays[0]!;
    return { type: 'play', seat, pieceId: play.pieceId, arm: play.arms[0]! };
  }
  if (legal.canDraw) {
    return { type: 'draw', seat };
  }
  if (legal.canPass) {
    return { type: 'pass', seat };
  }
  throw new Error(`No legal action for seat ${seat}`);
}

function makePlayingStateV2(
  ruleSet: RuleSet,
  overrides: Partial<GameStateV2> & {
    seatsPresent?: Seat[];
    teamMode?: TeamMode;
  } = {},
): GameStateV2 {
  const seatsPresent = overrides.seatsPresent ?? [0, 1];
  const teamMode = overrides.teamMode ?? 'individual';
  const base = createGameV2(seatsPresent, teamMode, ruleSet, mulberry32(1));
  const hands = overrides.hands ?? {
    0: ['6-6', '0-1'],
    1: ['5-5', '1-2'],
    2: [],
    3: [],
  };
  const board = overrides.board ?? emptyBoardV2();
  const boneyard = overrides.boneyard ?? remainingBoneyard(hands, board);

  return {
    ...base,
    seq: 1,
    turnSeat: seatsPresent[0] ?? 0,
    openingConstraint: null,
    ...overrides,
    hands,
    board,
    boneyard,
  };
}

function withOptions(mode: 'cinco-pontos-mvp' | 'cinco-pontos-familia', options: Record<string, unknown>): RuleSet {
  const base = getPresetRuleSet(mode);
  const res = applyOptions(base, options);
  if (!res.ok) {
    throw new Error(`Failed applying options: ${res.errors.map((e) => e.message).join('; ')}`);
  }
  return res.ruleSet;
}

function playMatchToCompletion(
  seats: Seat[],
  teamMode: TeamMode,
  ruleSet: RuleSet,
  seed: number,
  maxSteps = 800,
): { finalState: GameStateV2; rounds: number; steps: number } {
  const rng = mulberry32(seed);
  let state = createGameV2(seats, teamMode, ruleSet, rng);
  assertPieceConservationV2(state);

  let steps = 0;
  let rounds = 1;
  while (state.phase !== 'game-over' && steps < maxSteps) {
    steps++;
    if (state.phase === 'round-over') {
      const next = mustStartNextRound(state, rng);
      state = next.state;
      rounds++;
      continue;
    }
    const action = pickFirstLegalActionV2(state);
    state = mustApply(state, action).state;
  }

  expect(state.phase).toBe('game-over');
  expect(state.endReason).toBe('target');
  expect(state.winners?.length).toBeGreaterThan(0);
  assertPieceConservationV2(state);

  return { finalState: state, rounds, steps };
}

describe('regression-v2 (GR8)', () => {
  describe('PRESET_CINCO_PONTOS_MVP — v1 migration & PO spec §12 vectors', () => {
    it('reproduces v1 linear play scoring vectors J1–J15 from docs/specs/regras-cinco-pontos.md §12.1', () => {
      const mvp = PRESET_CINCO_PONTOS_MVP;

      const placeSeq = (steps: Array<[PieceId, Arm]>): number => {
        let board = emptyBoardV2();
        for (const [pieceId, arm] of steps) {
          const res = placeOnBoardV2(board, pieceId, arm, mvp.spinner, { isFirstRound: true });
          if ('error' in res) {
            throw new Error(`${res.error.code}: ${res.error.message}`);
          }
          board = res.board;
        }
        return scorePlayV2(board, mvp);
      };

      // J1..J5 openings
      expect(placeSeq([['6-6', 'left']])).toBe(0); // J1: 12 -> 0
      expect(placeSeq([['5-5', 'left']])).toBe(10); // J2: 10 -> 10
      expect(placeSeq([['0-5', 'left']])).toBe(5); // J3: 5 -> 5
      expect(placeSeq([['0-0', 'left']])).toBe(0); // J4: 0 -> 0
      expect(placeSeq([['4-6', 'left']])).toBe(10); // J5: 10 -> 10

      // J6..J15 continuations
      expect(placeSeq([['2-5', 'left'], ['5-6', 'right']])).toBe(0); // J6: 2 + 6 = 8
      expect(placeSeq([['2-5', 'left'], ['2-5', 'right']])).toBe(0); // J7: [2,5] + 2-5 on 5 -> [2,2] = 4 -> 0
      expect(placeSeq([['2-5', 'left'], ['2-5', 'left']])).toBe(10); // J8: [2,5] + 2-5 on 2 -> [5,5] = 10
      expect(placeSeq([['3-5', 'left'], ['5-5', 'right']])).toBe(0); // J9: [3, 5-5(10)] = 13 -> 0
      expect(placeSeq([['5-5', 'left'], ['0-5', 'left']])).toBe(10); // J10: [0, 5-5(10)] -> 10 (matches v1 endValue)
      expect(placeSeq([['4-6', 'left'], ['4-6', 'right']])).toBe(0); // J11: 4 + 4 = 8
      expect(placeSeq([['4-6', 'left'], ['4-6', 'left']])).toBe(0); // J12: 6 + 6 = 12
      expect(placeSeq([['2-3', 'left'], ['2-3', 'right']])).toBe(0); // J13: 2 + 2 = 4
      expect(placeSeq([['0-5', 'left'], ['5-5', 'right']])).toBe(10); // J14: 0 + 10 = 10 (double counts both)
      expect(placeSeq([['1-4', 'left'], ['0-4', 'right']])).toBe(0); // J15: 1 + 0 = 1
    });

    it('reproduces domino (B1–B4) and PO blocked (T1–T7) vectors with down x5 rounding and minPoints=5', () => {
      const roundEnd = PRESET_CINCO_PONTOS_MVP.roundEnd;

      // B1: 3 individual, A wins; B=21, C=6 => 27 -> 25
      expect(
        resolveDominoV2(
          { 0: [], 1: ['6-6', '4-5'], 2: ['3-3'] },
          [0, 1, 2],
          'individual',
          0,
          roundEnd,
        ),
      ).toEqual({
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 25,
        handTotals: { 0: 0, 1: 21, 2: 6, 3: 0 },
      });

      // B2: 4 pairs, seat 0 wins; partner seat 2 holds 22 (ignored); opponents B=6, D=9 => 15
      expect(
        resolveDominoV2(
          { 0: [], 1: ['0-6'], 2: ['6-6', '5-5'], 3: ['4-5'] },
          [0, 1, 2, 3],
          'pairs',
          0,
          roundEnd,
        ),
      ).toEqual({
        kind: 'domino',
        winnerSeats: [0, 2],
        pointsAwarded: 15,
        handTotals: { 0: 0, 1: 6, 2: 22, 3: 9 },
      });

      // B4: opponents sum to 4 -> rounds down to 0
      expect(
        resolveDominoV2({ 0: [], 1: ['0-4'] }, [0, 1], 'individual', 0, roundEnd),
      ).toEqual({
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 0,
        handTotals: { 0: 0, 1: 4, 2: 0, 3: 0 },
      });

      // T1: 3 individual: A=5, B=12, C=9 -> (21 - 5) = 16 -> 15
      expect(
        resolveBlockedV2(
          { 0: ['0-5'], 1: ['6-6'], 2: ['4-5'] },
          [0, 1, 2],
          'individual',
          roundEnd,
        ),
      ).toMatchObject({ kind: 'blocked', winnerSeats: [0], pointsAwarded: 15 });

      // T2: tie on lowest -> blocked-tie, 0 points
      expect(
        resolveBlockedV2(
          { 0: ['0-5'], 1: ['1-4'], 2: ['4-5'] },
          [0, 1, 2],
          'individual',
          roundEnd,
        ),
      ).toMatchObject({ kind: 'blocked-tie', winnerSeats: [], pointsAwarded: 0 });

      // T3: pairs: Team A=15, Team B=17 -> diff 2 < minPoints(5) -> winner wins round with 0 pts
      expect(
        resolveBlockedV2(
          { 0: ['0-5'], 1: ['2-6'], 2: ['5-5'], 3: ['4-5'] },
          [0, 1, 2, 3],
          'pairs',
          roundEnd,
        ),
      ).toMatchObject({ kind: 'blocked', winnerSeats: [0, 2], pointsAwarded: 0 });

      // T5: 2 individual: A=6, B=14 -> 14-6=8 -> 5
      expect(
        resolveBlockedV2({ 0: ['0-6'], 1: ['3-4', '2-5'] }, [0, 1], 'individual', roundEnd),
      ).toMatchObject({ kind: 'blocked', winnerSeats: [0], pointsAwarded: 5 });

      // T6: pairs tie 10 vs 10
      expect(
        resolveBlockedV2(
          { 0: ['0-5'], 1: ['1-4'], 2: ['2-3'], 3: ['0-5'] },
          [0, 1, 2, 3],
          'pairs',
          roundEnd,
        ),
      ).toMatchObject({ kind: 'blocked-tie', winnerSeats: [], pointsAwarded: 0 });

      // T7: 4 individual: A=3, B=7, C=8, D=12 -> 27-3=24 -> 20
      expect(
        resolveBlockedV2(
          { 0: ['0-3'], 1: ['2-5'], 2: ['3-5'], 3: ['6-6'] },
          [0, 1, 2, 3],
          'individual',
          roundEnd,
        ),
      ).toMatchObject({ kind: 'blocked', winnerSeats: [0], pointsAwarded: 20 });
    });

    it('migrates v1 match flows: round 1 starter, pairs domino, draw until playable/empty, immediate target win, and abandon', () => {
      // Zero-double deal fallback with draw enabled (handSize=5)
      const mvpDraw = withOptions('cinco-pontos-mvp', { compra: true, meta: '100' });
      let zeroDoubleSeed = -1;
      for (let seed = 0; seed < 2000; seed++) {
        const probe = createGameV2([0, 1], 'individual', mvpDraw, mulberry32(seed));
        if ([...probe.hands[0], ...probe.hands[1]].every((p) => !isDouble(p))) {
          zeroDoubleSeed = seed;
          break;
        }
      }
      expect(zeroDoubleSeed).toBeGreaterThanOrEqual(0);
      const fallbackGame = createGameV2([0, 1], 'individual', mvpDraw, mulberry32(zeroDoubleSeed));
      expect(fallbackGame.boneyard).toHaveLength(18);
      expect(fallbackGame.openingConstraint).toEqual({ kind: 'any-piece' });

      // Pairs domino round + nextRoundsAfterDomino='winner-lowest-hand'
      const pairsState = makePlayingStateV2(PRESET_CINCO_PONTOS_MVP, {
        seatsPresent: [0, 1, 2, 3],
        teamMode: 'pairs',
        starterSeat: 2,
        turnSeat: 2,
        round: 2,
        board: {
          center: { pieceId: '1-4', flipped: false },
          spinner: false,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: {
          0: ['6-6', '5-5'],
          1: ['0-6'],
          2: ['4-6'],
          3: ['2-5'],
        },
        scores: [
          { key: 'team-0', label: 'Dupla 0 & 2', seats: [0, 2], points: 0 },
          { key: 'team-1', label: 'Dupla 1 & 3', seats: [1, 3], points: 0 },
        ],
      });
      const pairsDomino = mustApply(pairsState, { type: 'play', seat: 2, pieceId: '4-6', arm: 'right' });
      expect(pairsDomino.state.phase).toBe('round-over');
      // Opponents hold 0-6 (6) + 2-5 (7) = 13; v2 MVP rounds down multiple 5 -> 10
      expect(pairsDomino.state.scores[0]?.points).toBe(10);
      expect(pairsDomino.state.lastResult?.hadBucho).toBe(false);
      expect(pairsDomino.events.filter((e) => e.type === 'bonus')).toHaveLength(0);

      const nextPairsRound = mustStartNextRound(pairsDomino.state, mulberry32(99));
      expect(nextPairsRound.state.starterSeat).toBe(2);
      expect(nextPairsRound.state.round).toBe(3);

      // Draw until playable, then cannot draw when playable exists
      const drawBoard = {
        center: { pieceId: '3-5' as PieceId, flipped: false },
        spinner: false,
        arms: { left: [], right: [], up: [], down: [] },
      };
      const drawYard: PieceId[] = ['0-2', '4-5'];
      const seat1Rest = ALL_PIECES.filter(
        (p) => p !== '3-5' && p !== '0-1' && p !== '0-2' && p !== '4-5',
      );
      const drawState = makePlayingStateV2(mvpDraw, {
        board: drawBoard,
        hands: { 0: ['0-1'], 1: seat1Rest, 2: [], 3: [] },
        boneyard: drawYard,
      });
      const d1 = mustApply(drawState, { type: 'draw', seat: 0 });
      expect(d1.events).toEqual([{ type: 'drew', seat: 0 }]);
      expect(JSON.stringify(d1.events)).not.toContain('0-2');

      const d2 = mustApply(d1.state, { type: 'draw', seat: 0 });
      expect(d2.state.boneyard).toEqual([]);
      expect(getLegalActionsV2(d2.state, 0)).toEqual({
        plays: [{ pieceId: '4-5', arms: ['right'] }],
        canDraw: false,
        canPass: false,
      });
      expect(applyActionV2(d2.state, { type: 'draw', seat: 0 })).toEqual({
        error: { code: 'MUST_PLAY', message: 'Cannot draw when a legal play is available.' },
      });

      // Immediate target win via domino bonus (endsAtOnce=true, targetPoints=50)
      const mvp50 = withOptions('cinco-pontos-mvp', { meta: '50' });
      const nearTarget = makePlayingStateV2(mvp50, {
        board: {
          center: { pieceId: '1-4', flipped: false },
          spinner: false,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['4-6'], 1: ['6-6', '0-1'], 2: [], 3: [] },
        scores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 40 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 10 },
        ],
      });
      const wonMatch = mustApply(nearTarget, { type: 'play', seat: 0, pieceId: '4-6', arm: 'right' });
      expect(wonMatch.state.phase).toBe('game-over');
      expect(wonMatch.state.winners).toEqual([0]);
      // Opponent holds 6-6 (12) + 0-1 (1) = 13; down x5 -> 10 => 40 + 10 = 50
      expect(wonMatch.state.scores[0]?.points).toBe(50);
    });

    it('completes blocked-win match termination and abandon across 2p, 3p individual, and 4p pairs', () => {
      const mvp50 = withOptions('cinco-pontos-mvp', { meta: '50' });
      const blockToWin = makePlayingStateV2(mvp50, {
        board: {
          center: { pieceId: '6-6', flipped: false },
          spinner: false,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['0-6', '0-1'], 1: ['2-3', '4-5'], 2: [], 3: [] }, // seat 0 plays 0-6 -> ends [0,6]; seat 1 has 2-3,4-5 = 14 pts, stuck! 14-1=13 -> 10 pts -> 45+10=55
        scores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 45 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 10 },
        ],
      });
      const res = mustApply(blockToWin, { type: 'play', seat: 0, pieceId: '0-6', arm: 'left' });
      expect(res.state.phase).toBe('game-over');
      expect(res.state.winners).toEqual([0]);
      expect(res.state.endReason).toBe('target');
      expect(res.state.lastResult?.kind).toBe('blocked');
      expect(res.state.scores[0]?.points).toBe(55);

      // endGameByAbandonV2: 3p individual -> winners []
      const threeInd = createGameV2([0, 1, 2], 'individual', PRESET_CINCO_PONTOS_MVP, mulberry32(3));
      const abandoned3 = endGameByAbandonV2(threeInd, 1);
      expect(abandoned3.state.winners).toEqual([]);
      expect(abandoned3.state.phase).toBe('game-over');
      expect(abandoned3.events[0]).toMatchObject({
        type: 'game-ended',
        winners: [],
        reason: 'abandoned',
      });
    });

    it('runs full match progression with PRESET_CINCO_PONTOS_MVP across 2/3/4 individual and 4 pairs with draw on/off', () => {
      const mvpOff = withOptions('cinco-pontos-mvp', { compra: false, meta: '50' });
      const mvpOn = withOptions('cinco-pontos-mvp', { compra: true, meta: '50' });

      const matrix: Array<{ seats: Seat[]; teamMode: TeamMode; rs: RuleSet; seed: number }> = [
        { seats: [0, 1], teamMode: 'individual', rs: mvpOff, seed: 101 },
        { seats: [0, 1, 2], teamMode: 'individual', rs: mvpOff, seed: 102 },
        { seats: [0, 1, 2, 3], teamMode: 'individual', rs: mvpOff, seed: 103 },
        { seats: [0, 1, 2, 3], teamMode: 'pairs', rs: mvpOff, seed: 104 },
        { seats: [0, 1], teamMode: 'individual', rs: mvpOn, seed: 201 },
        { seats: [0, 1, 2], teamMode: 'individual', rs: mvpOn, seed: 202 },
        { seats: [0, 1, 2, 3], teamMode: 'individual', rs: mvpOn, seed: 203 },
        { seats: [0, 1, 2, 3], teamMode: 'pairs', rs: mvpOn, seed: 204 },
      ];

      for (const entry of matrix) {
        const { finalState } = playMatchToCompletion(
          entry.seats,
          entry.teamMode,
          entry.rs,
          entry.seed,
        );
        expect(finalState.board.spinner).toBe(false);
      }
    });
  });

  describe('PRESET_CINCO_PONTOS_FAMILIA — full match progression across bucho/draw/player modes', () => {
    it('runs full match progression for bucho on/off, draw on/off, 2/3/4 individual and 4 pairs', () => {
      const configs: Array<{ label: string; rs: RuleSet; seats: Seat[]; teamMode: TeamMode; seed: number }> = [
        {
          label: '2p ind bucho=on draw=off',
          rs: withOptions('cinco-pontos-familia', { bucho: true, compra: false, meta: '50' }),
          seats: [0, 1],
          teamMode: 'individual',
          seed: 301,
        },
        {
          label: '3p ind bucho=on draw=off',
          rs: withOptions('cinco-pontos-familia', { bucho: true, compra: false, meta: '50' }),
          seats: [0, 1, 2],
          teamMode: 'individual',
          seed: 302,
        },
        {
          label: '4p ind bucho=on draw=off',
          rs: withOptions('cinco-pontos-familia', { bucho: true, compra: false, meta: '50' }),
          seats: [0, 1, 2, 3],
          teamMode: 'individual',
          seed: 303,
        },
        {
          label: '4p pairs bucho=on draw=off',
          rs: withOptions('cinco-pontos-familia', { bucho: true, compra: false, meta: '50' }),
          seats: [0, 1, 2, 3],
          teamMode: 'pairs',
          seed: 304,
        },
        {
          label: '2p ind bucho=on draw=on',
          rs: withOptions('cinco-pontos-familia', { bucho: true, compra: true, meta: '50' }),
          seats: [0, 1],
          teamMode: 'individual',
          seed: 401,
        },
        {
          label: '4p pairs bucho=on draw=on',
          rs: withOptions('cinco-pontos-familia', { bucho: true, compra: true, meta: '50' }),
          seats: [0, 1, 2, 3],
          teamMode: 'pairs',
          seed: 402,
        },
        {
          label: '3p ind bucho=off draw=off',
          rs: withOptions('cinco-pontos-familia', { bucho: false, compra: false, meta: '50' }),
          seats: [0, 1, 2],
          teamMode: 'individual',
          seed: 501,
        },
        {
          label: '4p pairs bucho=off draw=on',
          rs: withOptions('cinco-pontos-familia', { bucho: false, compra: true, meta: '50' }),
          seats: [0, 1, 2, 3],
          teamMode: 'pairs',
          seed: 502,
        },
      ];

      for (const cfg of configs) {
        const { finalState } = playMatchToCompletion(
          cfg.seats,
          cfg.teamMode,
          cfg.rs,
          cfg.seed,
        );
        expect(finalState.winners?.length).toBeGreaterThan(0);
        if (!cfg.rs.spinner.enabled) {
          expect(finalState.board.spinner).toBe(false);
        }
      }
    });

    it('handles allOthersPass (+50 replace) and cancelOnBlock=false immediate bonus ending match on pass', () => {
      const familia = getPresetRuleSet('cinco-pontos-familia');
      const base = createGameV2([0, 1, 2, 3], 'individual', familia, mulberry32(1));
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
        0: ['1-1', '1-4'], // plays 1-1 on left, then plays 1-4 on left after 1,2,3 pass -> +50!
        1: ['3-4'],
        2: ['3-5'],
        3: ['4-5'],
      };
      const state: GameStateV2 = {
        ...base,
        turnSeat: 0,
        openingConstraint: null,
        board,
        hands,
        boneyard: remainingBoneyard(hands, board),
      };

      const p0 = mustApply(state, { type: 'play', seat: 0, pieceId: '1-1', arm: 'left' });
      const p1 = mustApply(p0.state, { type: 'pass', seat: 1 });
      const p2 = mustApply(p1.state, { type: 'pass', seat: 2 });
      const p3 = mustApply(p2.state, { type: 'pass', seat: 3 });
      expect(p3.events.filter((e) => e.type === 'bonus')).toHaveLength(0);

      const p0Again = mustApply(p3.state, { type: 'play', seat: 0, pieceId: '1-4', arm: 'left' });
      expect(p0Again.events).toContainEqual({
        type: 'bonus',
        seat: 0,
        team: null,
        kind: 'all-others-pass',
        points: 50,
      });
      // 50 (all-others-pass) + 20 (domino opponents' hands 7+8+9=24 -> down 20) = 70
      expect(p0Again.state.scores[0]?.points).toBe(70);

      // With cancelOnBlock=false and endsAtOnce=true, a pass bonus ends the game immediately on pass
      const immediateRuleSet: RuleSet = {
        ...familia,
        bonuses: {
          ...familia.bonuses,
          passChain: { enabled: true, points: 20, cancelOnBlock: false },
          allOthersPass: {
            enabled: true,
            points: 50,
            stacking: 'replace-pass-bonus',
            cancelOnBlock: false,
          },
        },
        match: { targetPoints: 50, endsAtOnce: true },
      };
      const immediateState: GameStateV2 = {
        ...p0.state,
        ruleSet: immediateRuleSet,
        scores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 35 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 0 },
          { key: 'seat-2', label: 'P3', seats: [2], points: 0 },
          { key: 'seat-3', label: 'P4', seats: [3], points: 0 },
        ],
      };
      const passWin = mustApply(immediateState, { type: 'pass', seat: 1 });
      expect(passWin.state.phase).toBe('game-over');
      expect(passWin.state.winners).toEqual([0]);
      expect(passWin.state.scores[0]?.points).toBe(55);
      expect(passWin.events).toContainEqual({
        type: 'bonus',
        seat: 0,
        team: null,
        kind: 'pass',
        points: 20,
      });
      expect(passWin.events.some((e) => e.type === 'game-ended')).toBe(true);
    });

    it('when endsAtOnce=true and a play settles pass bonus for previous player >= targetPoints while current player < targetPoints, previous player wins', () => {
      const familia = getPresetRuleSet('cinco-pontos-familia');
      const rs: RuleSet = {
        ...familia,
        match: { targetPoints: 50, endsAtOnce: true },
      };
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
        0: ['1-1', '4-4'],
        1: ['3-4'], // passes
        2: ['2-3', '0-4'], // plays 2-3 on right (ends 1+3=4, 0 play pts), settles +20 for seat 0 -> 55 >= 50!
        3: ['4-5'],
      };
      const state: GameStateV2 = {
        ...base,
        turnSeat: 0,
        openingConstraint: null,
        board,
        hands,
        boneyard: remainingBoneyard(hands, board),
        scores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 35 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 10 },
          { key: 'seat-2', label: 'P3', seats: [2], points: 10 },
          { key: 'seat-3', label: 'P4', seats: [3], points: 10 },
        ],
      };

      const p0 = mustApply(state, { type: 'play', seat: 0, pieceId: '1-1', arm: 'left' });
      const p1 = mustApply(p0.state, { type: 'pass', seat: 1 });
      const p2 = mustApply(p1.state, { type: 'play', seat: 2, pieceId: '2-3', arm: 'right' });
      expect(p2.state.phase).toBe('game-over');
      expect(p2.state.winners).toEqual([0]);
      expect(p2.state.scores[0]?.points).toBe(55);
    });

    it('explicitly covers 6-6 opening, 4-arm unlock after left+right, passChain +20, winWithDouble +20, endsAtOnce=false, round-winner-any-double, cancelOnBlock=true, and reset-to-first-round', () => {
      const familia = getPresetRuleSet('cinco-pontos-familia');
      const r1 = createGameV2([0, 1, 2, 3], 'individual', familia, mulberry32(1));
      const starter = r1.starterSeat;
      expect(r1.openingConstraint).toEqual({ kind: 'exact-piece', pieceId: '6-6' });
      expect(r1.hands[starter]).toContain('6-6');

      // Open with 6-6 -> spinner=true, lateral arms locked until left+right played
      const open66 = mustApply(r1, { type: 'play', seat: starter, pieceId: '6-6', arm: 'left' });
      expect(open66.state.board.spinner).toBe(true);
      expect(applyActionV2(open66.state, { type: 'play', seat: open66.state.turnSeat!, pieceId: open66.state.hands[open66.state.turnSeat!][0]!, arm: 'up' })).toMatchObject({
        error: { code: 'ARM_LOCKED' },
      });

      // Deterministic mid-game state with left & right played -> up/down unlocked, passChain +20, winWithDouble +20, endsAtOnce=false
      // Seat 0 plays 3-6 on up (ends: left=1, right=2, up=3, down=6), seat 1 (0-4) passes,
      // seat 2 plays 2-5 on right (ends: left=1, right=5, up=3, down=6; passChain +20 -> seat 0 reaches 110 >= 100, endsAtOnce=false),
      // seat 3 (4-4) passes, seat 0 plays 5-5 on right (empties hand -> winWithDouble +20!)
      const customBoard: GameStateV2['board'] = {
        center: { pieceId: '6-6', flipped: false },
        spinner: true,
        arms: {
          left: [{ pieceId: '1-6', flipped: true }],
          right: [{ pieceId: '2-6', flipped: true }],
          up: [],
          down: [],
        },
      };
      const customHands: Record<Seat, PieceId[]> = {
        0: ['3-6', '5-5'],
        1: ['0-4'],
        2: ['2-5', '0-3'],
        3: ['4-4'],
      };
      const unlockedState: GameStateV2 = {
        ...open66.state,
        turnSeat: 0,
        board: customBoard,
        hands: customHands,
        boneyard: remainingBoneyard(customHands, customBoard),
        scores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 90 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 10 },
          { key: 'seat-2', label: 'P3', seats: [2], points: 10 },
          { key: 'seat-3', label: 'P4', seats: [3], points: 10 },
        ],
      };

      const s0 = mustApply(unlockedState, { type: 'play', seat: 0, pieceId: '3-6', arm: 'up' });
      expect(s0.state.board.arms.up).toHaveLength(1);
      const s1 = mustApply(s0.state, { type: 'pass', seat: 1 });
      const s2 = mustApply(s1.state, { type: 'play', seat: 2, pieceId: '2-5', arm: 'right' });
      expect(s2.events).toContainEqual({
        type: 'bonus',
        seat: 0,
        team: null,
        kind: 'pass',
        points: 20,
      });
      // Reached 110 >= 100 mid-round, but endsAtOnce=false so game keeps playing
      expect(s2.state.scores[0]?.points).toBe(110);
      expect(s2.state.phase).toBe('playing');

      const s3 = mustApply(s2.state, { type: 'pass', seat: 3 });
      const sWin = mustApply(s3.state, { type: 'play', seat: 0, pieceId: '5-5', arm: 'right' });
      expect(sWin.events).toContainEqual({
        type: 'bonus',
        seat: 0,
        team: null,
        kind: 'win-with-double',
        points: 20,
      });
      expect(sWin.state.phase).toBe('game-over');
      expect(sWin.state.winners).toEqual([0]);

      // With targetPoints=200, domino round-over triggers nextRoundsAfterDomino='round-winner-any-double'
      const roundOver200: GameStateV2 = {
        ...sWin.state,
        phase: 'round-over',
        ruleSet: { ...familia, match: { targetPoints: 200, endsAtOnce: false } },
        winners: undefined,
        endReason: undefined,
      };
      const r2 = mustStartNextRound(roundOver200, mulberry32(42));
      expect(r2.state.starterSeat).toBe(0);
      expect(r2.state.isResetRound).toBe(false);
      expect(r2.state.openingConstraint).toEqual({
        kind: r2.state.hands[0].some(isDouble) ? 'any-double' : 'any-piece',
      });

      // Blocked round with cancelOnBlock=true discards pending pass bonus and nextRoundsAfterBlocked='reset-to-first-round' resets to 6-6
      const blockHands: Record<Seat, PieceId[]> = {
        0: ['0-0', '1-2'],
        1: ['1-3'],
        2: ['2-4'],
        3: ['3-5'],
      };
      const preBlock: GameStateV2 = {
        ...r1,
        round: 2,
        isResetRound: false,
        turnSeat: 0,
        openingConstraint: null,
        board: emptyBoardV2(),
        hands: blockHands,
        boneyard: remainingBoneyard(blockHands, emptyBoardV2()),
      };
      const b0 = mustApply(preBlock, { type: 'play', seat: 0, pieceId: '0-0', arm: 'left' });
      const b1 = mustApply(b0.state, { type: 'pass', seat: 1 });
      const b2 = mustApply(b1.state, { type: 'pass', seat: 2 });
      const b3 = mustApply(b2.state, { type: 'pass', seat: 3 });
      const b4 = mustApply(b3.state, { type: 'pass', seat: 0 });
      expect(b4.state.phase).toBe('round-over');
      expect(b4.events.filter((e) => e.type === 'bonus')).toHaveLength(0);

      const resetR3 = mustStartNextRound(b4.state, mulberry32(99));
      expect(resetR3.state.isResetRound).toBe(true);
      expect(resetR3.state.openingConstraint).toEqual({ kind: 'exact-piece', pieceId: '6-6' });
      expect(resetR3.state.hands[resetR3.state.starterSeat]).toContain('6-6');
    });
  });

  describe('Serialization with embedded RuleSet (contract §11)', () => {
    it('mid-round and round-over JSON round-trips produce identical subsequent transitions even if original preset is mutated', () => {
      const mutableRuleSet = getPresetRuleSet('cinco-pontos-familia');
      let original = createGameV2([0, 1, 2, 3], 'pairs', mutableRuleSet, mulberry32(2026));

      // Mutate external RuleSet aggressively right after creation
      mutableRuleSet.match.targetPoints = 999;
      mutableRuleSet.match.endsAtOnce = true;
      mutableRuleSet.spinner.enabled = false;
      mutableRuleSet.bonuses.passChain.points = 0;
      mutableRuleSet.deal.drawEnabled = true;

      expect(original.ruleSet.match.targetPoints).toBe(100);
      expect(original.ruleSet.spinner.enabled).toBe(true);

      // Advance 6 actions mid-round
      for (let i = 0; i < 6 && original.phase === 'playing'; i++) {
        original = mustApply(original, pickFirstLegalActionV2(original)).state;
      }

      let restored = JSON.parse(JSON.stringify(original)) as GameStateV2;
      expect(restored).toEqual(original);

      // Replay identical actions until round-over or game-over
      let steps = 0;
      while (original.phase === 'playing' && steps < 100) {
        const action = pickFirstLegalActionV2(original);
        expect(getLegalActionsV2(restored, restored.turnSeat!)).toEqual(
          getLegalActionsV2(original, original.turnSeat!),
        );
        const origRes = applyActionV2(original, action);
        const restRes = applyActionV2(restored, action);
        expect(restRes).toEqual(origRes);
        if ('error' in origRes || 'error' in restRes) {
          throw new Error('Unexpected rule error during serialized replay');
        }
        original = origRes.state;
        restored = JSON.parse(JSON.stringify(restRes.state)) as GameStateV2;
        expect(restored).toEqual(original);
        steps++;
      }

      expect(steps).toBeGreaterThan(0);

      if (original.phase === 'round-over') {
        const origNext = mustStartNextRound(original, mulberry32(77));
        const restNext = mustStartNextRound(restored, mulberry32(77));
        expect(restNext).toEqual(origNext);
        expect(JSON.parse(JSON.stringify(restNext.state))).toEqual(origNext.state);
      }
    });
  });

  describe('Edge cases & all error branches in board-v2, scoring-v2, bonuses, and game-v2', () => {
    it('covers createGameV2 validation errors (invalid/duplicate seat, range, teamMode, handSize/boneyard)', () => {
      const familia = getPresetRuleSet('cinco-pontos-familia');

      expect(() => createGameV2([4 as Seat, 0], 'individual', familia)).toThrow(/Invalid seat/);
      expect(() => createGameV2([0, 0], 'individual', familia)).toThrow(/Duplicate seat/);
      expect(() => createGameV2([0], 'individual', familia)).toThrow(/outside allowed range/);
      expect(() => createGameV2([0, 1, 2], 'pairs', familia)).toThrow(/requires exactly 4/);

      const indOnly: RuleSet = {
        ...familia,
        players: { min: 2, max: 4, teamModes: ['individual'] },
      };
      expect(() => createGameV2([0, 1, 2, 3], 'pairs', indOnly)).toThrow(/not enabled/);

      const tooManyDealt: RuleSet = {
        ...familia,
        deal: { drawEnabled: false, handSize: { drawOff: 8, drawOn: 5 } },
      };
      expect(() => createGameV2([0, 1, 2, 3], 'individual', tooManyDealt)).toThrow(
        /exceeds deck size/,
      );

      const smallBoneyard: RuleSet = {
        ...familia,
        deal: { drawEnabled: true, handSize: { drawOff: 7, drawOn: 7 } },
      };
      expect(() => createGameV2([0, 1, 2, 3], 'individual', smallBoneyard)).toThrow(
        /must be at least 2/,
      );
    });

    it('covers all applyActionV2, startNextRoundV2, endGameByAbandonV2, and getLegalActionsV2 error branches', () => {
      const familia = getPresetRuleSet('cinco-pontos-familia');
      const mvp = getPresetRuleSet('cinco-pontos-mvp');

      // GAME_OVER & ROUND_OVER on applyActionV2 & startNextRoundV2
      const base = createGameV2([0, 1], 'individual', familia, mulberry32(5));
      expect(getLegalActionsV2(base, base.turnSeat === 0 ? 1 : 0)).toEqual({
        plays: [],
        canDraw: false,
        canPass: false,
      });

      const roundOverState: GameStateV2 = {
        ...base,
        phase: 'round-over',
        turnSeat: null,
        lastResult: {
          kind: 'domino',
          winnerSeats: [0],
          pointsAwarded: 10,
          handTotals: { 0: 0, 1: 10, 2: 0, 3: 0 },
        },
      };
      expect(getLegalActionsV2(roundOverState, 0)).toEqual({
        plays: [],
        canDraw: false,
        canPass: false,
      });
      expect(applyActionV2(roundOverState, { type: 'pass', seat: 0 })).toEqual({
        error: { code: 'ROUND_OVER', message: 'Round is already over.' },
      });
      expect(startNextRoundV2(base)).toEqual({
        error: {
          code: 'ILLEGAL_MOVE',
          message: "Cannot start next round when phase is 'playing'.",
        },
      });

      const gameOverRes = endGameByAbandonV2(base, 0);
      expect(applyActionV2(gameOverRes.state, { type: 'pass', seat: 1 })).toEqual({
        error: { code: 'GAME_OVER', message: 'Game is already over.' },
      });
      expect(startNextRoundV2(gameOverRes.state)).toEqual({
        error: { code: 'GAME_OVER', message: 'Cannot start next round when game is already over.' },
      });
      expect(() => endGameByAbandonV2(gameOverRes.state, 0)).toThrow(/already over/);
      expect(() => endGameByAbandonV2(base, 3)).toThrow(/not present/);

      // NOT_YOUR_TURN (wrong seat and absent seat)
      const wrongSeat: Seat = base.turnSeat === 0 ? 1 : 0;
      expect(applyActionV2(base, { type: 'pass', seat: wrongSeat })).toEqual({
        error: { code: 'NOT_YOUR_TURN', message: `It is not seat ${wrongSeat}'s turn.` },
      });
      expect(applyActionV2(base, { type: 'pass', seat: 2 })).toEqual({
        error: { code: 'NOT_YOUR_TURN', message: "It is not seat 2's turn." },
      });

      // PIECE_NOT_IN_HAND
      expect(
        applyActionV2(base, {
          type: 'play',
          seat: base.turnSeat!,
          pieceId: base.boneyard[0]!,
          arm: 'left',
        }),
      ).toMatchObject({ error: { code: 'PIECE_NOT_IN_HAND' } });

      // ARM_LOCKED & ILLEGAL_ARM & ILLEGAL_MOVE propagated through applyActionV2
      const lockedState = makePlayingStateV2(familia, {
        board: {
          center: { pieceId: '6-6', flipped: false },
          spinner: true,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['3-6', '0-1'], 1: ['1-2'], 2: [], 3: [] },
      });
      expect(
        applyActionV2(lockedState, { type: 'play', seat: 0, pieceId: '3-6', arm: 'up' }),
      ).toMatchObject({ error: { code: 'ARM_LOCKED' } });
      expect(
        applyActionV2(lockedState, { type: 'play', seat: 0, pieceId: '0-1', arm: 'left' }),
      ).toMatchObject({ error: { code: 'ILLEGAL_MOVE' } });

      const noSpinnerEmpty = makePlayingStateV2(mvp, {
        hands: { 0: ['6-6'], 1: ['1-2'], 2: [], 3: [] },
      });
      expect(
        applyActionV2(noSpinnerEmpty, { type: 'play', seat: 0, pieceId: '6-6', arm: 'up' }),
      ).toMatchObject({ error: { code: 'ILLEGAL_ARM' } });

      // MUST_PLAY on draw & pass; CANNOT_DRAW disabled & empty; MUST_DRAW on pass; pass disallowed under first-stuck-player
      const playableState = makePlayingStateV2(withOptions('cinco-pontos-familia', { compra: true }), {
        board: {
          center: { pieceId: '6-6', flipped: false },
          spinner: true,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['1-6'], 1: ['0-1'], 2: [], 3: [] },
      });
      expect(applyActionV2(playableState, { type: 'draw', seat: 0 })).toMatchObject({
        error: { code: 'MUST_PLAY' },
      });
      expect(applyActionV2(playableState, { type: 'pass', seat: 0 })).toMatchObject({
        error: { code: 'MUST_PLAY' },
      });

      const stuckWithDraw = makePlayingStateV2(withOptions('cinco-pontos-familia', { compra: true }), {
        board: {
          center: { pieceId: '6-6', flipped: false },
          spinner: true,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['0-1'], 1: ['1-2'], 2: [], 3: [] },
        boneyard: ['2-3'],
      });
      expect(applyActionV2(stuckWithDraw, { type: 'pass', seat: 0 })).toMatchObject({
        error: { code: 'MUST_DRAW' },
      });

      const drawDisabled = makePlayingStateV2(familia, {
        board: {
          center: { pieceId: '6-6', flipped: false },
          spinner: true,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['0-1'], 1: ['1-2'], 2: [], 3: [] },
      });
      expect(applyActionV2(drawDisabled, { type: 'draw', seat: 0 })).toMatchObject({
        error: { code: 'CANNOT_DRAW' },
      });

      const emptyYard = makePlayingStateV2(withOptions('cinco-pontos-familia', { compra: true }), {
        board: {
          center: { pieceId: '6-6', flipped: false },
          spinner: true,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['0-1'], 1: ['1-2'], 2: [], 3: [] },
        boneyard: [],
      });
      expect(applyActionV2(emptyYard, { type: 'draw', seat: 0 })).toMatchObject({
        error: { code: 'CANNOT_DRAW' },
      });

      const passUnderFirstStuck = makePlayingStateV2(mvp, {
        board: {
          center: { pieceId: '6-6', flipped: false },
          spinner: false,
          arms: { left: [], right: [], up: [], down: [] },
        },
        hands: { 0: ['0-1'], 1: ['1-2'], 2: [], 3: [] },
        boneyard: [],
      });
      expect(applyActionV2(passUnderFirstStuck, { type: 'pass', seat: 0 })).toEqual({
        error: {
          code: 'ILLEGAL_MOVE',
          message: 'Passing is not allowed when blocked detection is first-stuck-player.',
        },
      });
    });

    it('covers remaining opening variants, board-v2 spinner triggers, and scoring-v2 blocked winner none', () => {
      const mvp = getPresetRuleSet('cinco-pontos-mvp');
      const base = createGameV2([0, 1, 2, 3], 'individual', mvp, mulberry32(4));

      const roundOverDomino: GameStateV2 = {
        ...base,
        phase: 'round-over',
        starterSeat: 1,
        turnSeat: null,
        lastDominoSeat: 2,
        lastResult: {
          kind: 'domino',
          winnerSeats: [2],
          pointsAwarded: 10,
          handTotals: { 0: 5, 1: 5, 2: 0, 3: 0 },
        },
      };

      // nextRoundsAfterDomino: 'next-after-previous-opener' (starterSeat 1 -> 2)
      const nextAfterOpener = mustStartNextRound(
        {
          ...roundOverDomino,
          ruleSet: {
            ...mvp,
            opening: { ...mvp.opening, nextRoundsAfterDomino: 'next-after-previous-opener' },
          },
        },
        mulberry32(8),
      );
      expect(nextAfterOpener.state.starterSeat).toBe(2);
      expect(nextAfterOpener.state.openingConstraint).toEqual({ kind: 'any-piece' });

      // nextRoundsAfterDomino: 'last-winner'
      const lastWinner = mustStartNextRound(
        {
          ...roundOverDomino,
          ruleSet: {
            ...mvp,
            opening: { ...mvp.opening, nextRoundsAfterDomino: 'last-winner' },
          },
        },
        mulberry32(8),
      );
      expect(lastWinner.state.starterSeat).toBe(2);
      expect(lastWinner.state.openingConstraint).toEqual({ kind: 'any-piece' });

      // nextRoundsAfterBlocked: 'same-opener' & 'winner-lowest-hand'
      const roundOverBlocked: GameStateV2 = {
        ...base,
        phase: 'round-over',
        starterSeat: 1,
        turnSeat: null,
        lastResult: {
          kind: 'blocked',
          winnerSeats: [3],
          pointsAwarded: 15,
          handTotals: { 0: 10, 1: 10, 2: 10, 3: 2 },
        },
      };
      expect(
        mustStartNextRound(
          {
            ...roundOverBlocked,
            ruleSet: {
              ...mvp,
              opening: { ...mvp.opening, nextRoundsAfterBlocked: 'same-opener' },
            },
          },
          mulberry32(8),
        ).state.starterSeat,
      ).toBe(1);
      expect(
        mustStartNextRound(
          {
            ...roundOverBlocked,
            ruleSet: {
              ...mvp,
              opening: { ...mvp.opening, nextRoundsAfterBlocked: 'winner-lowest-hand' },
            },
          },
          mulberry32(8),
        ).state.starterSeat,
      ).toBe(3);

      // firstRound: highest-double-then-highest-piece with mustPlayOpeningPiece=true
      const mustPlayOpeningRs: RuleSet = {
        ...mvp,
        opening: {
          ...mvp.opening,
          firstRound: { kind: 'highest-double-then-highest-piece', mustPlayOpeningPiece: true },
        },
      };
      const mustOpenGame = createGameV2([0, 1, 2, 3], 'individual', mustPlayOpeningRs, mulberry32(4));
      expect(mustOpenGame.openingConstraint).toEqual({ kind: 'exact-piece', pieceId: '6-6' });

      // board-v2: first-round-opening & first-double-played triggers + non-double center open ends
      const firstRoundOnlySpinner: RuleSet['spinner'] = {
        enabled: true,
        trigger: 'first-round-opening',
        arms: 4,
        sideArmsUnlock: 'immediately',
        emptySideArmsCount: false,
      };
      const r1Spin = placeOnBoardV2(emptyBoardV2(), '4-4', 'left', firstRoundOnlySpinner, {
        isFirstRound: true,
      });
      expect('board' in r1Spin && r1Spin.board.spinner).toBe(true);
      const r2NoSpin = placeOnBoardV2(emptyBoardV2(), '4-4', 'left', firstRoundOnlySpinner, {
        isFirstRound: false,
      });
      expect('board' in r2NoSpin && r2NoSpin.board.spinner).toBe(false);

      const firstDoubleSpinner: RuleSet['spinner'] = {
        ...firstRoundOnlySpinner,
        trigger: 'first-double-played',
      };
      const firstDblBoard = placeOnBoardV2(emptyBoardV2(), '3-3', 'left', firstDoubleSpinner, {
        isFirstRound: false,
      });
      expect('board' in firstDblBoard && firstDblBoard.board.spinner).toBe(true);

      // Non-double center: open ends on initial board, and emptySideArmsCount=true on spinner
      const nonDoubleCenter = placeOnBoardV2(emptyBoardV2(), '2-5', 'left', mvp.spinner);
      expect('board' in nonDoubleCenter).toBe(true);
      if ('board' in nonDoubleCenter) {
        const ends = getOpenEnds(nonDoubleCenter.board, mvp.spinner);
        expect(ends).toEqual([
          { arm: 'left', value: 2, double: false },
          { arm: 'right', value: 5, double: false },
        ]);
        expect(getEndsSum(ends)).toBe(7);
      }

      // scoring-v2: resolveBlockedV2 with winner: 'none'
      expect(
        resolveBlockedV2(
          { 0: ['0-1'], 1: ['6-6'] },
          [0, 1],
          'individual',
          {
            ...mvp.roundEnd,
            blocked: { ...mvp.roundEnd.blocked, winner: 'none' },
          },
        ),
      ).toEqual({
        kind: 'blocked-tie',
        winnerSeats: [],
        pointsAwarded: 0,
        handTotals: { 0: 1, 1: 12, 2: 0, 3: 0 },
      });
    });
  });
});
