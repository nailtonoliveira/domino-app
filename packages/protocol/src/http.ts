import type { AidsConfig, Seat, TeamMode } from '@domino/rules';
import { z } from 'zod';

/** Allowed alphabet for 6-character room codes (excludes ambiguous 0, O, 1, I). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' as const;

/** Maximum number of players allowed in a room. */
export const MAX_PLAYERS = 4 as const;

const ROOM_CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const MODE_ID_REGEX = /^[a-z0-9-]{3,40}$/;
const ROOM_OPTION_KEY_REGEX = /^[a-z][a-zA-Z0-9]{1,23}$/;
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

/** Schema for game mode slug IDs (`[a-z0-9-]{3,40}`). */
export const ModeIdSchema = z
  .string()
  .regex(MODE_ID_REGEX, 'Mode ID must be 3-40 lowercase alphanumeric or hyphen characters');

/** Schema for route params containing `:id` (mode slug). */
export const ModeIdParamsSchema = z
  .object({
    id: ModeIdSchema,
  })
  .strict();

/** Schema for room option keys (`^[a-z][a-zA-Z0-9]{1,23}$`). */
export const RoomOptionKeySchema = z
  .string()
  .regex(ROOM_OPTION_KEY_REGEX, 'Room option key must match /^[a-z][a-zA-Z0-9]{1,23}$/');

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

/** Schema for game team format (`'individual' | 'pairs'`). */
export const TeamModeSchema: z.ZodType<TeamMode> = z.enum(['individual', 'pairs']);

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

/** Schema for an enum choice on a public room option. */
export const RoomOptionChoiceSchema = z
  .object({
    value: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

/** Schema for room option values map sent by clients (`{ [key]: value }`). */
export const RoomOptionValuesSchema = z.record(z.string().min(1), z.unknown());

const BooleanRoomOptionPublicSchema = z
  .object({
    key: RoomOptionKeySchema,
    label: z.string().min(1),
    help: z.string().optional(),
    type: z.literal('boolean'),
    default: z.boolean(),
  })
  .strict();

const EnumRoomOptionPublicSchema = z
  .object({
    key: RoomOptionKeySchema,
    label: z.string().min(1),
    help: z.string().optional(),
    type: z.literal('enum'),
    default: z.string().min(1),
    choices: z.array(RoomOptionChoiceSchema).min(1),
  })
  .strict();

const NumberRoomOptionPublicSchema = z
  .object({
    key: RoomOptionKeySchema,
    label: z.string().min(1),
    help: z.string().optional(),
    type: z.literal('number'),
    default: z.number().finite(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().finite().positive().optional(),
  })
  .strict();

/**
 * Strict schema for public room options (`RoomOptionDef` without `binds`).
 * Rejects any payload containing `binds` or unknown keys.
 */
export const RoomOptionPublicSchema = z
  .discriminatedUnion('type', [
    BooleanRoomOptionPublicSchema,
    EnumRoomOptionPublicSchema,
    NumberRoomOptionPublicSchema,
  ])
  .superRefine((opt, ctx) => {
    if (opt.type === 'enum') {
      const seenValues = new Set<string>();
      for (let i = 0; i < opt.choices.length; i++) {
        const choice = opt.choices[i]!;
        if (seenValues.has(choice.value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['choices', i, 'value'],
            message: `Duplicate choice value "${choice.value}".`,
          });
        }
        seenValues.add(choice.value);
      }
      if (!seenValues.has(opt.default)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['default'],
          message: `Default "${opt.default}" must match one of the enum choices.`,
        });
      }
      return;
    }

    if (opt.type === 'number') {
      if (opt.min !== undefined && opt.max !== undefined && opt.min > opt.max) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['min'],
          message: `Minimum (${opt.min}) cannot exceed maximum (${opt.max}).`,
        });
      }
      if (opt.min !== undefined && opt.default < opt.min) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['default'],
          message: `Default (${opt.default}) must be >= min (${opt.min}).`,
        });
      }
      if (opt.max !== undefined && opt.default > opt.max) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['default'],
          message: `Default (${opt.default}) must be <= max (${opt.max}).`,
        });
      }
    }
  });

const ModeCardShape = {
  id: ModeIdSchema,
  name: z.string().min(1),
  description: z.string(),
  version: z.number().int().min(1),
  players: z
    .object({
      min: z.number().int().min(2).max(MAX_PLAYERS),
      max: z.number().int().min(2).max(MAX_PLAYERS),
      teamModes: z
        .array(TeamModeSchema)
        .min(1)
        .max(2)
        .refine((modes) => new Set(modes).size === modes.length, {
          message: 'teamModes must not contain duplicates.',
        }),
    })
    .strict()
    .refine((p) => p.min <= p.max, {
      message: 'players.min cannot exceed players.max.',
    }),
  highlights: z.array(z.string().min(1)).max(4),
  options: z.array(RoomOptionPublicSchema),
};

/** Schema for a public game mode card (`GET /api/modes`). */
export const ModeCardSchema = z.object(ModeCardShape).strict();

/** Schema for a public game mode detail (`GET /api/modes/:id`). */
export const ModeDetailSchema = z
  .object({
    ...ModeCardShape,
    rulesSummary: z.array(z.string()),
  })
  .strict();

/** Schema for `GET /api/modes` response. */
export const ListModesResponseSchema = z
  .object({
    modes: z.array(ModeCardSchema),
  })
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
    modeName: z.string().min(1),
  })
  .strict();

/** Schema for `POST /api/rooms` request body (`modeId` required). */
export const CreateRoomRequestSchema = z
  .object({
    nickname: NicknameSchema,
    password: PasswordSchema.optional(),
    modeId: ModeIdSchema,
    options: RoomOptionValuesSchema.optional(),
    teamMode: TeamModeSchema.optional(),
    aids: PartialAidsConfigSchema.optional(),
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
export type ModeId = z.infer<typeof ModeIdSchema>;
export type ModeIdParams = z.infer<typeof ModeIdParamsSchema>;
export type RoomOptionKey = z.infer<typeof RoomOptionKeySchema>;
export type Nickname = z.infer<typeof NicknameSchema>;
export type Password = z.infer<typeof PasswordSchema>;
export type RoomStatus = z.infer<typeof RoomStatusSchema>;
export type RoomOptionChoice = z.infer<typeof RoomOptionChoiceSchema>;
export type RoomOptionValues = z.infer<typeof RoomOptionValuesSchema>;
export type RoomOptionPublic = z.infer<typeof RoomOptionPublicSchema>;
export type ModeCard = z.infer<typeof ModeCardSchema>;
export type ModeDetail = z.infer<typeof ModeDetailSchema>;
export type ListModesResponse = z.infer<typeof ListModesResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type PublicRoomInfo = z.infer<typeof PublicRoomInfoSchema>;
export type CreateRoomRequest = z.infer<typeof CreateRoomRequestSchema>;
export type CreateRoomResponse = z.infer<typeof CreateRoomResponseSchema>;
export type JoinRoomRequest = z.infer<typeof JoinRoomRequestSchema>;
export type JoinRoomResponse = z.infer<typeof JoinRoomResponseSchema>;
