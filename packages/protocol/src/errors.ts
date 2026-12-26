import type { RuleErrorCodeV2 } from '@domino/rules';
import { z } from 'zod';

/** Error codes returned by public HTTP endpoints. */
export const HTTP_ERROR_CODES = {
  INVALID_INPUT: 'INVALID_INPUT',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  BAD_PASSWORD: 'BAD_PASSWORD',
  GAME_ALREADY_STARTED: 'GAME_ALREADY_STARTED',
  NICKNAME_TAKEN: 'NICKNAME_TAKEN',
  RATE_LIMITED: 'RATE_LIMITED',
  MODE_NOT_FOUND: 'MODE_NOT_FOUND',
  INVALID_OPTIONS: 'INVALID_OPTIONS',
  LEGACY_GAME_UNSUPPORTED: 'LEGACY_GAME_UNSUPPORTED',
} as const;

/** Protocol-level error codes returned over WebSocket. */
export const WS_ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  NOT_HOST: 'NOT_HOST',
  WRONG_PHASE: 'WRONG_PHASE',
  RATE_LIMITED: 'RATE_LIMITED',
  UNSUPPORTED_VERSION: 'UNSUPPORTED_VERSION',
  MODE_NOT_FOUND: 'MODE_NOT_FOUND',
  INVALID_OPTIONS: 'INVALID_OPTIONS',
  LEGACY_GAME_UNSUPPORTED: 'LEGACY_GAME_UNSUPPORTED',
} as const;

/** Error codes returned by `/api/admin/*` endpoints. */
export const ADMIN_ERROR_CODES = {
  ADMIN_DISABLED: 'ADMIN_DISABLED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  CSRF_INVALID: 'CSRF_INVALID',
  RATE_LIMITED: 'RATE_LIMITED',
  SIMULATION_REQUIRED: 'SIMULATION_REQUIRED',
  SIMULATION_FAILED: 'SIMULATION_FAILED',
  BUSY: 'BUSY',
  IMMUTABLE_VERSION: 'IMMUTABLE_VERSION',
  MODE_NOT_FOUND: 'MODE_NOT_FOUND',
  INVALID_OPTIONS: 'INVALID_OPTIONS',
  INVALID_INPUT: 'INVALID_INPUT',
} as const;

/** Domain error codes forwarded from `@domino/rules` (v2). */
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
  ARM_LOCKED: 'ARM_LOCKED',
  ILLEGAL_ARM: 'ILLEGAL_ARM',
  INVALID_OPTIONS: 'INVALID_OPTIONS',
  MODE_NOT_FOUND: 'MODE_NOT_FOUND',
  LEGACY_GAME_UNSUPPORTED: 'LEGACY_GAME_UNSUPPORTED',
} as const satisfies Record<RuleErrorCodeV2, RuleErrorCodeV2>;

/** Complete catalog of protocol, HTTP, WebSocket, Admin, and rule engine error codes. */
export const ERROR_CODES = {
  ...HTTP_ERROR_CODES,
  ...WS_ERROR_CODES,
  ...ADMIN_ERROR_CODES,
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
  HTTP_ERROR_CODES.MODE_NOT_FOUND,
  HTTP_ERROR_CODES.INVALID_OPTIONS,
  HTTP_ERROR_CODES.LEGACY_GAME_UNSUPPORTED,
]);

/** Schema for WebSocket protocol-level error codes. */
export const WsProtocolErrorCodeSchema = z.enum([
  WS_ERROR_CODES.UNAUTHORIZED,
  WS_ERROR_CODES.INVALID_MESSAGE,
  WS_ERROR_CODES.NOT_HOST,
  WS_ERROR_CODES.WRONG_PHASE,
  WS_ERROR_CODES.RATE_LIMITED,
  WS_ERROR_CODES.UNSUPPORTED_VERSION,
  WS_ERROR_CODES.MODE_NOT_FOUND,
  WS_ERROR_CODES.INVALID_OPTIONS,
  WS_ERROR_CODES.LEGACY_GAME_UNSUPPORTED,
]);

/** Schema for Admin API error codes. */
export const AdminErrorCodeSchema = z.enum([
  ADMIN_ERROR_CODES.ADMIN_DISABLED,
  ADMIN_ERROR_CODES.UNAUTHORIZED,
  ADMIN_ERROR_CODES.CSRF_INVALID,
  ADMIN_ERROR_CODES.RATE_LIMITED,
  ADMIN_ERROR_CODES.SIMULATION_REQUIRED,
  ADMIN_ERROR_CODES.SIMULATION_FAILED,
  ADMIN_ERROR_CODES.BUSY,
  ADMIN_ERROR_CODES.IMMUTABLE_VERSION,
  ADMIN_ERROR_CODES.MODE_NOT_FOUND,
  ADMIN_ERROR_CODES.INVALID_OPTIONS,
  ADMIN_ERROR_CODES.INVALID_INPUT,
]);

/** Schema for v2 rule engine error codes. */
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
  RULE_ERROR_CODES.ARM_LOCKED,
  RULE_ERROR_CODES.ILLEGAL_ARM,
  RULE_ERROR_CODES.INVALID_OPTIONS,
  RULE_ERROR_CODES.MODE_NOT_FOUND,
  RULE_ERROR_CODES.LEGACY_GAME_UNSUPPORTED,
]);

/** Schema for all valid WebSocket error codes (protocol + rule engine). */
export const WsErrorCodeSchema = z.union([WsProtocolErrorCodeSchema, RuleErrorCodeSchema]);

/** Schema for any protocol error code. */
export const ErrorCodeSchema = z.union([
  HttpErrorCodeSchema,
  WsErrorCodeSchema,
  AdminErrorCodeSchema,
]);

/** Field-level detail returned by HTTP 422 `INVALID_OPTIONS`. */
export const ErrorDetailSchema = z
  .object({
    key: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict();

/** Schema for the inner error payload `{ code, message, details? }`. */
export const ErrorPayloadSchema = z
  .object({
    code: ErrorCodeSchema,
    message: z.string().min(1),
    details: z.array(ErrorDetailSchema).optional(),
  })
  .strict();

/** Schema for HTTP error responses `{ error: { code, message, details? } }`. */
export const HttpErrorResponseSchema = z
  .object({
    error: ErrorPayloadSchema,
  })
  .strict();

export type HttpErrorCode = z.infer<typeof HttpErrorCodeSchema>;
export type WsProtocolErrorCode = z.infer<typeof WsProtocolErrorCodeSchema>;
export type AdminErrorCode = z.infer<typeof AdminErrorCodeSchema>;
export type WsErrorCode = z.infer<typeof WsErrorCodeSchema>;
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;
export type ErrorPayload = z.infer<typeof ErrorPayloadSchema>;
export type HttpErrorResponse = z.infer<typeof HttpErrorResponseSchema>;
