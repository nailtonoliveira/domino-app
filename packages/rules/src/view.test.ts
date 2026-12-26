import { describe, expect, it } from 'vitest';
import { emptyBoard } from './board.js';
import { DEFAULT_AIDS_CONFIG, PRESET_INDIVIDUAL, PRESET_INDIVIDUAL_COM_COMPRA } from './config.js';
import { createGame } from './game.js';
import { ALL_PIECES, mulberry32 } from './pieces.js';
import type { AidsConfig, GameState, PieceId, Seat } from './types.js';
import { projectView } from './view.js';

const ALL_AIDS_OFF: AidsConfig = {
  highlightPlayable: false,
  turnAlert: false,
  showEnds: false,
  showBoneyardCount: false,
  showHandCounts: false,
  scoringHint: false,
  remainingCount: false,
  suggestBestMove: false,
};

const ALL_AIDS_ON: AidsConfig = {
  highlightPlayable: true,
  turnAlert: true,
  showEnds: true,
  showBoneyardCount: true,
  showHandCounts: true,
  scoringHint: true,
  remainingCount: true,
  suggestBestMove: true,
};

function makeViewTestState(aids: AidsConfig): GameState {
  const seat0: PieceId[] = ['3-6', '0-5', '2-4', '1-1'];
  const seat1: PieceId[] = ['1-6', '2-5', '4-4', '0-3'];
  const seat2: PieceId[] = ['0-6', '3-5', '2-2', '1-4'];
  const boardPiece: PieceId = '6-6';
  const used = new Set<PieceId>([...seat0, ...seat1, ...seat2, boardPiece]);
  const boneyard = ALL_PIECES.filter((p) => !used.has(p));

  return {
    schemaVersion: 1,
    seq: 5,
    phase: 'playing',
    round: 2,
    config: {
      ...PRESET_INDIVIDUAL_COM_COMPRA,
      aids,
    },
    seatsPresent: [0, 1, 2],
    starterSeat: 0,
    turnSeat: 0,
    hands: {
      0: seat0,
      1: seat1,
      2: seat2,
      3: [],
    },
    boneyard,
    board: {
      chain: [{ pieceId: boardPiece, flipped: false, side: 'start' }],
      ends: [6, 6],
    },
    scores: [
      { key: 'seat-0', label: 'P1', seats: [0], points: 15 },
      { key: 'seat-1', label: 'P2', seats: [1], points: 5 },
      { key: 'seat-2', label: 'P3', seats: [2], points: 0 },
    ],
    consecutivePasses: 0,
  };
}

