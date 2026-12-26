import type {
  BoardEnds,
  BoardState,
  GameEvent,
  GamePhase,
  PieceId,
  PlacedPiece,
  PlacementSide,
  PlayablePiece,
  PlayerView,
  PlayerViewAids,
  RoundResult,
  Score,
  ScoringMove,
  Seat,
  Side,
  SuggestedMove,
} from '@domino/rules';
import { z } from 'zod';
import { WS_ERROR_CODES, WsErrorCodeSchema } from './errors.js';
import {
  GameConfigSchema,
  MAX_PLAYERS,
  NicknameSchema,
  PartialGameConfigSchema,
  RoomCodeSchema,
  RoomStatusSchema,
  SeatSchema,
} from './http.js';

/** Maximum character length for live chat messages after trimming. */
export const CHAT_MAX_LENGTH = 280 as const;

/** All 28 canonical domino piece identifiers (`0-0` through `6-6`, `a <= b`). */
export const CANONICAL_PIECE_IDS = [
  '0-0',
  '0-1',
  '0-2',
  '0-3',
  '0-4',
  '0-5',
  '0-6',
  '1-1',
  '1-2',
  '1-3',
  '1-4',
  '1-5',
  '1-6',
  '2-2',
  '2-3',
  '2-4',
  '2-5',
  '2-6',
  '3-3',
  '3-4',
  '3-5',
  '3-6',
  '4-4',
  '4-5',
  '4-6',
  '5-5',
  '5-6',
  '6-6',
] as const satisfies readonly PieceId[];

const SeatKeySchema = z.enum(['0', '1', '2', '3']);
const PipNumberSchema = z.number().int().min(0).max(6);

/** Schema for canonical `PieceId` (`0-0`..`6-6`, `a <= b`). */
export const PieceIdSchema: z.ZodType<PieceId> = z
  .enum(CANONICAL_PIECE_IDS)
  .transform((pieceId): PieceId => pieceId);

/** Schema for board placement side (`'left' | 'right'`). */
export const SideSchema: z.ZodType<Side> = z.enum(['left', 'right']);

/** Schema for chain placement side (`'start' | 'left' | 'right'`). */
export const PlacementSideSchema: z.ZodType<PlacementSide> = z.enum(['start', 'left', 'right']);

/** Schema for match lifecycle phase. */
export const GamePhaseSchema: z.ZodType<GamePhase> = z.enum([
  'playing',
  'round-over',
  'game-over',
]);

/** Schema for open board ends `[left, right]`. */
export const BoardEndsSchema: z.ZodType<BoardEnds> = z.tuple([PipNumberSchema, PipNumberSchema]);

/** Schema for a piece placed on the board chain. */
export const PlacedPieceSchema: z.ZodType<PlacedPiece> = z
  .object({
    pieceId: PieceIdSchema,
    flipped: z.boolean(),
    side: PlacementSideSchema,
  })
  .strict();

/** Schema for straight-line board state. */
export const BoardStateSchema: z.ZodType<BoardState> = z
  .object({
    chain: z.array(PlacedPieceSchema),
    ends: BoardEndsSchema.nullable(),
  })
  .strict();

const SeatCountsSchema = z
  .record(SeatKeySchema, z.number().int().min(0))
  .transform((counts) => counts as Record<Seat, number>);

const SeatHandsSchema = z
  .record(SeatKeySchema, z.array(PieceIdSchema))
  .transform((hands) => hands as Record<Seat, PieceId[]>);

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
  })
  .strict();

/** Schema for a playable piece summary in `PlayerView.aids`. */
export const PlayablePieceSchema: z.ZodType<PlayablePiece> = z
  .object({
    pieceId: PieceIdSchema,
    sides: z.array(SideSchema),
  })
  .strict();

/** Schema for a scoring move hint in `PlayerView.aids`. */
export const ScoringMoveSchema: z.ZodType<ScoringMove> = z
  .object({
    pieceId: PieceIdSchema,
    side: SideSchema,
    points: z.number().int().positive(),
  })
  .strict();

/** Schema for a suggested move in `PlayerView.aids`. */
export const SuggestedMoveSchema: z.ZodType<SuggestedMove> = z
  .object({
    pieceId: PieceIdSchema,
    side: SideSchema,
  })
  .strict();

