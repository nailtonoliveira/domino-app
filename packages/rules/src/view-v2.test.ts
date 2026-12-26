import { describe, expect, it } from 'vitest';
import { emptyBoardV2 } from './board-v2.js';
import { DEFAULT_AIDS_CONFIG } from './config.js';
import { applyActionV2, createGameV2, type GameStateV2 } from './game-v2.js';
import { ALL_PIECES, mulberry32 } from './pieces.js';
import { applyOptions } from './ruleset/options.js';
import { getPresetRuleSet } from './ruleset/presets.js';
import type { AidsConfig, GamePhase, PieceId, RuleSet, Seat } from './types.js';
import {
  computeAidsV2,
  projectViewV2,
  suggestBestMoveV2,
  type PlayerViewAidsV2,
} from './view-v2.js';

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

const FORBIDDEN_RULESET_KEYS = [
  'ruleSet',
  'schemaVersion',
  'spinnerConfig',
  'bonuses',
  'roomOptions',
  'binds',
  'playScoring',
  'roundEnd',
  'firstRound',
  'nextRoundsAfterDomino',
  'passChain',
  'allOthersPass',
  'winWithDouble',
  'cancelOnBlock',
] as const;

const AID_CONFIG_TO_VIEW_KEY: ReadonlyArray<readonly [keyof AidsConfig, keyof PlayerViewAidsV2]> = [
  ['highlightPlayable', 'playable'],
  ['showEnds', 'endsSum'],
  ['showBoneyardCount', 'boneyardCount'],
  ['showHandCounts', 'handCounts'],
  ['scoringHint', 'scoringMoves'],
  ['remainingCount', 'remainingByNumber'],
  ['suggestBestMove', 'suggested'],
];

function makeSpinnerMidgameState(overrides?: Partial<GameStateV2>): GameStateV2 {
  const ruleSet = getPresetRuleSet('cinco-pontos-familia');
  const seat0: PieceId[] = ['0-4', '2-5', '3-3', '1-2'];
  const seat1: PieceId[] = ['0-2', '3-4', '1-5', '0-0'];
  const seat2: PieceId[] = ['2-3', '4-5', '1-3', '0-1'];
  const seat3: PieceId[] = ['3-5', '2-4', '1-4', '0-3'];
  const boardPieces: PieceId[] = ['6-6', '4-6', '1-6', '5-6', '2-6'];
  const used = new Set<PieceId>([...seat0, ...seat1, ...seat2, ...seat3, ...boardPieces]);
  const boneyard = ALL_PIECES.filter((piece) => !used.has(piece));

  const base: GameStateV2 = {
    schemaVersion: 2,
    seq: 8,
    phase: 'playing',
    round: 1,
    ruleSet,
    teamMode: 'individual',
    seatsPresent: [0, 1, 2, 3],
    starterSeat: 0,
    turnSeat: 0,
    openingConstraint: null,
    isResetRound: true,
    hands: {
      0: seat0,
      1: seat1,
      2: seat2,
      3: seat3,
    },
    boneyard,
    board: {
      center: { pieceId: '6-6', flipped: false },
      spinner: true,
      arms: {
        left: [{ pieceId: '4-6', flipped: true }],
        right: [{ pieceId: '1-6', flipped: true }],
        up: [{ pieceId: '5-6', flipped: true }],
        down: [{ pieceId: '2-6', flipped: true }],
      },
    },
    scores: [
      { key: 'seat-0', label: 'P1', seats: [0], points: 25 },
      { key: 'seat-1', label: 'P2', seats: [1], points: 10 },
      { key: 'seat-2', label: 'P3', seats: [2], points: 5 },
      { key: 'seat-3', label: 'P4', seats: [3], points: 0 },
    ],
    passChain: {
      lastPlaySeat: 3,
      consecutivePasses: 0,
      creditedSoFar: 0,
    },
    roundBonusTotals: {},
  };

  return { ...base, ...overrides };
}

function assertNoRuleSetLeak(serialized: string): void {
  for (const forbiddenKey of FORBIDDEN_RULESET_KEYS) {
    expect(serialized).not.toContain(`"${forbiddenKey}"`);
    expect(serialized).not.toContain(forbiddenKey);
  }
}

