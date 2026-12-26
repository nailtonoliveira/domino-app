import type {
  AidsConfig,
  Arm,
  BoardView,
  PieceId,
  PlacedTile,
  RuleErrorCodeV2,
  TeamId,
} from './index.js';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_ERROR_CODES,
  ALL_PIECES,
  ArmSchema,
  BoardViewSchema,
  BonusEventSchema,
  BonusKindSchema,
  CHAT_MAX_LENGTH,
  ClientMessageSchema,
  CreateRoomRequestSchema,
  CreateRoomResponseSchema,
  ERROR_CODES,
  ErrorPayloadSchema,
  GameEventSchema,
  HealthResponseSchema,
  HTTP_ERROR_CODES,
  HttpErrorResponseSchema,
  isDouble,
  JoinRoomRequestSchema,
  JoinRoomResponseSchema,
  ListModesResponseSchema,
  ModeCardSchema,
  ModeDetailSchema,
  ModeIdParamsSchema,
  ModeIdSchema,
  NicknameSchema,
  parseClientMessage,
  parsePiece,
  parseServerMessage,
  PasswordSchema,
  pips,
  PlayerViewSchema,
  PROTOCOL_VERSION,
  PublicRoomInfoSchema,
  RoomCodeParamsSchema,
  RoomCodeSchema,
  RoomOptionPublicSchema,
  RULE_ERROR_CODES,
  ServerMessageSchema,
  SUPPORTED_RULES_VERSION,
  WS_ERROR_CODES,
  type ClientMessage,
  type GameEvent,
  type PlayerView,
  type RoomOptionPublic,
  type ServerMessage,
} from './index.js';

const DEFAULT_AIDS: AidsConfig = {
  highlightPlayable: true,
  turnAlert: true,
  showEnds: true,
  showBoneyardCount: true,
  showHandCounts: true,
  scoringHint: false,
  remainingCount: false,
  suggestBestMove: false,
};

const SAMPLE_OPTIONS: RoomOptionPublic[] = [
  {
    key: 'bucho',
    label: 'Bucho (4 braços)',
    help: 'Carro inicial abre braços laterais',
    type: 'boolean',
    default: true,
  },
  {
    key: 'meta',
    label: 'Meta de pontos',
    type: 'enum',
    default: '100',
    choices: [
      { value: '50', label: '50' },
      { value: '100', label: '100' },
      { value: '150', label: '150' },
      { value: '200', label: '200' },
    ],
  },
  {
    key: 'bonusPasse',
    label: 'Bônus de passe',
    type: 'number',
    default: 20,
    min: 0,
    max: 100,
    step: 5,
  },
];

function makeValidBoardView(): BoardView {
  return {
    center: { pieceId: '6-6', flipped: false },
    spinner: true,
    arms: {
      left: [{ pieceId: '4-6', flipped: true }],
      right: [{ pieceId: '1-6', flipped: false }],
      up: [{ pieceId: '5-6', flipped: false }],
      down: [],
    },
    openEnds: [
      { arm: 'left', value: 4, double: false },
      { arm: 'right', value: 1, double: false },
      { arm: 'up', value: 5, double: false },
    ],
    endsSum: 10,
    lockedArms: [],
  };
}

function makeValidPlayerView(): PlayerView {
  return {
    seq: 4,
    phase: 'playing',
    round: 1,
    mySeat: 0,
    turnSeat: 1,
    myHand: ['0-1', '2-5', '3-3'],
    board: makeValidBoardView(),
    handCounts: { 0: 3, 1: 6, 2: 6, 3: 6 },
    boneyardCount: 0,
    scores: [
      { key: '0', label: 'Ana', seats: [0], points: 10 },
      { key: '1', label: 'Beto', seats: [1], points: 0 },
    ],
    targetPoints: 100,
    aids: {
      playable: [{ pieceId: '2-5', arms: ['up', 'left'] }],
      endsSum: 10,
      boneyardCount: 0,
      handCounts: { 0: 3, 1: 6, 2: 6, 3: 6 },
      scoringMoves: [{ pieceId: '2-5', arm: 'up', points: 5 }],
      remainingByNumber: [3, 3, 3, 4, 4, 2, 2],
      suggested: { pieceId: '2-5', arm: 'up' },
    },
    canDraw: false,
    canPass: false,
  };
}

