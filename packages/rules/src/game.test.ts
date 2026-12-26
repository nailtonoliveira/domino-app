import { describe, expect, it } from 'vitest';
import { emptyBoard } from './board.js';
import {
  DEFAULT_AIDS_CONFIG,
  PRESET_INDIVIDUAL,
  PRESET_INDIVIDUAL_COM_COMPRA,
  PRESET_PAIRS,
} from './config.js';
import {
  applyAction,
  createGame,
  endGameByAbandon,
  getLegalActions,
  startNextRound,
} from './game.js';
import { ALL_PIECES, mulberry32 } from './pieces.js';
import type { GameConfig, GameState, PieceId, Seat } from './types.js';

function assertPieceConservation(state: GameState): void {
  const all = [
    ...state.hands[0],
    ...state.hands[1],
    ...state.hands[2],
    ...state.hands[3],
    ...state.boneyard,
    ...state.board.chain.map((p) => p.pieceId),
  ];
  expect(all).toHaveLength(28);
  expect(new Set(all).size).toBe(28);
  for (const piece of ALL_PIECES) {
    expect(all).toContain(piece);
  }
}

function makePlayingState(overrides: Partial<GameState> = {}): GameState {
  const base: GameState = {
    schemaVersion: 1,
    seq: 1,
    phase: 'playing',
    round: 1,
    config: { ...PRESET_INDIVIDUAL, aids: { ...DEFAULT_AIDS_CONFIG } },
    seatsPresent: [0, 1],
    starterSeat: 0,
    turnSeat: 0,
    hands: {
      0: ['6-6', '0-1'],
      1: ['5-5', '1-2'],
      2: [],
      3: [],
    },
    boneyard: ALL_PIECES.filter(
      (p) => p !== '6-6' && p !== '0-1' && p !== '5-5' && p !== '1-2',
    ),
    board: emptyBoard(),
    scores: [
      { key: 'seat-0', label: 'P1', seats: [0], points: 0 },
      { key: 'seat-1', label: 'P2', seats: [1], points: 0 },
    ],
    consecutivePasses: 0,
  };
  return { ...base, ...overrides };
}