describe('projectViewV2 & computeAidsV2 (GR10)', () => {
  it('never leaks RuleSet keys, opponent hands, or boneyard contents during playing', () => {
    const baseRuleSet = getPresetRuleSet('cinco-pontos-familia');
    const applied = applyOptions(baseRuleSet, { bucho: true, compra: true, meta: '150' });
    expect(applied.ok).toBe(true);
    const ruleSet: RuleSet = applied.ok ? applied.ruleSet : baseRuleSet;

    const state = createGameV2([0, 1, 2, 3], 'pairs', ruleSet, mulberry32(42));
    const starter = state.turnSeat as Seat;
    const afterFirstPlay = applyActionV2(state, {
      type: 'play',
      seat: starter,
      pieceId: '6-6',
      arm: 'left',
    });
    expect('state' in afterFirstPlay).toBe(true);
    const midState = 'state' in afterFirstPlay ? afterFirstPlay.state : state;

    for (const activeState of [state, midState, makeSpinnerMidgameState()]) {
      for (const seat of activeState.seatsPresent) {
        const view = projectViewV2(activeState, seat, ALL_AIDS_ON);
        const serialized = JSON.stringify(view);

        assertNoRuleSetLeak(serialized);
        expect(view.myHand).toEqual(activeState.hands[seat]);
        expect('finalHands' in view).toBe(false);

        const forbiddenPieces: PieceId[] = [
          ...activeState.boneyard,
          ...activeState.seatsPresent
            .filter((other) => other !== seat)
            .flatMap((other) => activeState.hands[other]),
        ];

        for (const forbidden of forbiddenPieces) {
          expect(serialized).not.toContain(`"${forbidden}"`);
        }
      }
    }
  });

  it('never leaks RuleSet keys even in round-over and game-over phases', () => {
    for (const phase of ['round-over', 'game-over'] as const satisfies readonly GamePhase[]) {
      const state = makeSpinnerMidgameState({
        phase,
        turnSeat: null,
        lastResult: {
          kind: 'domino',
          winnerSeats: [0],
          pointsAwarded: 45,
          handTotals: { 0: 0, 1: 12, 2: 18, 3: 15 },
          bonusTotals: { 0: 20 },
          hadBucho: true,
        },
      });
      const serialized = JSON.stringify(projectViewV2(state, 0, ALL_AIDS_ON));
      assertNoRuleSetLeak(serialized);
    }
  });

  it('strictly omits every disabled aid key (hasOwnProperty and `in` are false)', () => {
    const state = makeSpinnerMidgameState();
    const offView = projectViewV2(state, 0, ALL_AIDS_OFF);

    expect(offView.aids).toEqual({});
    expect(Object.keys(offView.aids)).toHaveLength(0);

    for (const [, viewKey] of AID_CONFIG_TO_VIEW_KEY) {
      expect(viewKey in offView.aids).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(offView.aids, viewKey)).toBe(false);
    }

    // Individually toggle each aid ON while keeping the other 6 OFF
    for (const [configKey, viewKey] of AID_CONFIG_TO_VIEW_KEY) {
      const singleOn: AidsConfig = { ...ALL_AIDS_OFF, [configKey]: true };
      const singleView = projectViewV2(state, 0, singleOn);

      expect(Object.keys(singleView.aids)).toEqual([viewKey]);
      expect(Object.prototype.hasOwnProperty.call(singleView.aids, viewKey)).toBe(true);

      // Verify all other 6 aid keys are absent
      for (const [, otherViewKey] of AID_CONFIG_TO_VIEW_KEY) {
        if (otherViewKey !== viewKey) {
          expect(otherViewKey in singleView.aids).toBe(false);
          expect(Object.prototype.hasOwnProperty.call(singleView.aids, otherViewKey)).toBe(false);
        }
      }
    }

    // Also verify toggling only one flag OFF leaves only that 1 key missing
    for (const [configKey, viewKey] of AID_CONFIG_TO_VIEW_KEY) {
      const singleOff: AidsConfig = { ...ALL_AIDS_ON, [configKey]: false };
      const aids = computeAidsV2(state, 0, singleOff);
      expect(viewKey in aids).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(aids, viewKey)).toBe(false);
      expect(Object.keys(aids)).toHaveLength(AID_CONFIG_TO_VIEW_KEY.length - 1);
    }
  });

  it('computes accurate arm-based playable, lockedArms, scoringMoves, remainingByNumber, and suggested', () => {
    const state = makeSpinnerMidgameState();
    const view = projectViewV2(state, 0, ALL_AIDS_ON);

    expect(view.board.center).toEqual({ pieceId: '6-6', flipped: false });
    expect(view.board.spinner).toBe(true);
    expect(view.board.lockedArms).toEqual([]);
    // Exposed ends: left=4, right=1, up=5, down=2 -> sum = 12
    expect(view.board.openEnds).toEqual([
      { arm: 'left', value: 4, double: false },
      { arm: 'right', value: 1, double: false },
      { arm: 'up', value: 5, double: false },
      { arm: 'down', value: 2, double: false },
    ]);
    expect(view.board.endsSum).toBe(12);
    expect(view.aids.endsSum).toBe(12);
    expect(view.targetPoints).toBe(100);
    expect(view.boneyardCount).toBe(state.boneyard.length);
    expect(view.aids.boneyardCount).toBe(state.boneyard.length);
    expect(view.handCounts).toEqual({ 0: 4, 1: 4, 2: 4, 3: 4 });
    expect(view.aids.handCounts).toEqual({ 0: 4, 1: 4, 2: 4, 3: 4 });

    // Seat 0 hand: ['0-4', '2-5', '3-3', '1-2']
    // - '0-4' matches left (4)
    // - '2-5' matches up (5) and down (2)
    // - '3-3' matches nothing
    // - '1-2' matches right (1) and down (2)
    expect(view.aids.playable).toEqual([
      { pieceId: '0-4', arms: ['left'] },
      { pieceId: '2-5', arms: ['up', 'down'] },
      { pieceId: '1-2', arms: ['right', 'down'] },
    ]);

    // Check scoringMoves (multiples of 5):
    // - ('0-4', 'left'): ends 0+1+5+2 = 8 -> 0
    // - ('2-5', 'up'): ends 4+1+2+2 = 9 -> 0
    // - ('2-5', 'down'): ends 4+1+5+5 = 15 -> 15!
    // - ('1-2', 'right'): ends 4+2+5+2 = 13 -> 0
    // - ('1-2', 'down'): ends 4+1+5+1 = 11 -> 0
    expect(view.aids.scoringMoves).toEqual([{ pieceId: '2-5', arm: 'down', points: 15 }]);
    expect(view.aids.suggested).toEqual({ pieceId: '2-5', arm: 'down' });

    // Remaining by number (7 per pip minus seat 0 hand ['0-4','2-5','3-3','1-2'] and 5 board pieces ['6-6','4-6','1-6','5-6','2-6']):
    // pip 0: 1 seen ('0-4') -> 6
    // pip 1: 2 seen ('1-2', '1-6') -> 5
    // pip 2: 3 seen ('2-5', '1-2', '2-6') -> 4
    // pip 3: 1 seen ('3-3') -> 6 (double counted once!)
    // pip 4: 2 seen ('0-4', '4-6') -> 5
    // pip 5: 2 seen ('2-5', '5-6') -> 5
    // pip 6: 5 seen ('6-6', '4-6', '1-6', '5-6', '2-6') -> 2
    expect(view.aids.remainingByNumber).toEqual([6, 5, 4, 6, 5, 5, 2]);

    // Cross-check remainingByNumber against actual hidden pieces
    const hiddenPieces = [
      ...state.hands[1],
      ...state.hands[2],
      ...state.hands[3],
      ...state.boneyard,
    ];
    for (let pip = 0; pip <= 6; pip++) {
      const expectedHidden = hiddenPieces.filter((id) => {
        const [a, b] = id.split('-').map(Number);
        return a === pip || b === pip;
      }).length;
      expect(view.aids.remainingByNumber?.[pip]).toBe(expectedHidden);
    }
  });

  it('respects lockedArms before both main arms are played on a 4-arm spinner', () => {
    const state = makeSpinnerMidgameState({
      hands: {
        0: ['4-6', '1-6', '5-6', '2-6'],
        1: ['0-0'],
        2: ['1-1'],
        3: ['2-2'],
      },
      board: {
        center: { pieceId: '6-6', flipped: false },
        spinner: true,
        arms: {
          left: [{ pieceId: '4-6', flipped: true }],
          right: [],
          up: [],
          down: [],
        },
      },
    });

    const view = projectViewV2(state, 0, ALL_AIDS_ON);
    expect(view.board.lockedArms).toEqual(['up', 'down']);
    // Both 'left' (4) and 'right' (6) are open; '4-6' matches both, while 'up'/'down' are locked!
    expect(view.aids.playable).toEqual([
      { pieceId: '4-6', arms: ['left', 'right'] },
      { pieceId: '1-6', arms: ['right'] },
      { pieceId: '5-6', arms: ['right'] },
      { pieceId: '2-6', arms: ['right'] },
    ]);
  });

  it('uses double and highest pip sum tie-breakers in suggestBestMoveV2 and omits when no plays exist', () => {
    const ruleSet = getPresetRuleSet('cinco-pontos-familia');
    ruleSet.playScoring.enabled = false;

    const tieBreakState = makeSpinnerMidgameState({
      ruleSet,
      hands: {
        0: ['0-6', '3-3', '1-1'],
        1: ['0-1'],
        2: ['0-2'],
        3: ['0-3'],
      },
      board: {
        center: { pieceId: '6-6', flipped: false },
        spinner: true,
        arms: {
          left: [{ pieceId: '3-6', flipped: true }],
          right: [{ pieceId: '1-6', flipped: true }],
          up: [{ pieceId: '0-6', flipped: true }],
          down: [],
        },
      },
    });

    // With scoring disabled, all immediate points = 0:
    // '3-3' (double, pips=6) beats '0-6' (non-double, pips=6) and '1-1' (double, pips=2)
    expect(suggestBestMoveV2(tieBreakState, 0)).toEqual({ pieceId: '3-3', arm: 'left' });

    // Non-turn seat has no legal plays -> suggested is omitted from aids
    const nonTurnView = projectViewV2(tieBreakState, 1, ALL_AIDS_ON);
    expect(nonTurnView.aids.playable).toEqual([]);
    expect(nonTurnView.aids.scoringMoves).toEqual([]);
    expect('suggested' in nonTurnView.aids).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(nonTurnView.aids, 'suggested')).toBe(false);
  });

  it('includes finalHands only in round-over and game-over, and supports 2-player seatsPresent', () => {
    const ruleSet = getPresetRuleSet('cinco-pontos-familia');
    const twoPlayerState = createGameV2([0, 2], 'individual', ruleSet, mulberry32(99));

    const playingView = projectViewV2(twoPlayerState, 0, ALL_AIDS_ON);
    expect('finalHands' in playingView).toBe(false);
    expect(Object.keys(playingView.handCounts)).toEqual(['0', '2']);
    expect(playingView.aids.handCounts).toEqual(playingView.handCounts);

    const roundOverState: GameStateV2 = {
      ...twoPlayerState,
      phase: 'round-over',
      turnSeat: null,
      lastResult: {
        kind: 'domino',
        winnerSeats: [0],
        pointsAwarded: 20,
        handTotals: { 0: 0, 1: 0, 2: 22, 3: 0 },
        bonusTotals: { 0: 20 },
        hadBucho: false,
      },
    };
    const roundOverView = projectViewV2(roundOverState, 0, DEFAULT_AIDS_CONFIG);
    expect(roundOverView.finalHands).toEqual({
      0: twoPlayerState.hands[0],
      2: twoPlayerState.hands[2],
    });
    expect(roundOverView.lastResult?.bonusTotals).toEqual({ 0: 20 });

    const gameOverState: GameStateV2 = {
      ...roundOverState,
      phase: 'game-over',
      board: emptyBoardV2(),
    };
    const gameOverView = projectViewV2(gameOverState, 2, ALL_AIDS_OFF);
    expect(gameOverView.finalHands).toEqual({
      0: twoPlayerState.hands[0],
      2: twoPlayerState.hands[2],
    });
    expect(gameOverView.aids).toEqual({});

    // Mutating projected arrays does not affect source state
    gameOverView.myHand.push('0-0');
    gameOverView.finalHands![0].push('0-0');
    expect(twoPlayerState.hands[2]).not.toContain('0-0');
    expect(twoPlayerState.hands[0]).not.toContain('0-0');
  });

  it('sets canDraw and canPass accurately according to RuleSet and turn state', () => {
    const baseRuleSet = getPresetRuleSet('cinco-pontos-familia');
    const applied = applyOptions(baseRuleSet, { compra: true });
    expect(applied.ok).toBe(true);
    const drawRuleSet = applied.ok ? applied.ruleSet : baseRuleSet;

    const stuckWithBoneyard = makeSpinnerMidgameState({
      ruleSet: drawRuleSet,
      hands: {
        0: ['3-3'],
        1: ['0-0'],
        2: ['1-1'],
        3: ['0-3'],
      },
    });
    const drawView = projectViewV2(stuckWithBoneyard, 0, ALL_AIDS_OFF);
    expect(drawView.canDraw).toBe(true);
    expect(drawView.canPass).toBe(false);

    const stuckEmptyBoneyard = makeSpinnerMidgameState({
      ruleSet: drawRuleSet,
      hands: stuckWithBoneyard.hands,
      boneyard: [],
    });
    const passView = projectViewV2(stuckEmptyBoneyard, 0, ALL_AIDS_OFF);
    expect(passView.canDraw).toBe(false);
    expect(passView.canPass).toBe(true);
  });
});