describe('@domino/protocol v2', () => {
  it('exposes protocol v2 and rules v2 versions and re-exported types', () => {
    expect(PROTOCOL_VERSION).toBe(2);
    expect(SUPPORTED_RULES_VERSION).toBe(2);

    const tile: PlacedTile = { pieceId: '6-6', flipped: false };
    const arm: Arm = 'up';
    const team: TeamId = 0;
    expect(tile.pieceId).toBe('6-6');
    expect(arm).toBe('up');
    expect(team).toBe(0);
  });

  describe('pure piece helpers', () => {
    it('exports all 28 canonical pieces and parses pips, doubles, and sums', () => {
      expect(ALL_PIECES).toHaveLength(28);
      expect(Object.isFrozen(ALL_PIECES)).toBe(true);
      expect(ALL_PIECES[0]).toBe('0-0');
      expect(ALL_PIECES[27]).toBe('6-6');

      expect(parsePiece('0-0')).toEqual([0, 0]);
      expect(parsePiece('2-5')).toEqual([2, 5]);
      expect(parsePiece('6-6')).toEqual([6, 6]);

      expect(isDouble('0-0')).toBe(true);
      expect(isDouble('5-5')).toBe(true);
      expect(isDouble('2-5')).toBe(false);

      expect(pips('0-0')).toBe(0);
      expect(pips('2-5')).toBe(7);
      expect(pips('6-6')).toBe(12);
    });

    it('throws on invalid piece identifiers', () => {
      for (const bad of ['', '1', '1-', '-2', '0-7', '7-0', '1-2-3', 'a-b', ' 1-2', '1-2.0']) {
        expect(() => parsePiece(bad as PieceId)).toThrow();
        expect(() => isDouble(bad as PieceId)).toThrow();
        expect(() => pips(bad as PieceId)).toThrow();
      }
    });
  });

  describe('errors', () => {
    it('defines all HTTP, WS, Admin, and RuleErrorCodeV2 constants', () => {
      expect(HTTP_ERROR_CODES.MODE_NOT_FOUND).toBe('MODE_NOT_FOUND');
      expect(HTTP_ERROR_CODES.INVALID_OPTIONS).toBe('INVALID_OPTIONS');
      expect(HTTP_ERROR_CODES.LEGACY_GAME_UNSUPPORTED).toBe('LEGACY_GAME_UNSUPPORTED');

      expect(WS_ERROR_CODES.UNSUPPORTED_VERSION).toBe('UNSUPPORTED_VERSION');
      expect(WS_ERROR_CODES.MODE_NOT_FOUND).toBe('MODE_NOT_FOUND');
      expect(WS_ERROR_CODES.INVALID_OPTIONS).toBe('INVALID_OPTIONS');
      expect(WS_ERROR_CODES.LEGACY_GAME_UNSUPPORTED).toBe('LEGACY_GAME_UNSUPPORTED');

      expect(ADMIN_ERROR_CODES.ADMIN_DISABLED).toBe('ADMIN_DISABLED');
      expect(ADMIN_ERROR_CODES.UNAUTHORIZED).toBe('UNAUTHORIZED');
      expect(ADMIN_ERROR_CODES.CSRF_INVALID).toBe('CSRF_INVALID');
      expect(ADMIN_ERROR_CODES.RATE_LIMITED).toBe('RATE_LIMITED');
      expect(ADMIN_ERROR_CODES.SIMULATION_REQUIRED).toBe('SIMULATION_REQUIRED');
      expect(ADMIN_ERROR_CODES.SIMULATION_FAILED).toBe('SIMULATION_FAILED');
      expect(ADMIN_ERROR_CODES.BUSY).toBe('BUSY');
      expect(ADMIN_ERROR_CODES.IMMUTABLE_VERSION).toBe('IMMUTABLE_VERSION');

      const armLocked: RuleErrorCodeV2 = RULE_ERROR_CODES.ARM_LOCKED;
      const illegalArm: RuleErrorCodeV2 = RULE_ERROR_CODES.ILLEGAL_ARM;
      expect(armLocked).toBe('ARM_LOCKED');
      expect(illegalArm).toBe('ILLEGAL_ARM');
      expect(ERROR_CODES.ARM_LOCKED).toBe('ARM_LOCKED');
      expect(ERROR_CODES.IMMUTABLE_VERSION).toBe('IMMUTABLE_VERSION');
    });

    it('validates HTTP error payloads with and without INVALID_OPTIONS details', () => {
      const simple = { error: { code: 'MODE_NOT_FOUND', message: 'Modo não encontrado' } };
      expect(HttpErrorResponseSchema.parse(simple)).toEqual(simple);

      const withDetails = {
        error: {
          code: 'INVALID_OPTIONS',
          message: 'Opções inválidas',
          details: [
            { key: 'meta', reason: 'Valor não permitido' },
            { key: 'bonusPasse', reason: 'Acima do máximo' },
          ],
        },
      };
      expect(HttpErrorResponseSchema.parse(withDetails)).toEqual(withDetails);
      expect(ErrorPayloadSchema.parse(withDetails.error)).toEqual(withDetails.error);

      expect(
        HttpErrorResponseSchema.safeParse({
          error: { code: 'UNKNOWN_CODE', message: 'oops' },
        }).success,
      ).toBe(false);

      expect(
        HttpErrorResponseSchema.safeParse({
          error: {
            code: 'INVALID_OPTIONS',
            message: 'oops',
            details: [{ key: '', reason: 'bad' }],
          },
        }).success,
      ).toBe(false);

      expect(
        HttpErrorResponseSchema.safeParse({
          error: { code: 'ROOM_FULL', message: 'Sala cheia', extra: true },
        }).success,
      ).toBe(false);
    });
  });

  describe('HTTP schemas and public modes', () => {
    it('validates room codes, mode ids, nicknames, and passwords', () => {
      expect(RoomCodeSchema.parse('ABCDEF')).toBe('ABCDEF');
      expect(RoomCodeSchema.parse('  abc234  ')).toBe('ABC234');
      expect(RoomCodeParamsSchema.parse({ code: 'xyz789' })).toEqual({ code: 'XYZ789' });

      expect(ModeIdSchema.parse('cinco-pontos-familia')).toBe('cinco-pontos-familia');
      expect(ModeIdParamsSchema.parse({ id: 'abc-1' })).toEqual({ id: 'abc-1' });
      expect(ModeIdSchema.safeParse('ab').success).toBe(false);
      expect(ModeIdSchema.safeParse('Cinco_Pontos').success).toBe(false);
      expect(ModeIdSchema.safeParse('a'.repeat(41)).success).toBe(false);

      expect(NicknameSchema.parse('  Ana Maria  ')).toBe('Ana Maria');
      expect(NicknameSchema.safeParse('Ana\u200BMaria').success).toBe(false);
      expect(PasswordSchema.parse('secret')).toBe('secret');
      expect(PasswordSchema.safeParse('').success).toBe(false);
    });

    it('validates RoomOptionPublic and rejects binds or invalid defaults', () => {
      for (const opt of SAMPLE_OPTIONS) {
        expect(RoomOptionPublicSchema.parse(opt)).toEqual(opt);
      }

      // Must reject binds exposure
      expect(
        RoomOptionPublicSchema.safeParse({
          ...SAMPLE_OPTIONS[0],
          binds: { type: 'boolean', true: [], false: [] },
        }).success,
      ).toBe(false);

      // Must reject invalid enum default or duplicate choices
      expect(
        RoomOptionPublicSchema.safeParse({
          key: 'meta',
          label: 'Meta',
          type: 'enum',
          default: '999',
          choices: [{ value: '100', label: '100' }],
        }).success,
      ).toBe(false);
      expect(
        RoomOptionPublicSchema.safeParse({
          key: 'meta',
          label: 'Meta',
          type: 'enum',
          default: '100',
          choices: [
            { value: '100', label: '100' },
            { value: '100', label: 'Cem' },
          ],
        }).success,
      ).toBe(false);

      // Must reject invalid number bounds
      expect(
        RoomOptionPublicSchema.safeParse({
          key: 'numOpt',
          label: 'Num',
          type: 'number',
          default: 5,
          min: 10,
          max: 20,
        }).success,
      ).toBe(false);
      expect(
        RoomOptionPublicSchema.safeParse({
          key: 'numOpt',
          label: 'Num',
          type: 'number',
          default: 15,
          min: 20,
          max: 10,
        }).success,
      ).toBe(false);
    });

    it('validates ModeCard, ModeDetail, and ListModesResponse', () => {
      const card = {
        id: 'cinco-pontos-familia',
        name: 'Cinco Pontos da Família',
        description: 'Modo tradicional com bucho e bônus de passe',
        version: 2,
        players: {
          min: 2,
          max: 4,
          teamModes: ['individual', 'pairs'] as ('individual' | 'pairs')[],
        },
        highlights: ['Bucho opcional', 'Bônus de passe: 20', 'Todos passam: 50'],
        options: SAMPLE_OPTIONS,
      };
      expect(ModeCardSchema.parse(card)).toEqual(card);
      expect(ListModesResponseSchema.parse({ modes: [card] })).toEqual({ modes: [card] });

      const detail = {
        ...card,
        rulesSummary: ['Abre no 6-6', 'Soma das pontas múltipla de 5 pontua'],
      };
      expect(ModeDetailSchema.parse(detail)).toEqual(detail);

      // Reject > 4 highlights or binds inside options
      expect(
        ModeCardSchema.safeParse({
          ...card,
          highlights: ['1', '2', '3', '4', '5'],
        }).success,
      ).toBe(false);
      expect(
        ModeDetailSchema.safeParse({
          ...detail,
          ruleSet: {},
        }).success,
      ).toBe(false);
    });

    it('validates GET /api/health and GET /api/rooms/:code (PublicRoomInfo with modeName)', () => {
      expect(HealthResponseSchema.parse({ ok: true })).toEqual({ ok: true });

      const info = {
        code: 'ABC234',
        exists: true,
        hasPassword: false,
        players: 2,
        maxPlayers: 4 as const,
        status: 'lobby' as const,
        modeName: 'Cinco Pontos da Família',
      };
      expect(PublicRoomInfoSchema.parse(info)).toEqual(info);
      expect(PublicRoomInfoSchema.safeParse({ ...info, modeName: undefined }).success).toBe(false);
      expect(PublicRoomInfoSchema.safeParse({ ...info, extra: true }).success).toBe(false);
    });

    it('validates POST /api/rooms with required modeId and optional options', () => {
      const req = {
        nickname: 'Ana',
        password: 'secret',
        modeId: 'cinco-pontos-familia',
        options: { bucho: true, meta: '150' },
        teamMode: 'pairs' as const,
        aids: { scoringHint: true },
      };
      expect(CreateRoomRequestSchema.parse(req)).toEqual(req);
      expect(
        CreateRoomRequestSchema.parse({ nickname: 'Ana', modeId: 'cinco-pontos-mvp' }),
      ).toEqual({
        nickname: 'Ana',
        modeId: 'cinco-pontos-mvp',
      });

      // modeId is mandatory in v2
      expect(CreateRoomRequestSchema.safeParse({ nickname: 'Ana' }).success).toBe(false);
      expect(
        CreateRoomRequestSchema.safeParse({
          nickname: 'Ana',
          modeId: 'cinco-pontos-mvp',
          config: {},
        }).success,
      ).toBe(false);

      const res = {
        roomCode: 'XYZ789',
        playerToken: 'tok_123456',
        seat: 0 as const,
        isHost: true as const,
      };
      expect(CreateRoomResponseSchema.parse(res)).toEqual(res);
    });

    it('validates POST /api/rooms/:code/join request and response', () => {
      expect(JoinRoomRequestSchema.parse({ nickname: 'Beto' })).toEqual({ nickname: 'Beto' });
      const res = {
        roomCode: 'XYZ789',
        playerToken: 'tok_abcdef',
        seat: 2 as const,
        isHost: false as const,
      };
      expect(JoinRoomResponseSchema.parse(res)).toEqual(res);
    });
  });

  describe('WebSocket v2 Client -> Server messages', () => {
    const validClientMessages: ClientMessage[] = [
      { v: 2, t: 'hello', token: 'token-123' },
      {
        v: 2,
        t: 'setConfig',
        config: {
          modeId: 'cinco-pontos-familia',
          options: { bucho: false, meta: '150' },
          teamMode: 'individual',
          aids: { scoringHint: true },
        },
      },
      { v: 2, t: 'swapSeats', seatA: 0, seatB: 2 },
      { v: 2, t: 'start' },
      { v: 2, t: 'play', pieceId: '3-5', arm: 'up' },
      { v: 2, t: 'draw' },
      { v: 2, t: 'pass' },
      { v: 2, t: 'nextRound' },
      { v: 2, t: 'rematch' },
      { v: 2, t: 'chat', text: 'Boa jogada!' },
      { v: 2, t: 'leave' },
      { v: 2, t: 'ping', ts: 1700000000000 },
    ];

    it('accepts every valid v2 ClientMessage (object and JSON string)', () => {
      for (const msg of validClientMessages) {
        expect(ClientMessageSchema.parse(msg)).toEqual(msg);
        expect(parseClientMessage(msg)).toEqual({ ok: true, data: msg });
        expect(parseClientMessage(JSON.stringify(msg))).toEqual({ ok: true, data: msg });
      }
    });

    it('rejects all v: 1 ClientMessages', () => {
      for (const msg of validClientMessages) {
        const v1 = { ...msg, v: 1 };
        expect(ClientMessageSchema.safeParse(v1).success).toBe(false);
        const parsed = parseClientMessage(v1);
        expect(parsed.ok).toBe(false);
      }
      expect(parseClientMessage({ v: 1, t: 'play', pieceId: '3-5', side: 'left' }).ok).toBe(false);
    });

    it('accepts all four arms and rejects legacy side on play', () => {
      for (const arm of ['left', 'right', 'up', 'down'] as const) {
        expect(ArmSchema.parse(arm)).toBe(arm);
        expect(parseClientMessage({ v: 2, t: 'play', pieceId: '2-6', arm }).ok).toBe(true);
      }
      expect(parseClientMessage({ v: 2, t: 'play', pieceId: '2-6', side: 'left' }).ok).toBe(false);
      expect(parseClientMessage({ v: 2, t: 'play', pieceId: '2-6', arm: 'center' }).ok).toBe(false);
      expect(parseClientMessage({ v: 2, t: 'play', pieceId: '6-0', arm: 'left' }).ok).toBe(false);
    });

    it('rejects extra unknown fields and invalid chat text', () => {
      for (const msg of validClientMessages) {
        expect(parseClientMessage({ ...msg, unexpected: 'nope' }).ok).toBe(false);
      }
      expect(parseClientMessage({ v: 2, t: 'chat', text: '   ' }).ok).toBe(false);
      expect(
        parseClientMessage({ v: 2, t: 'chat', text: 'a'.repeat(CHAT_MAX_LENGTH + 1) }).ok,
      ).toBe(false);
    });
  });

  describe('WebSocket v2 Server -> Client messages', () => {
    const sampleEvents: GameEvent[] = [
      { type: 'round-started', round: 1, starterSeat: 0 },
      { type: 'played', seat: 0, pieceId: '6-6', arm: 'left' },
      { type: 'drew', seat: 1 },
      { type: 'passed', seat: 2 },
      { type: 'scored', seat: 0, team: null, points: 10, ends: [4, 1, 5] },
      { type: 'bonus', seat: 0, team: null, kind: 'win-with-double', points: 20 },
      { type: 'bonus', seat: 1, team: 1, kind: 'pass', points: 20, note: 'Passe na cadeia' },
      { type: 'bonus', seat: 0, team: 0, kind: 'all-others-pass', points: 50 },
      {
        type: 'round-ended',
        result: {
          kind: 'domino',
          winnerSeats: [0],
          pointsAwarded: 25,
          handTotals: { 0: 0, 1: 12, 2: 8, 3: 5 },
          bonusTotals: { 0: 70, 1: 0 },
          hadBucho: true,
        },
      },
      {
        type: 'game-ended',
        winners: [0],
        finalScores: [{ key: '0', label: 'Ana', seats: [0], points: 105 }],
        reason: 'target',
      },
    ];

    const validServerMessages: ServerMessage[] = [
      {
        v: 2,
        t: 'welcome',
        you: { seat: 0, nickname: 'Ana', isHost: true },
        serverTime: 1700000000000,
      },
      {
        v: 2,
        t: 'room',
        code: 'ABC234',
        status: 'lobby',
        hostSeat: 0,
        config: {
          modeId: 'cinco-pontos-familia',
          modeName: 'Cinco Pontos da Família',
          modeVersion: 1,
          options: { bucho: true, meta: '100' },
          teamMode: 'individual',
          aids: DEFAULT_AIDS,
        },
        optionsSchema: SAMPLE_OPTIONS,
        rulesSummary: ['Abre no 6-6', 'Bucho com 4 braços'],
        players: [
          { seat: 0, nickname: 'Ana', connected: true, team: null },
          { seat: 1, nickname: 'Beto', connected: true, team: null },
        ],
        maxPlayers: 4,
      },
      {
        v: 2,
        t: 'game',
        ...makeValidPlayerView(),
      },
      {
        v: 2,
        t: 'event',
        seq: 2,
        events: sampleEvents,
      },
      {
        v: 2,
        t: 'chat',
        id: 'msg-1',
        seat: 1,
        nickname: 'Beto',
        text: 'Boa!',
        ts: 1700000000100,
      },
      {
        v: 2,
        t: 'presence',
        seat: 1,
        connected: false,
        graceEndsAt: 1700000060100,
      },
      {
        v: 2,
        t: 'error',
        code: 'ARM_LOCKED',
        message: 'Braço lateral ainda bloqueado',
        ref: 'play',
      },
      {
        v: 2,
        t: 'pong',
        ts: 1700000000000,
      },
    ];

    it('accepts every valid v2 ServerMessage (object and JSON string)', () => {
      for (const msg of validServerMessages) {
        expect(ServerMessageSchema.parse(msg)).toEqual(msg);
        expect(parseServerMessage(msg)).toEqual({ ok: true, data: msg });
        expect(parseServerMessage(JSON.stringify(msg))).toEqual({ ok: true, data: msg });
      }
    });

    it('rejects all v: 1 ServerMessages', () => {
      for (const msg of validServerMessages) {
        const v1 = { ...msg, v: 1 };
        expect(ServerMessageSchema.safeParse(v1).success).toBe(false);
        expect(parseServerMessage(v1).ok).toBe(false);
      }
    });

    it('validates BoardView (empty, spinner, locked arms) and rejects invalid shapes', () => {
      const emptyBoard: BoardView = {
        center: null,
        spinner: false,
        arms: { left: [], right: [], up: [], down: [] },
        openEnds: [],
        endsSum: null,
        lockedArms: ['up', 'down'],
      };
      expect(BoardViewSchema.parse(emptyBoard)).toEqual(emptyBoard);
      expect(BoardViewSchema.parse(makeValidBoardView())).toEqual(makeValidBoardView());

      expect(BoardViewSchema.safeParse({ ...emptyBoard, chain: [] }).success).toBe(false);
      expect(
        BoardViewSchema.safeParse({
          ...emptyBoard,
          arms: { left: [], right: [] },
        }).success,
      ).toBe(false);
    });

    it('validates bonus events and rejects invalid bonus kinds', () => {
      for (const kind of ['win-with-double', 'pass', 'all-others-pass'] as const) {
        expect(BonusKindSchema.parse(kind)).toBe(kind);
        expect(
          BonusEventSchema.parse({
            type: 'bonus',
            seat: 0,
            team: null,
            kind,
            points: 20,
          }),
        ).toMatchObject({ kind, points: 20 });
      }

      expect(
        BonusEventSchema.safeParse({
          type: 'bonus',
          seat: 0,
          team: null,
          kind: 'pass-chain',
          points: 20,
        }).success,
      ).toBe(false);
    });

    it('rejects RuleSet / binds inside room snapshot and PlayerView', () => {
      const roomMsg = validServerMessages[1]!;
      expect(
        parseServerMessage({
          ...roomMsg,
          optionsSchema: [
            {
              ...SAMPLE_OPTIONS[0],
              binds: { type: 'boolean', true: [], false: [] },
            },
          ],
        }).ok,
      ).toBe(false);
      expect(parseServerMessage({ ...roomMsg, ruleSet: {} }).ok).toBe(false);

      const view = makeValidPlayerView();
      expect(PlayerViewSchema.safeParse({ ...view, ruleSet: {} }).success).toBe(false);
      expect(
        PlayerViewSchema.safeParse({
          ...view,
          aids: { playable: [{ pieceId: '2-5', sides: ['left'] }] },
        }).success,
      ).toBe(false);
    });

    it('validates GameEvent variants strictly', () => {
      for (const event of sampleEvents) {
        expect(GameEventSchema.parse(event)).toEqual(event);
        expect(GameEventSchema.safeParse({ ...event, extra: true }).success).toBe(false);
      }
      expect(GameEventSchema.safeParse({ type: 'played', seat: 0, pieceId: '5-5', side: 'left' }).success).toBe(
        false,
      );
    });
  });
});
