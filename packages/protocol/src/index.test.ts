import {
  DEFAULT_GAME_CONFIG,
  PRESET_INDIVIDUAL_COM_COMPRA,
  PRESET_PAIRS,
  type GameConfig,
  type GameEvent,
  type PlayerView,
  type RuleErrorCode,
} from '@domino/rules';
import { describe, expect, it } from 'vitest';
import {
  CHAT_MAX_LENGTH,
  ClientMessageSchema,
  CreateRoomRequestSchema,
  CreateRoomResponseSchema,
  ERROR_CODES,
  ErrorPayloadSchema,
  GameConfigSchema,
  GameEventSchema,
  HealthResponseSchema,
  HTTP_ERROR_CODES,
  HttpErrorResponseSchema,
  JoinRoomRequestSchema,
  JoinRoomResponseSchema,
  NicknameSchema,
  parseClientMessage,
  parseServerMessage,
  PasswordSchema,
  PlayerViewSchema,
  PROTOCOL_VERSION,
  PublicRoomInfoSchema,
  RoomCodeParamsSchema,
  RoomCodeSchema,
  RULE_ERROR_CODES,
  ServerMessageSchema,
  SUPPORTED_RULES_VERSION,
  WS_ERROR_CODES,
  type ClientMessage,
  type ServerMessage,
} from './index.js';

function makeValidPlayerView(): PlayerView {
  return {
    seq: 1,
    phase: 'playing',
    round: 1,
    mySeat: 0,
    turnSeat: 1,
    myHand: ['0-1', '2-5', '6-6'],
    board: {
      chain: [{ pieceId: '5-5', flipped: false, side: 'start' }],
      ends: [5, 5],
    },
    handCounts: { 0: 3, 1: 7, 2: 7, 3: 7 },
    boneyardCount: 0,
    scores: [
      { key: '0', label: 'Ana', seats: [0], points: 10 },
      { key: '1', label: 'Beto', seats: [1], points: 0 },
    ],
    targetPoints: 100,
    aids: {
      playable: [{ pieceId: '2-5', sides: ['left', 'right'] }],
      ends: [5, 5],
      boneyardCount: 0,
      handCounts: { 0: 3, 1: 7, 2: 7, 3: 7 },
      scoringMoves: [{ pieceId: '2-5', side: 'left', points: 5 }],
      remainingByNumber: [3, 3, 3, 4, 4, 2, 2],
      suggested: { pieceId: '2-5', side: 'left' },
    },
    canDraw: false,
    canPass: false,
  };
}