describe('game & turn state machine (A5)', () => {
  it('createGame validates config, normalizes seats, deals hands, and conserves 28 pieces', () => {
    expect(() => createGame([0, 1, 2], PRESET_PAIRS, mulberry32(1))).toThrow(
      /PAIRS_REQUIRES_4_PLAYERS/,
    );
    expect(() => createGame([0], PRESET_INDIVIDUAL, mulberry32(1))).toThrow(
      /PLAYERS_OUT_OF_RANGE/,
    );
    expect(() => createGame([0, 0], PRESET_INDIVIDUAL, mulberry32(1))).toThrow(
      /Duplicate seat/,
    );

    const state = createGame([3, 1, 0, 2], PRESET_PAIRS, mulberry32(42));
    expect(state.seatsPresent).toEqual([0, 1, 2, 3]);
    expect(state.round).toBe(1);
    expect(state.seq).toBe(0);
    expect(state.phase).toBe('playing');
    expect(state.hands[0]).toHaveLength(7);
    expect(state.hands[1]).toHaveLength(7);
    expect(state.hands[2]).toHaveLength(7);
    expect(state.hands[3]).toHaveLength(7);
    expect(state.boneyard).toHaveLength(0);
    assertPieceConservation(state);

    // Highest double in 4x7 deal must be 6-6 and held by starterSeat
    expect(state.hands[state.starterSeat]).toContain('6-6');
    expect(state.turnSeat).toBe(state.starterSeat);
    expect(getLegalActions(state, state.starterSeat)).toEqual({
      plays: [{ pieceId: '6-6', side: 'left' }],
      canDraw: false,
      canPass: false,
    });
  });

  it('determines Round 1 starter by highest double or highest-pip fallback when no double is dealt', () => {
    // Seeded 2-player game where we verify starter always holds highest double or fallback
    const seeded = createGame([0, 1], PRESET_INDIVIDUAL_COM_COMPRA, mulberry32(7));
    assertPieceConservation(seeded);
    const legal = getLegalActions(seeded, seeded.starterSeat);
    expect(legal.plays).toHaveLength(1);

    // Explicit fallback test: no doubles in either hand, seat 1 has 5-6 (sum 11) > seat 0's 4-6 (sum 10)
    const noDoublesState = makePlayingState({
      hands: {
        0: ['4-6', '0-1', '2-3', '1-4', '0-2'],
        1: ['5-6', '1-3', '2-4', '0-5', '3-4'],
        2: [],
        3: [],
      },
      starterSeat: 1,
      turnSeat: 1,
    });
    expect(getLegalActions(noDoublesState, 1)).toEqual({
      plays: [{ pieceId: '5-6', side: 'left' }],
      canDraw: false,
      canPass: false,
    });

    // Rejects playing a different piece on Round 1 opening turn
    const wrongOpen = applyAction(noDoublesState, {
      type: 'play',
      seat: 1,
      pieceId: '0-5',
      side: 'left',
    });
    expect('error' in wrongOpen && wrongOpen.error.code).toBe('ILLEGAL_MOVE');

    // Find a real mulberry32 seed for 2 players with handSize 5 that deals zero doubles
    let zeroDoubleSeed = -1;
    const doubles = new Set<PieceId>(['0-0', '1-1', '2-2', '3-3', '4-4', '5-5', '6-6']);
    for (let seed = 0; seed < 2000; seed++) {
      const candidate = createGame([0, 1], PRESET_INDIVIDUAL_COM_COMPRA, mulberry32(seed));
      const dealt = [...candidate.hands[0], ...candidate.hands[1]];
      if (dealt.every((p) => !doubles.has(p))) {
        zeroDoubleSeed = seed;
        break;
      }
    }
    expect(zeroDoubleSeed).toBeGreaterThanOrEqual(0);
    const fallbackGame = createGame(
      [0, 1],
      PRESET_INDIVIDUAL_COM_COMPRA,
      mulberry32(zeroDoubleSeed),
    );
    const firstMove = getLegalActions(fallbackGame, fallbackGame.starterSeat).plays[0]!;
    const res = applyAction(fallbackGame, {
      type: 'play',
      seat: fallbackGame.starterSeat,
      pieceId: firstMove.pieceId,
      side: firstMove.side,
    });
    expect('state' in res).toBe(true);
  });

  it('enforces turn, hand ownership, side, MUST_PLAY, MUST_DRAW, CANNOT_DRAW, ROUND_OVER, GAME_OVER', () => {
    const state = makePlayingState({
      config: { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: { ...DEFAULT_AIDS_CONFIG } },
      board: {
        chain: [{ pieceId: '4-6', flipped: false, side: 'start' }],
        ends: [4, 6],
      },
      hands: {
        0: ['1-4', '0-2'],
        1: ['0-3'],
        2: [],
        3: [],
      },
      boneyard: ['2-6'],
    });

    // NOT_YOUR_TURN
    const wrongTurn = applyAction(state, { type: 'pass', seat: 1 });
    expect('error' in wrongTurn && wrongTurn.error.code).toBe('NOT_YOUR_TURN');

    // PIECE_NOT_IN_HAND
    const notInHand = applyAction(state, {
      type: 'play',
      seat: 0,
      pieceId: '6-6',
      side: 'left',
    });
    expect('error' in notInHand && notInHand.error.code).toBe('PIECE_NOT_IN_HAND');

    // ILLEGAL_SIDE
    const badSide = applyAction(state, {
      type: 'play',
      seat: 0,
      pieceId: '1-4',
      side: 'right',
    });
    expect('error' in badSide && badSide.error.code).toBe('ILLEGAL_SIDE');

    // ILLEGAL_MOVE
    const badMove = applyAction(state, {
      type: 'play',
      seat: 0,
      pieceId: '0-2',
      side: 'left',
    });
    expect('error' in badMove && badMove.error.code).toBe('ILLEGAL_MOVE');

    // MUST_PLAY on draw and pass when seat 0 has '1-4' playable
    const drawWithPlay = applyAction(state, { type: 'draw', seat: 0 });
    expect('error' in drawWithPlay && drawWithPlay.error.code).toBe('MUST_PLAY');
    const passWithPlay = applyAction(state, { type: 'pass', seat: 0 });
    expect('error' in passWithPlay && passWithPlay.error.code).toBe('MUST_PLAY');

    // Seat 1 turn with no playable pieces and non-empty boneyard -> MUST_DRAW on pass
    const seat1State: GameState = { ...state, turnSeat: 1 };
    expect(getLegalActions(seat1State, 1)).toEqual({
      plays: [],
      canDraw: true,
      canPass: false,
    });
    const passWithBoneyard = applyAction(seat1State, { type: 'pass', seat: 1 });
    expect('error' in passWithBoneyard && passWithBoneyard.error.code).toBe('MUST_DRAW');

    // CANNOT_DRAW when drawEnabled is false
    const noDrawState: GameState = {
      ...seat1State,
      config: { ...PRESET_INDIVIDUAL, aids: { ...DEFAULT_AIDS_CONFIG } },
    };
    const cannotDrawDisabled = applyAction(noDrawState, { type: 'draw', seat: 1 });
    expect('error' in cannotDrawDisabled && cannotDrawDisabled.error.code).toBe('CANNOT_DRAW');

    // CANNOT_DRAW when boneyard is empty
    const emptyYardState: GameState = { ...seat1State, boneyard: [] };
    const cannotDrawEmpty = applyAction(emptyYardState, { type: 'draw', seat: 1 });
    expect('error' in cannotDrawEmpty && cannotDrawEmpty.error.code).toBe('CANNOT_DRAW');

    // ROUND_OVER and GAME_OVER
    const roundOverState: GameState = { ...state, phase: 'round-over', turnSeat: null };
    const roundOverRes = applyAction(roundOverState, { type: 'pass', seat: 0 });
    expect('error' in roundOverRes && roundOverRes.error.code).toBe('ROUND_OVER');

    const gameOverState: GameState = { ...state, phase: 'game-over', turnSeat: null };
    const gameOverRes = applyAction(gameOverState, { type: 'pass', seat: 0 });
    expect('error' in gameOverRes && gameOverRes.error.code).toBe('GAME_OVER');
  });

  it('plays an individual domino round to completion and preserves immutability', () => {
    const initial = makePlayingState({
      hands: {
        0: ['5-5', '0-5'], // 5-5 scores 10!
        1: ['1-2', '3-4'], // 1+2+3+4 = 10 remaining
        2: [],
        3: [],
      },
      boneyard: ALL_PIECES.filter(
        (p) => p !== '5-5' && p !== '0-5' && p !== '1-2' && p !== '3-4',
      ),
    });
    const snapshotBefore = JSON.stringify(initial);

    // Seat 0 plays 5-5 (round 1 opening) -> scores 10 immediate points
    const step1 = applyAction(initial, {
      type: 'play',
      seat: 0,
      pieceId: '5-5',
      side: 'left',
    });
    expect(JSON.stringify(initial)).toBe(snapshotBefore);
    expect('state' in step1).toBe(true);
    if (!('state' in step1)) return;

    expect(step1.events).toEqual([
      { type: 'played', seat: 0, pieceId: '5-5', side: 'left' },
      { type: 'scored', seat: 0, team: null, points: 10, ends: [5, 5] },
    ]);
    expect(step1.state.scores[0]?.points).toBe(10);
    expect(step1.state.turnSeat).toBe(1);

    // Seat 1 has no 5 -> passes
    const step2 = applyAction(step1.state, { type: 'pass', seat: 1 });
    expect('state' in step2).toBe(true);
    if (!('state' in step2)) return;
    expect(step2.events).toEqual([{ type: 'passed', seat: 1 }]);
    expect(step2.state.consecutivePasses).toBe(1);
    expect(step2.state.turnSeat).toBe(0);

    // Seat 0 plays 0-5 on right -> ends [5, 0], 5-5 is double (10) + 0 = 10 immediate points, AND empties hand -> domino!
    // Opponent seat 1 has ['1-2', '3-4'] = 10 pips -> roundToNearest5(10) = 10 bonus points -> total 30.
    const step3 = applyAction(step2.state, {
      type: 'play',
      seat: 0,
      pieceId: '0-5',
      side: 'right',
    });
    expect('state' in step3).toBe(true);
    if (!('state' in step3)) return;

    expect(step3.state.phase).toBe('round-over');
    expect(step3.state.turnSeat).toBeNull();
    expect(step3.state.scores[0]?.points).toBe(30);
    expect(step3.state.lastResult).toEqual({
      kind: 'domino',
      winnerSeats: [0],
      pointsAwarded: 10,
      handTotals: { 0: 0, 1: 10, 2: 0, 3: 0 },
    });
    expect(step3.events).toEqual([
      { type: 'played', seat: 0, pieceId: '0-5', side: 'right' },
      { type: 'scored', seat: 0, team: null, points: 10, ends: [5, 0] },
      {
        type: 'round-ended',
        result: {
          kind: 'domino',
          winnerSeats: [0],
          pointsAwarded: 10,
          handTotals: { 0: 0, 1: 10, 2: 0, 3: 0 },
        },
      },
    ]);
  });

  it('plays a pairs domino round awarding points to the winning team (ignoring partner hand)', () => {
    const state = makePlayingState({
      config: { ...PRESET_PAIRS, aids: { ...DEFAULT_AIDS_CONFIG } },
      seatsPresent: [0, 1, 2, 3],
      starterSeat: 2,
      turnSeat: 2,
      round: 2,
      board: {
        chain: [{ pieceId: '1-4', flipped: false, side: 'start' }],
        ends: [1, 4],
      },
      hands: {
        0: ['6-6', '5-5'], // 22 (partner of seat 2 -> ignored)
        1: ['0-6'], // 6 (opponent)
        2: ['4-6'], // winning piece -> ends [1, 6] = 7 (no immediate score), empties hand!
        3: ['2-5'], // 7 (opponent -> 6+7 = 13 -> roundToNearest5 = 15)
      },
      boneyard: [],
      scores: [
        { key: 'team-0', label: 'Dupla 0 & 2', seats: [0, 2], points: 0 },
        { key: 'team-1', label: 'Dupla 1 & 3', seats: [1, 3], points: 0 },
      ],
    });

    const res = applyAction(state, {
      type: 'play',
      seat: 2,
      pieceId: '4-6',
      side: 'right',
    });
    expect('state' in res).toBe(true);
    if (!('state' in res)) return;

    expect(res.state.phase).toBe('round-over');
    expect(res.state.scores[0]?.points).toBe(15);
    expect(res.state.scores[1]?.points).toBe(0);
    expect(res.state.lastResult).toEqual({
      kind: 'domino',
      winnerSeats: [0, 2],
      pointsAwarded: 15,
      handTotals: { 0: 22, 1: 6, 2: 0, 3: 7 },
    });

    // Next round starts with seat 2 (the team member who emptied their hand)
    const next = startNextRound(res.state, mulberry32(99));
    expect(next.state.starterSeat).toBe(2);
    expect(next.state.turnSeat).toBe(2);
    expect(next.state.round).toBe(3);
    expect(next.state.scores[0]?.points).toBe(15);
    expect(next.events).toEqual([{ type: 'round-started', round: 3, starterSeat: 2 }]);
  });

  it('detects blocked round and blocked tie, keeping same starter on blocked tie', () => {
    const blockedState = makePlayingState({
      round: 2,
      starterSeat: 1,
      turnSeat: 0,
      board: {
        chain: [{ pieceId: '6-6', flipped: false, side: 'start' }],
        ends: [6, 6],
      },
      hands: {
        0: ['0-1'], // 1
        1: ['2-4', '3-4'], // 6 + 7 = 13 -> roundToNearest5(13) = 15
        2: [],
        3: [],
      },
      boneyard: [],
    });

    const p0 = applyAction(blockedState, { type: 'pass', seat: 0 });
    expect('state' in p0).toBe(true);
    if (!('state' in p0)) return;
    expect(p0.state.phase).toBe('playing');

    const p1 = applyAction(p0.state, { type: 'pass', seat: 1 });
    expect('state' in p1).toBe(true);
    if (!('state' in p1)) return;
    expect(p1.state.phase).toBe('round-over');
    expect(p1.state.scores[0]?.points).toBe(15);
    expect(p1.state.lastResult?.kind).toBe('blocked');

    // Blocked tie -> 0 points awarded, next round keeps same starterSeat (1)
    const tieState = makePlayingState({
      round: 2,
      starterSeat: 1,
      turnSeat: 0,
      board: {
        chain: [{ pieceId: '6-6', flipped: false, side: 'start' }],
        ends: [6, 6],
      },
      hands: {
        0: ['2-3'], // 5
        1: ['1-4'], // 5
        2: [],
        3: [],
      },
      boneyard: [],
    });
    const t0 = applyAction(tieState, { type: 'pass', seat: 0 });
    if (!('state' in t0)) throw new Error('expected state');
    const t1 = applyAction(t0.state, { type: 'pass', seat: 1 });
    if (!('state' in t1)) throw new Error('expected state');

    expect(t1.state.phase).toBe('round-over');
    expect(t1.state.lastResult).toEqual({
      kind: 'blocked-tie',
      winnerSeats: [],
      pointsAwarded: 0,
      handTotals: { 0: 5, 1: 5, 2: 0, 3: 0 },
    });
    expect(t1.state.scores[0]?.points).toBe(0);
    expect(t1.state.scores[1]?.points).toBe(0);

    const nextAfterTie = startNextRound(t1.state, mulberry32(12));
    expect(nextAfterTie.state.starterSeat).toBe(1);
    expect(nextAfterTie.state.turnSeat).toBe(1);
    expect(nextAfterTie.state.round).toBe(3);
    expect(nextAfterTie.state.lastResult).toBeUndefined();
    // On Round 2+, starter can play any piece in hand
    const round3Plays = getLegalActions(nextAfterTie.state, 1).plays;
    expect(round3Plays).toHaveLength(nextAfterTie.state.hands[1].length);
  });

  it('supports draw until playable and draw until empty then pass without leaking drawn piece in event', () => {
    const drawPlayableState = makePlayingState({
      config: { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: { ...DEFAULT_AIDS_CONFIG } },
      board: {
        chain: [{ pieceId: '3-5', flipped: false, side: 'start' }],
        ends: [3, 5],
      },
      hands: {
        0: ['0-1'], // cannot play on [3, 5]
        1: ['1-2'],
        2: [],
        3: [],
      },
      boneyard: ['0-2', '4-5'], // first draw 0-2 unplayable, second draw 4-5 playable!
    });

    const d1 = applyAction(drawPlayableState, { type: 'draw', seat: 0 });
    expect('state' in d1).toBe(true);
    if (!('state' in d1)) return;
    expect(d1.events).toEqual([{ type: 'drew', seat: 0 }]);
    expect(JSON.stringify(d1.events)).not.toContain('0-2');
    expect(d1.state.turnSeat).toBe(0);
    expect(getLegalActions(d1.state, 0)).toEqual({
      plays: [],
      canDraw: true,
      canPass: false,
    });

    const d2 = applyAction(d1.state, { type: 'draw', seat: 0 });
    expect('state' in d2).toBe(true);
    if (!('state' in d2)) return;
    expect(d2.state.boneyard).toEqual([]);
    expect(getLegalActions(d2.state, 0)).toEqual({
      plays: [{ pieceId: '4-5', side: 'right' }],
      canDraw: false,
      canPass: false,
    });

    // Now test draw until empty then pass
    const drawEmptyState = makePlayingState({
      config: { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: { ...DEFAULT_AIDS_CONFIG } },
      board: {
        chain: [{ pieceId: '3-5', flipped: false, side: 'start' }],
        ends: [3, 5],
      },
      hands: {
        0: ['0-1'],
        1: ['1-2'],
        2: [],
        3: [],
      },
      boneyard: ['0-2'],
    });

    const e1 = applyAction(drawEmptyState, { type: 'draw', seat: 0 });
    if (!('state' in e1)) throw new Error('expected state');
    expect(e1.state.boneyard).toEqual([]);
    expect(getLegalActions(e1.state, 0)).toEqual({
      plays: [],
      canDraw: false,
      canPass: true,
    });

    const e2 = applyAction(e1.state, { type: 'pass', seat: 0 });
    if (!('state' in e2)) throw new Error('expected state');
    expect(e2.state.turnSeat).toBe(1);
    expect(e2.events).toEqual([{ type: 'passed', seat: 0 }]);
  });

  it('ends the game immediately mid-round when targetPoints is reached via scoreAfterPlay', () => {
    const config: GameConfig = { ...PRESET_INDIVIDUAL, targetPoints: 50 };
    const state = makePlayingState({
      config,
      board: {
        chain: [{ pieceId: '6-6', flipped: false, side: 'start' }],
        ends: [6, 6],
      },
      hands: {
        0: ['3-6', '0-1'], // playing 3-6 on right -> 6-6(12) + 3 = 15 -> 40 + 15 = 55 >= 50!
        1: ['2-4', '1-5'],
        2: [],
        3: [],
      },
      scores: [
        { key: 'seat-0', label: 'P1', seats: [0], points: 40 },
        { key: 'seat-1', label: 'P2', seats: [1], points: 25 },
      ],
    });

    const res = applyAction(state, {
      type: 'play',
      seat: 0,
      pieceId: '3-6',
      side: 'right',
    });
    expect('state' in res).toBe(true);
    if (!('state' in res)) return;

    expect(res.state.phase).toBe('game-over');
    expect(res.state.turnSeat).toBeNull();
    expect(res.state.winners).toEqual([0]);
    expect(res.state.endReason).toBe('target');
    expect(res.state.scores[0]?.points).toBe(55);
    expect(res.events).toEqual([
      { type: 'played', seat: 0, pieceId: '3-6', side: 'right' },
      { type: 'scored', seat: 0, team: null, points: 15, ends: [6, 3] },
      {
        type: 'game-ended',
        winners: [0],
        finalScores: [
          { key: 'seat-0', label: 'P1', seats: [0], points: 55 },
          { key: 'seat-1', label: 'P2', seats: [1], points: 25 },
        ],
        reason: 'target',
      },
    ]);
    expect(() => startNextRound(res.state)).toThrow(/Cannot start next round/);
  });

  it('ends the game on targetPoints via round-end bonus', () => {
    const config: GameConfig = { ...PRESET_INDIVIDUAL, targetPoints: 50 };
    const state = makePlayingState({
      config,
      board: {
        chain: [{ pieceId: '1-4', flipped: false, side: 'start' }],
        ends: [1, 4],
      },
      hands: {
        0: ['4-6'], // ends [1, 6] -> sum 7 (no immediate score), domino bonus from seat 1 (13->15) reaches 55 >= 50
        1: ['6-6', '0-1'], // 13
        2: [],
        3: [],
      },
      scores: [
        { key: 'seat-0', label: 'P1', seats: [0], points: 40 },
        { key: 'seat-1', label: 'P2', seats: [1], points: 10 },
      ],
    });

    const res = applyAction(state, {
      type: 'play',
      seat: 0,
      pieceId: '4-6',
      side: 'right',
    });
    expect('state' in res).toBe(true);
    if (!('state' in res)) return;

    expect(res.state.phase).toBe('game-over');
    expect(res.state.winners).toEqual([0]);
    expect(res.state.endReason).toBe('target');
    expect(res.state.scores[0]?.points).toBe(55);
  });

  it('handles endGameByAbandon for 2-player, pairs, and 3/4-player individual modes', () => {
    // 2-player individual: sole remaining player wins
    const twoPlayer = createGame([0, 1], PRESET_INDIVIDUAL, mulberry32(1));
    const twoRes = endGameByAbandon(twoPlayer, 0);
    expect(twoRes.state.phase).toBe('game-over');
    expect(twoRes.state.turnSeat).toBeNull();
    expect(twoRes.state.winners).toEqual([1]);
    expect(twoRes.state.endReason).toBe('abandoned');
    expect(twoRes.state.abandonedBy).toBe(0);
    expect(twoRes.events).toEqual([
      {
        type: 'game-ended',
        winners: [1],
        finalScores: twoRes.state.scores,
        reason: 'abandoned',
      },
    ]);

    // 4-player pairs: opposing team wins
    const pairs = createGame([0, 1, 2, 3], PRESET_PAIRS, mulberry32(2));
    const pairsRes = endGameByAbandon(pairs, 2);
    expect(pairsRes.state.winners).toEqual([1, 3]);
    expect(pairsRes.events[0]).toMatchObject({
      type: 'game-ended',
      winners: [1, 3],
      reason: 'abandoned',
    });

    // 3-player individual: ambiguous (>1 remaining) -> winners []
    const threePlayer = createGame([0, 1, 2], PRESET_INDIVIDUAL, mulberry32(3));
    const threeRes = endGameByAbandon(threePlayer, 1);
    expect(threeRes.state.winners).toEqual([]);
    expect(threeRes.state.phase).toBe('game-over');

    // Abandoning an already game-over state or absent seat throws
    expect(() => endGameByAbandon(threeRes.state, 0)).toThrow();
    expect(() => endGameByAbandon(threePlayer, 3 as Seat)).toThrow();
  });
});
