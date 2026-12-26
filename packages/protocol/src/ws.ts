import type {
  Arm,
  BoardOpenEnd,
  BoardView,
  BonusEvent,
  BonusKind,
  GamePhase,
  PieceId,
  Placed,
  RoundResult,
  Score,
  Seat,
} from '@domino/rules';
import { z } from 'zod';
import { WS_ERROR_CODES, WsErrorCodeSchema } from './errors.js';
import {
  AidsConfigSchema,
  MAX_PLAYERS,
  ModeIdSchema,
  NicknameSchema,
  PartialAidsConfigSchema,
  RoomCodeSchema,
  RoomOptionPublicSchema,
  RoomOptionValuesSchema,
  RoomStatusSchema,
  SeatSchema,
  TeamModeSchema,
} from './http.js';
import { ALL_PIECES } from './pieces.js';

/** Maximum character length for live chat messages after trimming. */
export const CHAT_MAX_LENGTH = 280 as const;

/** All 28 canonical domino piece identifiers (`0-0` through `6-6`, `a <= b`). */
export const CANONICAL_PIECE_IDS = ALL_PIECES;

const PROTOCOL_V = z.literal(2);
const SeatKeySchema = z.enum(['0', '1', '2', '3']);
const PipNumberSchema = z.number().int().min(0).max(6);

/** Schema for canonical `PieceId` (`0-0`..`6-6`, `a <= b`). */
export const PieceIdSchema: z.ZodType<PieceId> = z
  .enum(CANONICAL_PIECE_IDS as unknown as [PieceId, ...PieceId[]])
  .transform((pieceId): PieceId => pieceId);

/** Schema for v2 board placement arm (`'left' | 'right' | 'up' | 'down'`). */
export const ArmSchema: z.ZodType<Arm> = z.enum(['left', 'right', 'up', 'down']);

/** Schema for match lifecycle phase. */
export const GamePhaseSchema: z.ZodType<GamePhase> = z.enum([
  'playing',
  'round-over',
  'game-over',
]);

/** Schema for a piece placed on an arm of a v2 board. */
export const PlacedSchema: z.ZodType<Placed> = z
  .object({
    pieceId: PieceIdSchema,
    flipped: z.boolean(),
  })
  .strict();

/** Schema for an open end descriptor on a v2 board. */
export const BoardOpenEndSchema: z.ZodType<BoardOpenEnd> = z
  .object({
    arm: ArmSchema,
    value: PipNumberSchema,
    double: z.boolean(),
  })
  .strict();

/** Schema for the multi-arm v2 `BoardView`. */
export const BoardViewSchema: z.ZodType<BoardView> = z
  .object({
    center: PlacedSchema.nullable(),
    spinner: z.boolean(),
    arms: z
      .object({
        left: z.array(PlacedSchema),
        right: z.array(PlacedSchema),
        up: z.array(PlacedSchema),
        down: z.array(PlacedSchema),
      })
      .strict(),
    openEnds: z.array(BoardOpenEndSchema),
    endsSum: z.number().int().min(0).nullable(),
    lockedArms: z.array(ArmSchema),
  })
  .strict();

const SeatCountsSchema = z
  .record(SeatKeySchema, z.number().int().min(0))
  .transform((counts) => counts as Record<Seat, number>);

const SeatHandsSchema = z
  .record(SeatKeySchema, z.array(PieceIdSchema))
  .transform((hands) => hands as Record<Seat, PieceId[]>);

const BonusTotalsSchema = z
  .record(z.string().regex(/^\d+$/), z.number().int().min(0))
  .transform((totals) => totals as Record<number, number>);

/** Schema for a score entry (individual player or pair). */
export const ScoreSchema: z.ZodType<Score> = z
  .object({
    key: z.string(),
    label: z.string(),
    seats: z.array(SeatSchema),
    points: z.number().int().min(0),
  })
  .strict();

/** Schema for a completed round result. */
export const RoundResultSchema: z.ZodType<RoundResult, z.ZodTypeDef, unknown> = z
  .object({
    kind: z.enum(['domino', 'blocked', 'blocked-tie']),
    winnerSeats: z.array(SeatSchema),
    pointsAwarded: z.number().int().min(0),
    handTotals: SeatCountsSchema,
    bonusTotals: BonusTotalsSchema.optional(),
    hadBucho: z.boolean().optional(),
  })
  .strict();

/** Schema for a playable piece summary in `PlayerView.aids` (v2). */
export const PlayablePieceSchema = z
  .object({
    pieceId: PieceIdSchema,
    arms: z.array(ArmSchema),
  })
  .strict();

/** Schema for a scoring move hint in `PlayerView.aids` (v2). */
export const ScoringMoveSchema = z
  .object({
    pieceId: PieceIdSchema,
    arm: ArmSchema,
    points: z.number().int().positive(),
  })
  .strict();