describe('@domino/protocol', () => {
  it('exposes protocol and rules versions', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(SUPPORTED_RULES_VERSION).toBe(1);
  });

  describe('errors', () => {
    it('defines all HTTP, WS, and RuleErrorCode constants', () => {
      expect(HTTP_ERROR_CODES.ROOM_NOT_FOUND).toBe('ROOM_NOT_FOUND');
      expect(HTTP_ERROR_CODES.ROOM_FULL).toBe('ROOM_FULL');
      expect(HTTP_ERROR_CODES.BAD_PASSWORD).toBe('BAD_PASSWORD');
      expect(HTTP_ERROR_CODES.GAME_ALREADY_STARTED).toBe('GAME_ALREADY_STARTED');
      expect(HTTP_ERROR_CODES.NICKNAME_TAKEN).toBe('NICKNAME_TAKEN');
      expect(HTTP_ERROR_CODES.INVALID_INPUT).toBe('INVALID_INPUT');
      expect(HTTP_ERROR_CODES.RATE_LIMITED).toBe('RATE_LIMITED');

      expect(WS_ERROR_CODES.UNAUTHORIZED).toBe('UNAUTHORIZED');
      expect(WS_ERROR_CODES.INVALID_MESSAGE).toBe('INVALID_MESSAGE');
      expect(WS_ERROR_CODES.NOT_HOST).toBe('NOT_HOST');
      expect(WS_ERROR_CODES.WRONG_PHASE).toBe('WRONG_PHASE');
      expect(WS_ERROR_CODES.RATE_LIMITED).toBe('RATE_LIMITED');

      const ruleCode: RuleErrorCode = RULE_ERROR_CODES.MUST_PLAY;
      expect(ruleCode).toBe('MUST_PLAY');
      expect(ERROR_CODES.BONEYARD_TOO_SMALL).toBe('BONEYARD_TOO_SMALL');
      expect(ERROR_CODES.GAME_OVER).toBe('GAME_OVER');
    });

    it('validates HTTP error payloads strictly', () => {
      const valid = { error: { code: 'ROOM_FULL', message: 'Sala cheia' } };
      expect(HttpErrorResponseSchema.parse(valid)).toEqual(valid);
      expect(ErrorPayloadSchema.parse(valid.error)).toEqual(valid.error);

      expect(
        HttpErrorResponseSchema.safeParse({
          error: { code: 'UNKNOWN_CODE', message: 'oops' },
        }).success,
      ).toBe(false);

      expect(
        HttpErrorResponseSchema.safeParse({
          error: { code: 'ROOM_FULL', message: 'Sala cheia', extra: true },
        }).success,
      ).toBe(false);

      expect(HttpErrorResponseSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    });
  });

  describe('HTTP schemas and primitives', () => {
    it('validates room codes (alphabet without 0/O/1/I)', () => {
      expect(RoomCodeSchema.parse('ABCDEF')).toBe('ABCDEF');
      expect(RoomCodeSchema.parse('  abc234  ')).toBe('ABC234');
      expect(RoomCodeParamsSchema.parse({ code: 'xyz789' })).toEqual({ code: 'XYZ789' });

      for (const bad of ['ABC0EF', 'ABCOEF', 'ABC1EF', 'ABCIEF', 'ABCDE', 'ABCDEFG', 'ABC-EF']) {
        expect(RoomCodeSchema.safeParse(bad).success).toBe(false);
      }
    });

    it('validates nicknames (1-20 trimmed, no control/zero-width chars)', () => {
      expect(NicknameSchema.parse('  Ana Maria  ')).toBe('Ana Maria');
      expect(NicknameSchema.parse('João_2')).toBe('João_2');
      expect(NicknameSchema.parse('a'.repeat(20))).toBe('a'.repeat(20));

      expect(NicknameSchema.safeParse('').success).toBe(false);
      expect(NicknameSchema.safeParse('   \t\n ').success).toBe(false);
      expect(NicknameSchema.safeParse('a'.repeat(21)).success).toBe(false);
      expect(NicknameSchema.safeParse('Ana\nMaria').success).toBe(false);
      expect(NicknameSchema.safeParse('Ana\x00').success).toBe(false);
      expect(NicknameSchema.safeParse('Ana\u200BMaria').success).toBe(false);
      expect(NicknameSchema.safeParse('Ana\u200DMaria').success).toBe(false);
      expect(NicknameSchema.safeParse('Ana\uFEFFMaria').success).toBe(false);
      expect(NicknameSchema.safeParse('\uFEFF').success).toBe(false);
    });

    it('validates passwords (1-64 chars)', () => {
      expect(PasswordSchema.parse('x')).toBe('x');
      expect(PasswordSchema.parse('p'.repeat(64))).toBe('p'.repeat(64));
      expect(PasswordSchema.safeParse('').success).toBe(false);
      expect(PasswordSchema.safeParse('p'.repeat(65)).success).toBe(false);
    });

    it('validates GameConfig presets from @domino/rules', () => {
      const configs: GameConfig[] = [
        DEFAULT_GAME_CONFIG,
        PRESET_PAIRS,
        PRESET_INDIVIDUAL_COM_COMPRA,
      ];
      for (const config of configs) {
        expect(GameConfigSchema.parse(config)).toEqual(config);
      }
      expect(GameConfigSchema.safeParse({ ...DEFAULT_GAME_CONFIG, extra: 1 }).success).toBe(false);
    });

    it('validates GET /api/health responses', () => {
      expect(HealthResponseSchema.parse({ ok: true })).toEqual({ ok: true });
      expect(HealthResponseSchema.parse({ ok: true, version: '0.1.0' })).toEqual({
        ok: true,
        version: '0.1.0',
      });
      expect(HealthResponseSchema.safeParse({ ok: 'yes' }).success).toBe(false);
      expect(HealthResponseSchema.safeParse({ ok: true, extra: 1 }).success).toBe(false);
    });

    it('validates GET /api/rooms/:code PublicRoomInfo', () => {
      const info = {
        code: 'ABC234',
        exists: true,
        hasPassword: false,
        players: 2,
        maxPlayers: 4 as const,
        status: 'lobby' as const,
      };
      expect(PublicRoomInfoSchema.parse(info)).toEqual(info);
      expect(PublicRoomInfoSchema.safeParse({ ...info, players: 5 }).success).toBe(false);
      expect(PublicRoomInfoSchema.safeParse({ ...info, maxPlayers: 2 }).success).toBe(false);
      expect(PublicRoomInfoSchema.safeParse({ ...info, extra: true }).success).toBe(false);
    });

    it('validates POST /api/rooms request and response', () => {
      const req = {
        nickname: 'Ana',
        password: 'secret',
        config: {
          teamMode: 'pairs' as const,
          targetPoints: 150 as const,
          aids: { scoringHint: true },
        },
      };
      expect(CreateRoomRequestSchema.parse(req)).toEqual(req);
      expect(CreateRoomRequestSchema.parse({ nickname: 'Ana' })).toEqual({ nickname: 'Ana' });
      expect(
        CreateRoomRequestSchema.safeParse({ nickname: 'Ana', extra: 1 }).success,
      ).toBe(false);
      expect(
        CreateRoomRequestSchema.safeParse({
          nickname: 'Ana',
          config: { unknownField: 1 },
        }).success,
      ).toBe(false);
      expect(
        CreateRoomRequestSchema.safeParse({
          nickname: 'Ana',
          config: { aids: { unknownAid: true } },
        }).success,
      ).toBe(false);

      const res = {
        roomCode: 'XYZ789',
        playerToken: 'tok_123456',
        seat: 0 as const,
        isHost: true as const,
      };
      expect(CreateRoomResponseSchema.parse(res)).toEqual(res);
      expect(CreateRoomResponseSchema.safeParse({ ...res, seat: 1 }).success).toBe(false);
      expect(CreateRoomResponseSchema.safeParse({ ...res, isHost: false }).success).toBe(false);
      expect(CreateRoomResponseSchema.safeParse({ ...res, extra: 1 }).success).toBe(false);
    });

    it('validates POST /api/rooms/:code/join request and response', () => {
      expect(JoinRoomRequestSchema.parse({ nickname: 'Beto' })).toEqual({ nickname: 'Beto' });
      expect(JoinRoomRequestSchema.parse({ nickname: 'Beto', password: 'pw' })).toEqual({
        nickname: 'Beto',
        password: 'pw',
      });
      expect(
        JoinRoomRequestSchema.safeParse({ nickname: 'Beto', extra: 'x' }).success,
      ).toBe(false);

      const res = {
        roomCode: 'XYZ789',
        playerToken: 'tok_abcdef',
        seat: 2 as const,
        isHost: false as const,
      };
      expect(JoinRoomResponseSchema.parse(res)).toEqual(res);
      expect(JoinRoomResponseSchema.safeParse({ ...res, seat: 4 }).success).toBe(false);
      expect(JoinRoomResponseSchema.safeParse({ ...res, isHost: true }).success).toBe(false);
      expect(JoinRoomResponseSchema.safeParse({ ...res, extra: 1 }).success).toBe(false);
    });
  });

  describe('WebSocket Client -> Server messages', () => {
    const validClientMessages: ClientMessage[] = [
      { v: 1, t: 'hello', token: 'token-123' },
      { v: 1, t: 'setConfig', config: { targetPoints: 200, drawEnabled: true } },
      { v: 1, t: 'swapSeats', seatA: 0, seatB: 2 },
      { v: 1, t: 'start' },
      { v: 1, t: 'play', pieceId: '3-5', side: 'left' },
      { v: 1, t: 'draw' },
      { v: 1, t: 'pass' },
      { v: 1, t: 'nextRound' },
      { v: 1, t: 'rematch' },
      { v: 1, t: 'chat', text: 'Boa jogada!' },
      { v: 1, t: 'leave' },
      { v: 1, t: 'ping', ts: 1700000000000 },
    ];

    it('accepts every valid ClientMessage type (object and JSON string)', () => {
      for (const msg of validClientMessages) {
        expect(ClientMessageSchema.parse(msg)).toEqual(msg);
        expect(parseClientMessage(msg)).toEqual({ ok: true, data: msg });
        expect(parseClientMessage(JSON.stringify(msg))).toEqual({ ok: true, data: msg });
      }
    });

    it('rejects extra unknown fields on ClientMessages (.strict())', () => {
      for (const msg of validClientMessages) {
        const withExtra = { ...msg, unexpected: 'nope' };
        expect(ClientMessageSchema.safeParse(withExtra).success).toBe(false);
        expect(parseClientMessage(withExtra).ok).toBe(false);
      }
    });

    it('validates chat text rules (trimmed, non-empty, max 280 chars)', () => {
      const padded = parseClientMessage({ v: 1, t: 'chat', text: '  olá!  ' });
      expect(padded).toEqual({ ok: true, data: { v: 1, t: 'chat', text: 'olá!' } });

      const exact280 = 'a'.repeat(CHAT_MAX_LENGTH);
      expect(parseClientMessage({ v: 1, t: 'chat', text: ` ${exact280} ` }).ok).toBe(true);

      const literalScript = '<script>alert(1)</script>';
      expect(parseClientMessage({ v: 1, t: 'chat', text: literalScript })).toEqual({
        ok: true,
        data: { v: 1, t: 'chat', text: literalScript },
      });

      expect(parseClientMessage({ v: 1, t: 'chat', text: '' }).ok).toBe(false);
      expect(parseClientMessage({ v: 1, t: 'chat', text: '   \n\t  ' }).ok).toBe(false);
      expect(
        parseClientMessage({ v: 1, t: 'chat', text: 'a'.repeat(CHAT_MAX_LENGTH + 1) }).ok,
      ).toBe(false);
    });

    it('rejects wrong types and invalid pieceId / side / seat', () => {
      expect(parseClientMessage({ v: 1, t: 'play', pieceId: '6-0', side: 'left' }).ok).toBe(false);
      expect(parseClientMessage({ v: 1, t: 'play', pieceId: '0-7', side: 'left' }).ok).toBe(false);
      expect(parseClientMessage({ v: 1, t: 'play', pieceId: '0-6', side: 'top' }).ok).toBe(false);
      expect(parseClientMessage({ v: 1, t: 'swapSeats', seatA: 0, seatB: 4 }).ok).toBe(false);
      expect(parseClientMessage({ v: 1, t: 'ping', ts: -5 }).ok).toBe(false);
      expect(parseClientMessage({ v: 1, t: 'ping', ts: '123' }).ok).toBe(false);
      expect(parseClientMessage({ v: 1, t: 'hello', token: '' }).ok).toBe(false);
    });

    it('handles invalid JSON, non-object, wrong version, and unknown t cleanly', () => {
      for (const bad of [
        '{invalid json',
        '',
        null,
        undefined,
        123,
        ['hello'],
        {},
        { t: 'ping', ts: 1 },
        { v: 2, t: 'ping', ts: 1 },
        { v: 1, t: 'unknown' },
        { v: 1, t: 'ready' },
      ]) {
        const res = parseClientMessage(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(WS_ERROR_CODES.INVALID_MESSAGE);
          expect(res.error.message.length).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('WebSocket Server -> Client messages', () => {
    const sampleEvents: GameEvent[] = [
      { type: 'round-started', round: 1, starterSeat: 0 },
      { type: 'played', seat: 0, pieceId: '5-5', side: 'left' },
      { type: 'drew', seat: 1 },
      { type: 'passed', seat: 2 },
      { type: 'scored', seat: 0, team: null, points: 10, ends: [5, 5] },
      {
        type: 'round-ended',
        result: {
          kind: 'domino',
          winnerSeats: [0],
          pointsAwarded: 25,
          handTotals: { 0: 0, 1: 12, 2: 8, 3: 5 },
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
        v: 1,
        t: 'welcome',
        you: { seat: 0, nickname: 'Ana', isHost: true },
        serverTime: 1700000000000,
      },
      {
        v: 1,
        t: 'room',
        code: 'ABC234',
        status: 'lobby',
        hostSeat: 0,
        config: DEFAULT_GAME_CONFIG,
        players: [
          { seat: 0, nickname: 'Ana', connected: true, team: null },
          { seat: 1, nickname: 'Beto', connected: true, team: null },
        ],
        maxPlayers: 4,
      },
      {
        v: 1,
        t: 'game',
        ...makeValidPlayerView(),
      },
      {
        v: 1,
        t: 'event',
        seq: 2,
        events: sampleEvents,
      },
      {
        v: 1,
        t: 'chat',
        id: 'msg-1',
        seat: 1,
        nickname: 'Beto',
        text: 'Boa!',
        ts: 1700000000100,
      },
      {
        v: 1,
        t: 'presence',
        seat: 1,
        connected: false,
        graceEndsAt: 1700000060100,
      },
      {
        v: 1,
        t: 'error',
        code: 'NOT_YOUR_TURN',
        message: 'Aguarde sua vez',
        ref: 'play',
      },
      {
        v: 1,
        t: 'pong',
        ts: 1700000000000,
      },
    ];

    it('accepts every valid ServerMessage type (object and JSON string)', () => {
      for (const msg of validServerMessages) {
        expect(ServerMessageSchema.parse(msg)).toEqual(msg);
        expect(parseServerMessage(msg)).toEqual({ ok: true, data: msg });
        expect(parseServerMessage(JSON.stringify(msg))).toEqual({ ok: true, data: msg });
      }
    });

    it('validates PlayerView optional fields and rejects extra keys', () => {
      const roundOverView: PlayerView = {
        ...makeValidPlayerView(),
        phase: 'round-over',
        turnSeat: null,
        lastResult: {
          kind: 'blocked',
          winnerSeats: [0, 2],
          pointsAwarded: 15,
          handTotals: { 0: 4, 1: 10, 2: 5, 3: 6 },
        },
        finalHands: {
          0: ['0-4'],
          1: ['4-6'],
          2: ['0-5'],
          3: ['1-5'],
        },
        aids: {},
      };

      expect(PlayerViewSchema.parse(roundOverView)).toEqual(roundOverView);
      expect(PlayerViewSchema.safeParse({ ...roundOverView, extra: 1 }).success).toBe(false);
      expect(
        PlayerViewSchema.safeParse({
          ...roundOverView,
          aids: { unknownAid: true },
        }).success,
      ).toBe(false);
      expect(
        PlayerViewSchema.safeParse({
          ...roundOverView,
          board: { ...roundOverView.board, extra: true },
        }).success,
      ).toBe(false);
    });

    it('validates GameEvent variants strictly', () => {
      for (const event of sampleEvents) {
        expect(GameEventSchema.parse(event)).toEqual(event);
        expect(GameEventSchema.safeParse({ ...event, extra: true }).success).toBe(false);
      }
      expect(GameEventSchema.safeParse({ type: 'unknown' }).success).toBe(false);
    });

    it('rejects extra unknown fields on ServerMessages (.strict())', () => {
      for (const msg of validServerMessages) {
        const withExtra = { ...msg, extra: 123 };
        expect(ServerMessageSchema.safeParse(withExtra).success).toBe(false);
        expect(parseServerMessage(withExtra).ok).toBe(false);
      }
    });

    it('rejects invalid JSON, wrong version, and unknown t in parseServerMessage', () => {
      for (const bad of ['{bad', null, { v: 2, t: 'pong', ts: 1 }, { v: 1, t: 'snapshot' }]) {
        const res = parseServerMessage(bad);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe(WS_ERROR_CODES.INVALID_MESSAGE);
        }
      }
    });
  });
});
