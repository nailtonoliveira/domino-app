import type { RuleErrorCode } from '@domino/rules';
import { z } from 'zod';

/** Error codes returned by HTTP room and health endpoints. */
export const HTTP_ERROR_CODES = {
  INVALID_INPUT: 'INVALID_INPUT',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  BAD_PASSWORD: 'BAD_PASSWORD',
  GAME_ALREADY_STARTED: 'GAME_ALREADY_STARTED',
  NICKNAME_TAKEN: 'NICKNAME_TAKEN',
  RATE_LIMITED: 'RATE_LIMITED',
} as const;

/** Protocol-level error codes returned over WebSocket. */
export const WS_ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  NOT_HOST: 'NOT_HOST',
  WRONG_PHASE: 'WRONG_PHASE',
  RATE_LIMITED: 'RATE_LIMITED',
} as const;

/** Domain error codes forwarded from `@domino/rules`. */
export const RULE_ERROR_CODES = {
  PAIRS_REQUIRES_4_PLAYERS: 'PAIRS_REQUIRES_4_PLAYERS',
  PLAYERS_OUT_OF_RANGE: 'PLAYERS_OUT_OF_RANGE',
  HAND_TOO_BIG: 'HAND_TOO_BIG',
  BONEYARD_TOO_SMALL: 'BONEYARD_TOO_SMALL',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  PIECE_NOT_IN_HAND: 'PIECE_NOT_IN_HAND',
  ILLEGAL_MOVE: 'ILLEGAL_MOVE',
  ILLEGAL_SIDE: 'ILLEGAL_SIDE',
  MUST_PLAY: 'MUST_PLAY',
  MUST_DRAW: 'MUST_DRAW',
  CANNOT_DRAW: 'CANNOT_DRAW',
  ROUND_OVER: 'ROUND_OVER',
  GAME_OVER: 'GAME_OVER',
} as const satisfies Record<RuleErrorCode, RuleErrorCode>;

/** Complete catalog of protocol, HTTP, WebSocket, and rule engine error codes. */
export const ERROR_CODES = {
  ...HTTP_ERROR_CODES,
  ...WS_ERROR_CODES,
  ...RULE_ERROR_CODES,
} as const;

/** Schema for HTTP error codes. */
export const HttpErrorCodeSchema = z.enum([
  HTTP_ERROR_CODES.INVALID_INPUT,
  HTTP_ERROR_CODES.ROOM_NOT_FOUND,
  HTTP_ERROR_CODES.ROOM_FULL,
  HTTP_ERROR_CODES.BAD_PASSWORD,
  HTTP_ERROR_CODES.GAME_ALREADY_STARTED,
  HTTP_ERROR_CODES.NICKNAME_TAKEN,
  HTTP_ERROR_CODES.RATE_LIMITED,
]);

/** Schema for WebSocket protocol-level error codes. */
export const WsProtocolErrorCodeSchema = z.enum([
  WS_ERROR_CODES.UNAUTHORIZED,
  WS_ERROR_CODES.INVALID_MESSAGE,
  WS_ERROR_CODES.NOT_HOST,
  WS_ERROR_CODES.WRONG_PHASE,
  WS_ERROR_CODES.RATE_LIMITED,
]);

/** Schema for rule engine error codes. */
export const RuleErrorCodeSchema = z.enum([
  RULE_ERROR_CODES.PAIRS_REQUIRES_4_PLAYERS,
  RULE_ERROR_CODES.PLAYERS_OUT_OF_RANGE,
  RULE_ERROR_CODES.HAND_TOO_BIG,
  RULE_ERROR_CODES.BONEYARD_TOO_SMALL,
  RULE_ERROR_CODES.NOT_YOUR_TURN,
  RULE_ERROR_CODES.PIECE_NOT_IN_HAND,
  RULE_ERROR_CODES.ILLEGAL_MOVE,
  RULE_ERROR_CODES.ILLEGAL_SIDE,
  RULE_ERROR_CODES.MUST_PLAY,
  RULE_ERROR_CODES.MUST_DRAW,
  RULE_ERROR_CODES.CANNOT_DRAW,
  RULE_ERROR_CODES.ROUND_OVER,
  RULE_ERROR_CODES.GAME_OVER,
]);

/** Schema for all valid WebSocket error codes (protocol + rule engine). */
export const WsErrorCodeSchema = z.union([WsProtocolErrorCodeSchema, RuleErrorCodeSchema]);

/** Schema for any protocol error code. */
export const ErrorCodeSchema = z.union([HttpErrorCodeSchema, WsErrorCodeSchema]);

/** Schema for the inner error payload `{ code, message }`. */
export const ErrorPayloadSchema = z
  .object({
    code: ErrorCodeSchema,
    message: z.string().min(1),
  })
  .strict();

/** Schema for HTTP error responses `{ error: { code, message } }`. */
export const HttpErrorResponseSchema = z
  .object({
    error: ErrorPayloadSchema,
  })
  .strict();

export type HttpErrorCode = z.infer<typeof HttpErrorCodeSchema>;
export type WsProtocolErrorCode = z.infer<typeof WsProtocolErrorCodeSchema>;
export type WsErrorCode = z.infer<typeof WsErrorCodeSchema>;
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export type ErrorPayload = z.infer<typeof ErrorPayloadSchema>;
export type HttpErrorResponse = z.infer<typeof HttpErrorResponseSchema>;