/** Schema for a suggested move in `PlayerView.aids` (v2). */
export const SuggestedMoveSchema = z
  .object({
    pieceId: PieceIdSchema,
    arm: ArmSchema,
  })
  .strict();

/** Schema for optional aids included in `PlayerView` (v2). */
export const PlayerViewAidsSchema = z
  .object({
    playable: z.array(PlayablePieceSchema).optional(),
    endsSum: z.number().int().min(0).nullable().optional(),
    boneyardCount: z.number().int().min(0).max(28).optional(),
    handCounts: SeatCountsSchema.optional(),
    scoringMoves: z.array(ScoringMoveSchema).optional(),
    remainingByNumber: z.array(z.number().int().min(0).max(7)).length(7).optional(),
    suggested: SuggestedMoveSchema.optional(),
  })
  .strict();

const PlayerViewShape = {
  seq: z.number().int().min(0),
  phase: GamePhaseSchema,
  round: z.number().int().min(1),
  mySeat: SeatSchema,
  turnSeat: SeatSchema.nullable(),
  myHand: z.array(PieceIdSchema),
  board: BoardViewSchema,
  handCounts: SeatCountsSchema,
  boneyardCount: z.number().int().min(0).max(28),
  scores: z.array(ScoreSchema),
  targetPoints: z.number().int().positive(),
  lastResult: RoundResultSchema.optional(),
  finalHands: SeatHandsSchema.optional(),
  aids: PlayerViewAidsSchema,
  canDraw: z.boolean(),
  canPass: z.boolean(),
};

/** Schema for filtered per-player game view (`PlayerView`, v2). */
export const PlayerViewSchema = z.object(PlayerViewShape).strict();

/** Schema for bonus event kind. */
export const BonusKindSchema: z.ZodType<BonusKind> = z.enum([
  'win-with-double',
  'pass',
  'all-others-pass',
]);

/** Schema for a bonus domain event emitted in `event` WS messages. */
export const BonusEventSchema = z
  .object({
    type: z.literal('bonus'),
    seat: SeatSchema,
    team: z.number().int().nullable(),
    kind: BonusKindSchema,
    points: z.number().int().min(0),
    note: z.string().optional(),
  })
  .strict();

// Compile-time check ensuring BonusEventSchema aligns with BonusEvent from @domino/rules.
type AssertExactBonusEvent = z.infer<typeof BonusEventSchema> extends BonusEvent
  ? BonusEvent extends z.infer<typeof BonusEventSchema>
    ? true
    : never
  : never;
const _bonusEventCheck: AssertExactBonusEvent = true;
void _bonusEventCheck;

/** Schema for domain events emitted in `event` WS messages (v2). */
export const GameEventSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('round-started'),
      round: z.number().int().min(1),
      starterSeat: SeatSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('played'),
      seat: SeatSchema,
      pieceId: PieceIdSchema,
      arm: ArmSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('drew'),
      seat: SeatSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('passed'),
      seat: SeatSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('scored'),
      seat: SeatSchema,
      team: z.number().int().nullable(),
      points: z.number().int().min(0),
      ends: z.array(PipNumberSchema).min(1).max(4),
    })
    .strict(),
  BonusEventSchema,
  z
    .object({
      type: z.literal('round-ended'),
      result: RoundResultSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('game-ended'),
      winners: z.array(SeatSchema),
      finalScores: z.array(ScoreSchema),
      reason: z.enum(['target', 'abandoned']),
    })
    .strict(),
]);

/** Schema for trimmed, non-empty chat text (1–280 characters). */
export const ChatTextSchema = z.string().trim().min(1).max(CHAT_MAX_LENGTH);

/** Schema for a player entry inside the `room` snapshot message. */
export const RoomPlayerSchema = z
  .object({
    seat: SeatSchema,
    nickname: NicknameSchema,
    connected: z.boolean(),
    team: z.number().int().nullable(),
  })
  .strict();

/** Schema for partial room config updates sent in `setConfig` (v2). */
export const SetRoomConfigPayloadSchema = z
  .object({
    modeId: ModeIdSchema.optional(),
    options: RoomOptionValuesSchema.optional(),
    teamMode: TeamModeSchema.optional(),
    aids: PartialAidsConfigSchema.optional(),
  })
  .strict();

/** Schema for the effective room configuration inside the `room` snapshot (v2). */
export const RoomConfigSnapshotSchema = z
  .object({
    modeId: ModeIdSchema,
    modeName: z.string().min(1),
    modeVersion: z.number().int().min(1),
    options: RoomOptionValuesSchema,
    teamMode: TeamModeSchema,
    aids: AidsConfigSchema,
  })
  .strict();