describe('PlayerView projection & aids without leakage (A6)', () => {
  it('never leaks opponent hands or boneyard piece IDs in serialized PlayerView', () => {
    const state = createGame([0, 1, 2], { ...PRESET_INDIVIDUAL_COM_COMPRA, aids: ALL_AIDS_ON }, mulberry32(123));

    for (const seat of state.seatsPresent) {
      const view = projectView(state, seat);
      const serialized = JSON.stringify(view);

      // Own hand is present
      expect(view.myHand).toEqual(state.hands[seat]);

      // No piece ID from any other seat or boneyard appears anywhere in the serialized view
      const forbiddenPieces: PieceId[] = [
        ...state.boneyard,
        ...state.seatsPresent
          .filter((other) => other !== seat)
          .flatMap((other) => state.hands[other]),
      ];

      for (const forbidden of forbiddenPieces) {
        expect(serialized).not.toContain(`"${forbidden}"`);
      }
    }
  });

  it('strictly omits aid keys when their AidsConfig toggle is false', () => {
    const state = makeViewTestState(ALL_AIDS_OFF);
    const view = projectView(state, 0);

    expect(view.aids).toEqual({});
    expect(Object.keys(view.aids)).toHaveLength(0);
    expect('playable' in view.aids).toBe(false);
    expect('ends' in view.aids).toBe(false);
    expect('boneyardCount' in view.aids).toBe(false);
    expect('handCounts' in view.aids).toBe(false);
    expect('scoringMoves' in view.aids).toBe(false);
    expect('remainingByNumber' in view.aids).toBe(false);
    expect('suggested' in view.aids).toBe(false);

    // Toggle individual flags one by one
    const aidCases: Array<[keyof AidsConfig, keyof typeof view.aids]> = [
      ['highlightPlayable', 'playable'],
      ['showEnds', 'ends'],
      ['showBoneyardCount', 'boneyardCount'],
      ['showHandCounts', 'handCounts'],
      ['scoringHint', 'scoringMoves'],
      ['remainingCount', 'remainingByNumber'],
      ['suggestBestMove', 'suggested'],
    ];

    for (const [configKey, viewKey] of aidCases) {
      const singleOn: AidsConfig = { ...ALL_AIDS_OFF, [configKey]: true };
      const singleView = projectView(makeViewTestState(singleOn), 0);
      expect(Object.keys(singleView.aids)).toEqual([viewKey]);
    }
  });

  it('computes exact values for all aids when enabled', () => {
    const state = makeViewTestState(ALL_AIDS_ON);
    const view = projectView(state, 0);

    expect(view.mySeat).toBe(0);
    expect(view.myHand).toEqual(['3-6', '0-5', '2-4', '1-1']);
    expect(view.handCounts).toEqual({ 0: 4, 1: 4, 2: 4, 3: 0 });
    expect(view.boneyardCount).toBe(15);
    expect(view.canDraw).toBe(false);
    expect(view.canPass).toBe(false);

    // Board ends are [6, 6]; seat 0 holds '3-6' which matches both left and right
    expect(view.aids.playable).toEqual([{ pieceId: '3-6', sides: ['left', 'right'] }]);
    expect(view.aids.ends).toEqual([6, 6]);
    expect(view.aids.boneyardCount).toBe(15);
    expect(view.aids.handCounts).toEqual({ 0: 4, 1: 4, 2: 4, 3: 0 });

    // Playing '3-6' on [6-6] leaves ends 6-6 (double=12) and 3 -> 15 points!
    expect(view.aids.scoringMoves).toEqual([
      { pieceId: '3-6', side: 'left', points: 15 },
      { pieceId: '3-6', side: 'right', points: 15 },
    ]);

    // Remaining by number (each pip 0..6 starts with 7 pieces):
    // Seen by seat 0: hand ['3-6', '0-5', '2-4', '1-1'] + board ['6-6']
    // pip 0: seen '0-5' (1) -> 6
    // pip 1: seen '1-1' (1 double counts once!) -> 6
    // pip 2: seen '2-4' (1) -> 6
    // pip 3: seen '3-6' (1) -> 6
    // pip 4: seen '2-4' (1) -> 6
    // pip 5: seen '0-5' (1) -> 6
    // pip 6: seen '3-6', '6-6' (2) -> 5
    expect(view.aids.remainingByNumber).toEqual([6, 6, 6, 6, 6, 6, 5]);
    expect(view.aids.suggested).toEqual({ pieceId: '3-6', side: 'left' });

    // Cross-check: remainingByNumber[pip] equals actual count of pieces with `pip` in opponent hands + boneyard
    const hiddenPieces = [...state.hands[1], ...state.hands[2], ...state.boneyard];
    for (let pip = 0; pip <= 6; pip++) {
      const actualHiddenCount = hiddenPieces.filter((id) => {
        const [a, b] = id.split('-').map(Number);
        return a === pip || b === pip;
      }).length;
      expect(view.aids.remainingByNumber?.[pip]).toBe(actualHiddenCount);
    }
  });

  it('omits suggested and returns empty playable/scoringMoves when it is not seat turn', () => {
    const state = makeViewTestState(ALL_AIDS_ON);
    const opponentView = projectView(state, 1);

    expect(opponentView.aids.playable).toEqual([]);
    expect(opponentView.aids.scoringMoves).toEqual([]);
    expect('suggested' in opponentView.aids).toBe(false);
    expect(opponentView.canDraw).toBe(false);
    expect(opponentView.canPass).toBe(false);

    // Also verify default aids config omits advantage aids and includes comfort aids
    const defaultState: GameState = {
      ...state,
      config: { ...PRESET_INDIVIDUAL, aids: { ...DEFAULT_AIDS_CONFIG } },
      board: emptyBoard(),
    };
    const defaultView = projectView(defaultState, 0);
    expect(Object.keys(defaultView.aids).sort()).toEqual([
      'boneyardCount',
      'ends',
      'handCounts',
      'playable',
    ]);
    expect(defaultView.aids.ends).toBeNull();
  });

  it('projects views cleanly even for an inactive seat without leaking', () => {
    const state = makeViewTestState(ALL_AIDS_ON);
    const inactiveView = projectView(state, 3 as Seat);
    expect(inactiveView.myHand).toEqual([]);
    expect(inactiveView.aids.playable).toEqual([]);
    expect(inactiveView.aids.remainingByNumber).toEqual([7, 7, 7, 7, 7, 7, 6]);
  });
});
