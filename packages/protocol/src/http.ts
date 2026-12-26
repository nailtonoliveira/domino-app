import type { AidsConfig, GameConfig, Seat } from '@domino/rules';
import { z } from 'zod';

/** Allowed alphabet for 6-character room codes (excludes ambiguous 0, O, 1, I). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' as const;

/** Maximum number of players allowed in a room. */
export const MAX_PLAYERS = 4 as const;

const ROOM_CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const DISALLOWED_NICKNAME_CHARS_REGEX = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Schema for room codes: 6 characters from `ROOM_CODE_ALPHABET` (trimmed and uppercased). */
export const RoomCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(ROOM_CODE_REGEX, 'Room code must be 6 valid characters');

/** Schema for route params containing `:code`. */
export const RoomCodeParamsSchema = z
  .object({
    code: RoomCodeSchema,
  })
  .strict();

/** Schema for player nicknames: trimmed 1–20 chars without control or zero-width characters. */
export const NicknameSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .refine(
    (value) => !DISALLOWED_NICKNAME_CHARS_REGEX.test(value),
    'Nickname cannot contain control or zero-width characters',
  );

/** Schema for optional room passwords (1–64 characters). */
export const PasswordSchema = z.string().min(1).max(64);

/** Schema for room lifecycle status. */
export const RoomStatusSchema = z.enum(['lobby', 'playing', 'finished']);

/** Schema for player seat index (0 to 3). */
export const SeatSchema: z.ZodType<Seat> = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);

/** Schema for `AidsConfig` matching `@domino/rules`. */
export const AidsConfigSchema: z.ZodType<AidsConfig> = z
  .object({
    highlightPlayable: z.boolean(),
    turnAlert: z.boolean(),
    showEnds: z.boolean(),
    showBoneyardCount: z.boolean(),
    showHandCounts: z.boolean(),
    scoringHint: z.boolean(),
    remainingCount: z.boolean(),
    suggestBestMove: z.boolean(),
  })
  .strict();

/** Schema for partial `AidsConfig` updates. */
export const PartialAidsConfigSchema = z
  .object({
    highlightPlayable: z.boolean(),
    turnAlert: z.boolean(),
    showEnds: z.boolean(),
    showBoneyardCount: z.boolean(),
    showHandCounts: z.boolean(),
    scoringHint: z.boolean(),
    remainingCount: z.boolean(),
    suggestBestMove: z.boolean(),
  })
  .partial()
  .strict();

/** Schema for full `GameConfig` matching `@domino/rules`. */
export const GameConfigSchema: z.ZodType<GameConfig> = z
  .object({
    schemaVersion: z.literal(1),
    modeId: z.literal('cinco-pontos'),
    teamMode: z.enum(['individual', 'pairs']),
    targetPoints: z.union([z.literal(50), z.literal(100), z.literal(150), z.literal(200)]),
    handSize: z.union([z.literal(5), z.literal(7)]),
    drawEnabled: z.boolean(),
    firstRoundStarter: z.literal('highest-double'),
    nextRoundStarter: z.literal('last-round-winner'),
    turnTimerSeconds: z.null(),
    spinner: z.literal(false),
    aids: AidsConfigSchema,
  })
  .strict();

/** Schema for partial `GameConfig` updates used in room creation and `setConfig`. */
export const PartialGameConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    modeId: z.literal('cinco-pontos'),
    teamMode: z.enum(['individual', 'pairs']),
    targetPoints: z.union([z.literal(50), z.literal(100), z.literal(150), z.literal(200)]),
    handSize: z.union([z.literal(5), z.literal(7)]),
    drawEnabled: z.boolean(),
    firstRoundStarter: z.literal('highest-double'),
    nextRoundStarter: z.literal('last-round-winner'),
    turnTimerSeconds: z.null(),
    spinner: z.literal(false),
    aids: PartialAidsConfigSchema,
  })
  .partial()
  .strict();

/** Schema for `GET /api/health` response. */
export const HealthResponseSchema = z
  .object({
    ok: z.boolean(),
    version: z.string().min(1).optional(),
  })
  .strict();

/** Schema for `GET /api/rooms/:code` (`PublicRoomInfo`). */
export const PublicRoomInfoSchema = z
  .object({
    code: RoomCodeSchema,
    exists: z.boolean(),
    hasPassword: z.boolean(),
    players: z.number().int().min(0).max(MAX_PLAYERS),
    maxPlayers: z.literal(MAX_PLAYERS),
    status: RoomStatusSchema,
  })
  .strict();

/** Schema for `POST /api/rooms` request body. */
export const CreateRoomRequestSchema = z
  .object({
    nickname: NicknameSchema,
    password: PasswordSchema.optional(),
    config: PartialGameConfigSchema.optional(),
  })
  .strict();

/** Schema for `POST /api/rooms` 201 response body. */
export const CreateRoomResponseSchema = z
  .object({
    roomCode: RoomCodeSchema,
    playerToken: z.string().min(1),
    seat: z.literal(0),
    isHost: z.literal(true),
  })
  .strict();

/** Schema for `POST /api/rooms/:code/join` request body. */
export const JoinRoomRequestSchema = z
  .object({
    nickname: NicknameSchema,
    password: PasswordSchema.optional(),
  })
  .strict();

/** Schema for `POST /api/rooms/:code/join` 200 response body. */
export const JoinRoomResponseSchema = z
  .object({
    roomCode: RoomCodeSchema,
    playerToken: z.string().min(1),
    seat: SeatSchema,
    isHost: z.literal(false),
  })
  .strict();

export type RoomCode = z.infer<typeof RoomCodeSchema>;
export type RoomCodeParams = z.infer<typeof RoomCodeParamsSchema>;
export type Nickname = z.infer<typeof NicknameSchema>;
export type Password = z.infer<typeof PasswordSchema>;
export type RoomStatus = z.infer<typeof RoomStatusSchema>;
export type PartialGameConfig = z.infer<typeof PartialGameConfigSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type PublicRoomInfo = z.infer<typeof PublicRoomInfoSchema>;
export type CreateRoomRequest = z.infer<typeof CreateRoomRequestSchema>;
export type CreateRoomResponse = z.infer<typeof CreateRoomResponseSchema>;
export type JoinRoomRequest = z.infer<typeof JoinRoomRequestSchema>;
export type JoinRoomResponse = z.infer<typeof JoinRoomResponseSchema>;