// ---------------------------------------------------------------------------
// Client -> Server messages (v: 2)
// ---------------------------------------------------------------------------

/** Client -> Server `hello` message (must be the first message after WS connect). */
export const HelloMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('hello'),
    token: z.string().min(1),
  })
  .strict();

/** Client -> Server `setConfig` message (host only, lobby only). */
export const SetConfigMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('setConfig'),
    config: SetRoomConfigPayloadSchema,
  })
  .strict();

/** Client -> Server `swapSeats` message (host only, lobby only). */
export const SwapSeatsMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('swapSeats'),
    seatA: SeatSchema,
    seatB: SeatSchema,
  })
  .strict();

/** Client -> Server `start` message (host only, lobby only). */
export const StartMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('start'),
  })
  .strict();

/** Client -> Server `play` message (v2 uses `arm`). */
export const PlayMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('play'),
    pieceId: PieceIdSchema,
    arm: ArmSchema,
  })
  .strict();

/** Client -> Server `draw` message. */
export const DrawMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('draw'),
  })
  .strict();

/** Client -> Server `pass` message. */
export const PassMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('pass'),
  })
  .strict();

/** Client -> Server `nextRound` message. */
export const NextRoundMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('nextRound'),
  })
  .strict();

/** Client -> Server `rematch` message (host only, after `game-ended`). */
export const RematchMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('rematch'),
  })
  .strict();

/** Client -> Server `chat` message. */
export const ChatClientMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('chat'),
    text: ChatTextSchema,
  })
  .strict();

/** Client -> Server `leave` message (intentional exit). */
export const LeaveMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('leave'),
  })
  .strict();

/** Client -> Server `ping` heartbeat message. */
export const PingMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('ping'),
    ts: z.number().finite().nonnegative(),
  })
  .strict();

/** Discriminated union schema for all Client -> Server WebSocket messages (v2). */
export const ClientMessageSchema = z.discriminatedUnion('t', [
  HelloMessageSchema,
  SetConfigMessageSchema,
  SwapSeatsMessageSchema,
  StartMessageSchema,
  PlayMessageSchema,
  DrawMessageSchema,
  PassMessageSchema,
  NextRoundMessageSchema,
  RematchMessageSchema,
  ChatClientMessageSchema,
  LeaveMessageSchema,
  PingMessageSchema,
]);

/** Schema for Client -> Server message type names (`t`). */
export const ClientMessageTypeSchema = z.enum([
  'hello',
  'setConfig',
  'swapSeats',
  'start',
  'play',
  'draw',
  'pass',
  'nextRound',
  'rematch',
  'chat',
  'leave',
  'ping',
]);

// ---------------------------------------------------------------------------
// Server -> Client messages (v: 2)
// ---------------------------------------------------------------------------

/** Server -> Client `welcome` message sent after valid `hello`. */
export const WelcomeMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('welcome'),
    you: z
      .object({
        seat: SeatSchema,
        nickname: NicknameSchema,
        isHost: z.boolean(),
      })
      .strict(),
    serverTime: z.number().finite().nonnegative(),
  })
  .strict();

/** Server -> Client `room` snapshot message (v2). */
export const RoomMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('room'),
    code: RoomCodeSchema,
    status: RoomStatusSchema,
    hostSeat: SeatSchema,
    config: RoomConfigSnapshotSchema,
    optionsSchema: z.array(RoomOptionPublicSchema),
    rulesSummary: z.array(z.string()),
    players: z.array(RoomPlayerSchema),
    maxPlayers: z.literal(MAX_PLAYERS),
  })
  .strict();

/** Server -> Client `game` message carrying the recipient's `PlayerView` (v2). */
export const GameMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('game'),
    ...PlayerViewShape,
  })
  .strict();

/** Server -> Client `event` message carrying domain events for animations (v2). */
export const EventMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('event'),
    seq: z.number().int().min(0),
    events: z.array(GameEventSchema),
  })
  .strict();

/** Server -> Client `chat` live broadcast message. */
export const ChatServerMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('chat'),
    id: z.string().min(1),
    seat: SeatSchema,
    nickname: NicknameSchema,
    text: ChatTextSchema,
    ts: z.number().finite().nonnegative(),
  })
  .strict();

/** Server -> Client `presence` update message. */
export const PresenceMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('presence'),
    seat: SeatSchema,
    connected: z.boolean(),
    graceEndsAt: z.number().finite().nonnegative().optional(),
  })
  .strict();

/** Server -> Client `error` message. */
export const WsErrorMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('error'),
    code: WsErrorCodeSchema,
    message: z.string().min(1),
    ref: z.string().min(1).optional(),
  })
  .strict();

/** Server -> Client `pong` heartbeat response message. */
export const PongMessageSchema = z
  .object({
    v: PROTOCOL_V,
    t: z.literal('pong'),
    ts: z.number().finite().nonnegative(),
  })
  .strict();