/** Schema for optional aids included in `PlayerView`. */
export const PlayerViewAidsSchema: z.ZodType<PlayerViewAids, z.ZodTypeDef, unknown> = z
  .object({
    playable: z.array(PlayablePieceSchema).optional(),
    ends: BoardEndsSchema.nullable().optional(),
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
  board: BoardStateSchema,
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

/** Schema for filtered per-player game view (`PlayerView`). */
export const PlayerViewSchema: z.ZodType<PlayerView, z.ZodTypeDef, unknown> = z.object(PlayerViewShape).strict();

/** Schema for domain events emitted in `event` WS messages. */
export const GameEventSchema: z.ZodType<GameEvent, z.ZodTypeDef, unknown> = z.discriminatedUnion('type', [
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
      side: SideSchema,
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
      ends: BoardEndsSchema,
    })
    .strict(),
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

// ---------------------------------------------------------------------------
// Client -> Server messages (§3.1)
// ---------------------------------------------------------------------------

/** Client -> Server `hello` message (must be the first message after WS connect). */
export const HelloMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('hello'),
    token: z.string().min(1),
  })
  .strict();

/** Client -> Server `setConfig` message (host only, lobby only). */
export const SetConfigMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('setConfig'),
    config: PartialGameConfigSchema,
  })
  .strict();

/** Client -> Server `swapSeats` message (host only, lobby only). */
export const SwapSeatsMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('swapSeats'),
    seatA: SeatSchema,
    seatB: SeatSchema,
  })
  .strict();

/** Client -> Server `start` message (host only, lobby only). */
export const StartMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('start'),
  })
  .strict();

/** Client -> Server `play` message. */
export const PlayMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('play'),
    pieceId: PieceIdSchema,
    side: SideSchema,
  })
  .strict();

/** Client -> Server `draw` message. */
export const DrawMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('draw'),
  })
  .strict();

/** Client -> Server `pass` message. */
export const PassMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('pass'),
  })
  .strict();

/** Client -> Server `nextRound` message. */
export const NextRoundMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('nextRound'),
  })
  .strict();

/** Client -> Server `rematch` message (host only, after `game-ended`). */
export const RematchMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('rematch'),
  })
  .strict();

/** Client -> Server `chat` message. */
export const ChatClientMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('chat'),
    text: ChatTextSchema,
  })
  .strict();

/** Client -> Server `leave` message (intentional exit). */
export const LeaveMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('leave'),
  })
  .strict();

/** Client -> Server `ping` heartbeat message. */
export const PingMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('ping'),
    ts: z.number().finite().nonnegative(),
  })
  .strict();

/** Discriminated union schema for all Client -> Server WebSocket messages. */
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
// Server -> Client messages (§3.2)
// ---------------------------------------------------------------------------

/** Server -> Client `welcome` message sent after valid `hello`. */
export const WelcomeMessageSchema = z
  .object({
    v: z.literal(1),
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

/** Server -> Client `room` snapshot message. */
export const RoomMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('room'),
    code: RoomCodeSchema,
    status: RoomStatusSchema,
    hostSeat: SeatSchema,
    config: GameConfigSchema,
    players: z.array(RoomPlayerSchema),
    maxPlayers: z.literal(MAX_PLAYERS),
  })
  .strict();

/** Server -> Client `game` message carrying the recipient's `PlayerView`. */
export const GameMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('game'),
    ...PlayerViewShape,
  })
  .strict();

/** Server -> Client `event` message carrying domain events for animations. */
export const EventMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('event'),
    seq: z.number().int().min(0),
    events: z.array(GameEventSchema),
  })
  .strict();

/** Server -> Client `chat` live broadcast message. */
export const ChatServerMessageSchema = z
  .object({
    v: z.literal(1),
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
    v: z.literal(1),
    t: z.literal('presence'),
    seat: SeatSchema,
    connected: z.boolean(),
    graceEndsAt: z.number().finite().nonnegative().optional(),
  })
  .strict();

/** Server -> Client `error` message. */
export const WsErrorMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('error'),
    code: WsErrorCodeSchema,
    message: z.string().min(1),
    ref: z.string().min(1).optional(),
  })
  .strict();

/** Server -> Client `pong` heartbeat response message. */
export const PongMessageSchema = z
  .object({
    v: z.literal(1),
    t: z.literal('pong'),
    ts: z.number().finite().nonnegative(),
  })
  .strict();

/** Discriminated union schema for all Server -> Client WebSocket messages. */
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

export type RoomPlayer = z.infer<typeof RoomPlayerSchema>;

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
