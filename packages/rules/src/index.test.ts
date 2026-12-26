import { describe, expect, it } from 'vitest';
import { mulberry32 } from './pieces.js';
import {
  DEFAULT_AIDS_CONFIG,
  DEFAULT_GAME_CONFIG,
  PRESET_INDIVIDUAL,
  PRESET_INDIVIDUAL_COM_COMPRA,
  PRESET_PAIRS,
  RULES_VERSION,
  applyAction,
  createGame,
  endGameByAbandon,
  getLegalActions,
  projectView,
  startNextRound,
  suggestBestMove,
  validateConfig,
  type Action,
  type AidsConfig,
  type BoardEnds,
  type BoardState,
  type GameConfig,
  type GameEvent,
  type GameState,
  type LegalPlay,
  type PieceId,
  type PlacedPiece,
  type PlayerView,
  type Rng,
  type RoundResult,
  type RuleError,
  type RuleErrorCode,
  type Score,
  type ScoringMove,
  type Seat,
  type Side,
  type SuggestedMove,
} from './index.js';

describe('@domino/rules (A0 frozen contract)', () => {
  it('exposes RULES_VERSION and config presets', () => {
    expect(RULES_VERSION).toBe(1);
    expect(DEFAULT_AIDS_CONFIG).toEqual({
      highlightPlayable: true,
      turnAlert: true,
      showEnds: true,
      showBoneyardCount: true,
      showHandCounts: true,
      scoringHint: false,
      remainingCount: false,
      suggestBestMove: false,
    });
    expect(DEFAULT_GAME_CONFIG).toEqual(PRESET_INDIVIDUAL);
    expect(PRESET_INDIVIDUAL.teamMode).toBe('individual');
    expect(PRESET_INDIVIDUAL.handSize).toBe(7);
    expect(PRESET_INDIVIDUAL.drawEnabled).toBe(false);
    expect(PRESET_PAIRS.teamMode).toBe('pairs');
    expect(PRESET_INDIVIDUAL_COM_COMPRA.drawEnabled).toBe(true);
    expect(PRESET_INDIVIDUAL_COM_COMPRA.handSize).toBe(5);
  });

  it('compiles all frozen domain types', () => {
    const seat: Seat = 0;
    const piece: PieceId = '6-6';
    const side: Side = 'left';
    const rng: Rng = () => 0.5;
    const aids: AidsConfig = { ...DEFAULT_AIDS_CONFIG };
    const config: GameConfig = { ...PRESET_INDIVIDUAL, aids };
    const ends: BoardEnds = [6, 6];
    const placed: PlacedPiece = { pieceId: piece, flipped: false, side: 'start' };
    const board: BoardState = { chain: [placed], ends };
    const legalPlay: LegalPlay = { pieceId: '3-6', side: 'right' };
    const scoringMove: ScoringMove = { pieceId: '3-6', side: 'right', points: 15 };
    const suggestedMove: SuggestedMove = { pieceId: '3-6', side: 'right' };
    const errorCode: RuleErrorCode = 'NOT_YOUR_TURN';
    const ruleError: RuleError = { code: errorCode, message: 'not your turn' };
    const action: Action = { type: 'play', seat, pieceId: piece, side };
    const score: Score = { key: 'seat-0', label: 'P1', seats: [0], points: 15 };
    const roundResult: RoundResult = {
      kind: 'domino',
      winnerSeats: [0],
      pointsAwarded: 15,
      handTotals: { 0: 0, 1: 15, 2: 0, 3: 0 },
    };
    const events: GameEvent[] = [
      { type: 'round-started', round: 1, starterSeat: 0 },
      { type: 'played', seat: 0, pieceId: '6-6', side: 'left' },
      { type: 'drew', seat: 1 },
      { type: 'passed', seat: 1 },
      { type: 'scored', seat: 0, team: null, points: 15, ends: [12, 3] },
      { type: 'round-ended', result: roundResult },
      { type: 'game-ended', winners: [0], finalScores: [score], reason: 'target' },
    ];
    const state: GameState = {
      schemaVersion: 1,
      seq: 1,
      phase: 'playing',
      round: 1,
      config,
      seatsPresent: [0, 1],
      starterSeat: 0,
      turnSeat: 1,
      hands: { 0: ['3-6'], 1: ['1-2'], 2: [], 3: [] },
      boneyard: [],
      board,
      scores: [score],
      consecutivePasses: 0,
      lastResult: roundResult,
    };
    const view: PlayerView = {
      seq: 1,
      phase: 'playing',
      round: 1,
      mySeat: 0,
      turnSeat: 1,
      myHand: ['3-6'],
      board,
      handCounts: { 0: 1, 1: 1, 2: 0, 3: 0 },
      boneyardCount: 0,
      scores: [score],
      targetPoints: 100,
      aids: {
        playable: [{ pieceId: '3-6', sides: ['left', 'right'] }],
        scoringMoves: [scoringMove],
        suggested: suggestedMove,
      },
      canDraw: false,
      canPass: false,
    };

    expect(rng()).toBe(0.5);
    expect(legalPlay.side).toBe('right');
    expect(ruleError.code).toBe('NOT_YOUR_TURN');
    expect(action.type).toBe('play');
    expect(events).toHaveLength(7);
    expect(state.phase).toBe('playing');
    expect(view.mySeat).toBe(0);
  });

  it('exports working A5/A6/A7 rule functions', () => {
    const emptyBoard: BoardState = { chain: [], ends: null };

    expect(validateConfig(PRESET_INDIVIDUAL, 2)).toEqual([]);
    const state = createGame([0, 1], PRESET_INDIVIDUAL, mulberry32(1));
    expect(state.phase).toBe('playing');

    const starter = state.turnSeat as Seat;
    const legal = getLegalActions(state, starter);
    expect(legal.plays.length).toBeGreaterThan(0);

    const view = projectView(state, starter);
    expect(view.mySeat).toBe(starter);

    const firstPlay = legal.plays[0]!;
    const afterPlay = applyAction(state, {
      type: 'play',
      seat: starter,
      pieceId: firstPlay.pieceId,
      side: firstPlay.side,
    });
    expect('state' in afterPlay).toBe(true);

    const roundOverState: GameState = {
      ...state,
      phase: 'round-over',
      turnSeat: null,
      lastResult: {
        kind: 'domino',
        winnerSeats: [starter],
        pointsAwarded: 10,
        handTotals: { 0: 0, 1: 10, 2: 0, 3: 0 },
      },
    };
    const nextRound = startNextRound(roundOverState, mulberry32(2));
    expect(nextRound.state.round).toBe(2);

    const abandoned = endGameByAbandon(state, 0);
    expect(abandoned.state.phase).toBe('game-over');

    expect(suggestBestMove(['6-6', '5-5'], emptyBoard)).toEqual({
      pieceId: '5-5',
      side: 'left',
    });
    expect(suggestBestMove([], emptyBoard)).toBeNull();
  });
});