/** Discriminated union schema for all Server -> Client WebSocket messages (v2). */
export const ServerMessageSchema = z.discriminatedUnion('t', [
  WelcomeMessageSchema,
  RoomMessageSchema,
  GameMessageSchema,
  EventMessageSchema,
  ChatServerMessageSchema,
  PresenceMessageSchema,
  WsErrorMessageSchema,
  PongMessageSchema,
]);

/** Schema for Server -> Client message type names (`t`). */
export const ServerMessageTypeSchema = z.enum([
  'welcome',
  'room',
  'game',
  'event',
  'chat',
  'presence',
  'error',
  'pong',
]);

export type PlayablePiece = z.infer<typeof PlayablePieceSchema>;
export type ScoringMove = z.infer<typeof ScoringMoveSchema>;
export type SuggestedMove = z.infer<typeof SuggestedMoveSchema>;
export type PlayerViewAids = z.infer<typeof PlayerViewAidsSchema>;
export type PlayerView = z.infer<typeof PlayerViewSchema>;
export type GameEvent = z.infer<typeof GameEventSchema>;
export type RoomPlayer = z.infer<typeof RoomPlayerSchema>;
export type SetRoomConfigPayload = z.infer<typeof SetRoomConfigPayloadSchema>;
export type RoomConfigSnapshot = z.infer<typeof RoomConfigSnapshotSchema>;

export type HelloMessage = z.infer<typeof HelloMessageSchema>;
export type SetConfigMessage = z.infer<typeof SetConfigMessageSchema>;
export type SwapSeatsMessage = z.infer<typeof SwapSeatsMessageSchema>;
export type StartMessage = z.infer<typeof StartMessageSchema>;
export type PlayMessage = z.infer<typeof PlayMessageSchema>;
export type DrawMessage = z.infer<typeof DrawMessageSchema>;
export type PassMessage = z.infer<typeof PassMessageSchema>;
export type NextRoundMessage = z.infer<typeof NextRoundMessageSchema>;
export type RematchMessage = z.infer<typeof RematchMessageSchema>;
export type ChatClientMessage = z.infer<typeof ChatClientMessageSchema>;
export type LeaveMessage = z.infer<typeof LeaveMessageSchema>;
export type PingMessage = z.infer<typeof PingMessageSchema>;
export type ClientMessage = z.infer<typeof ClientMessageSchema>;
export type ClientMessageType = z.infer<typeof ClientMessageTypeSchema>;

export type WelcomeMessage = z.infer<typeof WelcomeMessageSchema>;
export type RoomMessage = z.infer<typeof RoomMessageSchema>;
export type GameMessage = z.infer<typeof GameMessageSchema>;
export type EventMessage = z.infer<typeof EventMessageSchema>;
export type ChatServerMessage = z.infer<typeof ChatServerMessageSchema>;
export type PresenceMessage = z.infer<typeof PresenceMessageSchema>;
export type WsErrorMessage = z.infer<typeof WsErrorMessageSchema>;
export type PongMessage = z.infer<typeof PongMessageSchema>;
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
export type ServerMessageType = z.infer<typeof ServerMessageTypeSchema>;

/** Structured parse result returned by `parseClientMessage` and `parseServerMessage`. */
export type ParseResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: {
        code: typeof WS_ERROR_CODES.INVALID_MESSAGE;
        message: string;
      };
    };

function parseWithSchema<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  raw: unknown,
): ParseResult<T> {
  let payload: unknown = raw;

  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw) as unknown;
    } catch {
      return {
        ok: false,
        error: {
          code: WS_ERROR_CODES.INVALID_MESSAGE,
          message: 'Invalid JSON payload',
        },
      };
    }
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const path = firstIssue && firstIssue.path.length > 0 ? `${firstIssue.path.join('.')}: ` : '';
    const detail = firstIssue ? `${path}${firstIssue.message}` : 'Invalid message payload';
    return {
      ok: false,
      error: {
        code: WS_ERROR_CODES.INVALID_MESSAGE,
        message: detail,
      },
    };
  }

  return { ok: true, data: parsed.data };
}

/**
 * Parses and strictly validates an incoming Client -> Server WebSocket payload.
 * Accepts either a raw JSON string or an already-decoded value.
 */
export function parseClientMessage(raw: unknown): ParseResult<ClientMessage> {
  return parseWithSchema(ClientMessageSchema, raw);
}

/**
 * Parses and strictly validates an incoming Server -> Client WebSocket payload.
 * Accepts either a raw JSON string or an already-decoded value.
 */
export function parseServerMessage(raw: unknown): ParseResult<ServerMessage> {
  return parseWithSchema(ServerMessageSchema, raw);
}
