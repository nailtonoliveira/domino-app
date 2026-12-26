import { z } from 'zod';
import { ALL_PIECES } from '../pieces.js';
import type {
  Arm,
  Bind,
  PieceId,
  RoomOptionDef,
  RoundingMode,
  RuleSet,
  RuleValidationError,
  ValidationResult,
} from '../types.js';
import {
  BLOCKED_MIN_POINTS_MAX,
  BLOCKED_MIN_POINTS_MIN,
  BONUS_POINTS_MAX,
  BONUS_POINTS_MIN,
  DISPLAY_MAX_CHARS,
  HAND_SIZE_MAX,
  HAND_SIZE_MIN,
  MAX_ROOM_OPTIONS,
  MAX_RULESET_BYTES,
  PLAYERS_MAX,
  PLAYERS_MIN,
  ROOM_OPTION_KEY_REGEX,
  ROUNDING_MULTIPLES,
  SUM_MULTIPLES,
  TARGET_POINTS_MAX,
  TARGET_POINTS_MIN,
} from './limits.js';

const ALL_PIECE_SET = new Set<string>(ALL_PIECES);

/** Strict schema for a board arm direction (`left | right | up | down`). */
export const ArmSchema: z.ZodType<Arm> = z.enum(['left', 'right', 'up', 'down']);

/** Strict schema for a round-end rounding mode. */
export const RoundingModeSchema: z.ZodType<RoundingMode> = z.enum([
  'none',
  'down',
  'nearest',
  'up',
]);

/** Strict schema for a canonical domino piece identifier (`0-0`..`6-6`). */
export const PieceIdSchema: z.ZodType<PieceId, z.ZodTypeDef, unknown> = z
  .string()
  .refine((val): val is PieceId => ALL_PIECE_SET.has(val), {
    message: 'Invalid PieceId (expected canonical "a-b" with 0 <= a <= b <= 6).',
  });

/** Strict schema for a RuleSet JSON Pointer binding. */
export const BindSchema: z.ZodType<Bind, z.ZodTypeDef, unknown> = z
  .object({
    path: z.string().min(1),
    value: z.unknown(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!Object.prototype.hasOwnProperty.call(val, 'value') || val.value === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'Bind value is required.',
      });
    }
  })
  .transform((val): Bind => ({ path: val.path, value: val.value }));

const RoomOptionChoiceSchema = z
  .object({
    value: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

const RoomOptionKeySchema = z.string().regex(ROOM_OPTION_KEY_REGEX, {
  message: 'Room option key must match /^[a-z][a-zA-Z0-9]{1,23}$/.',
});

const BooleanRoomOptionSchema = z
  .object({
    key: RoomOptionKeySchema,
    label: z.string().min(1),
    help: z.string().optional(),
    type: z.literal('boolean'),
    default: z.boolean(),
    binds: z
      .object({
        type: z.literal('boolean'),
        true: z.array(BindSchema),
        false: z.array(BindSchema),
      })
      .strict(),
  })
  .strict();

const EnumRoomOptionSchema = z
  .object({
    key: RoomOptionKeySchema,
    label: z.string().min(1),
    help: z.string().optional(),
    type: z.literal('enum'),
    default: z.string().min(1),
    choices: z.array(RoomOptionChoiceSchema).min(1),
    binds: z
      .object({
        type: z.literal('enum'),
        byValue: z.record(z.string().min(1), z.array(BindSchema)),
      })
      .strict(),
  })
  .strict();

const NumberRoomOptionSchema = z
  .object({
    key: RoomOptionKeySchema,
    label: z.string().min(1),
    help: z.string().optional(),
    type: z.literal('number'),
    default: z.number().finite(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().finite().positive().optional(),
    binds: z
      .object({
        type: z.literal('number'),
        paths: z.array(z.string().min(1)).min(1),
      })
      .strict(),
  })
  .strict();

/** Strict schema for a room option definition. */
export const RoomOptionDefSchema: z.ZodType<RoomOptionDef, z.ZodTypeDef, unknown> = z
  .discriminatedUnion('type', [
    BooleanRoomOptionSchema,
    EnumRoomOptionSchema,
    NumberRoomOptionSchema,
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

      for (const key of Object.keys(opt.binds.byValue)) {
        if (!seenValues.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['binds', 'byValue', key],
            message: `Bind key "${key}" does not match any declared choice.`,
          });
        }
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

const FirstRoundOpeningSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('forced-piece'),
      piece: PieceIdSchema,
      ifNoHolder: z.enum(['redeal', 'highest-double-then-highest-piece']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('highest-double-then-highest-piece'),
      mustPlayOpeningPiece: z.boolean(),
    })
    .strict(),
]);

const HandSizeIntSchema = z.number().int().min(HAND_SIZE_MIN).max(HAND_SIZE_MAX);
const BonusPointsSchema = z.number().int().min(BONUS_POINTS_MIN).max(BONUS_POINTS_MAX);

const SumMultipleSchema = z
  .number()
  .int()
  .refine((v) => (SUM_MULTIPLES as readonly number[]).includes(v), {
    message: `sumMultipleOf must be one of ${SUM_MULTIPLES.join(', ')}.`,
  });

const RoundingMultipleSchema = z
  .number()
  .int()
  .refine((v) => (ROUNDING_MULTIPLES as readonly number[]).includes(v), {
    message: `rounding.multiple must be one of ${ROUNDING_MULTIPLES.join(', ')}.`,
  });

/** Strict Zod schema for a RuleSet v2 definition. */
export const RuleSetSchema: z.ZodType<RuleSet, z.ZodTypeDef, unknown> = z
  .object({
    schemaVersion: z.literal(2),
    players: z
      .object({
        min: z.literal(PLAYERS_MIN),
        max: z.literal(PLAYERS_MAX),
        teamModes: z
          .array(z.enum(['individual', 'pairs']))
          .min(1)
          .max(2)
          .refine((modes) => new Set(modes).size === modes.length, {
            message: 'teamModes must not contain duplicates.',
          }),
      })
      .strict(),
    deal: z
      .object({
        drawEnabled: z.boolean(),
        handSize: z
          .object({
            drawOff: HandSizeIntSchema,
            drawOn: HandSizeIntSchema,
          })
          .strict(),
      })
      .strict(),
    opening: z
      .object({
        firstRound: FirstRoundOpeningSchema,
        nextRoundsAfterDomino: z.enum([
          'round-winner-any-double',
          'winner-lowest-hand',
          'last-winner',
          'next-after-previous-opener',
        ]),
        nextRoundsAfterBlocked: z.enum([
          'reset-to-first-round',
          'winner-lowest-hand',
          'next-after-previous-opener',
          'same-opener',
        ]),
      })
      .strict(),
    spinner: z
      .object({
        enabled: z.boolean(),
        trigger: z.enum(['first-round-opening', 'any-opening-double', 'first-double-played']),
        arms: z.union([z.literal(2), z.literal(4)]),
        sideArmsUnlock: z.enum(['immediately', 'after-both-main-arms-played']),
        emptySideArmsCount: z.literal(false),
      })
      .strict(),
    playScoring: z
      .object({
        enabled: z.boolean(),
        sumMultipleOf: SumMultipleSchema,
        pointsMode: z.enum(['sum', 'sum-divided']),
        doubleTipCountsBoth: z.literal(true),
      })
      .strict(),
    roundEnd: z
      .object({
        rounding: z
          .object({
            mode: RoundingModeSchema,
            multiple: RoundingMultipleSchema,
          })
          .strict(),
        domino: z
          .object({
            gets: z.literal('opponents-hands'),
          })
          .strict(),
        blocked: z
          .object({
            detection: z.enum(['no-player-can-play', 'first-stuck-player']),
            winner: z.enum(['lowest-hand-total', 'none']),
            formula: z.enum(['others-total', 'others-minus-own']),
            tieNobodyScores: z.literal(true),
            minPoints: z.number().int().min(BLOCKED_MIN_POINTS_MIN).max(BLOCKED_MIN_POINTS_MAX),
          })
          .strict(),
      })
      .strict(),
    bonuses: z
      .object({
        winWithDouble: z
          .object({
            enabled: z.boolean(),
            points: BonusPointsSchema,
          })
          .strict(),
        passChain: z
          .object({
            enabled: z.boolean(),
            points: BonusPointsSchema,
            cancelOnBlock: z.boolean(),
          })
          .strict(),
        allOthersPass: z
          .object({
            enabled: z.boolean(),
            points: BonusPointsSchema,
            stacking: z.enum(['replace-pass-bonus', 'add']),
            cancelOnBlock: z.boolean(),
          })
          .strict(),
      })
      .strict(),
    match: z
      .object({
        targetPoints: z.number().int().min(TARGET_POINTS_MIN).max(TARGET_POINTS_MAX),
        endsAtOnce: z.boolean(),
      })
      .strict(),
    roomOptions: z
      .array(RoomOptionDefSchema)
      .max(MAX_ROOM_OPTIONS)
      .superRefine((options, ctx) => {
        const seenKeys = new Set<string>();
        for (let i = 0; i < options.length; i++) {
          const opt = options[i]!;
          if (seenKeys.has(opt.key)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [i, 'key'],
              message: `Duplicate room option key "${opt.key}".`,
            });
          }
          seenKeys.add(opt.key);
        }
      }),
    display: z
      .object({
        name: z.string().min(1).max(DISPLAY_MAX_CHARS),
        description: z.string().max(DISPLAY_MAX_CHARS),
      })
      .strict(),
  })
  .strict();

function formatIssuePath(path: readonly (string | number)[]): string {
  return path.map(String).join('.');
}

function mapZodIssues(issues: readonly z.ZodIssue[]): RuleValidationError[] {
  return issues.map((issue) => ({
    path: formatIssuePath(issue.path),
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * Validates an untrusted RuleSet v2 payload against size limits and strict Zod schemas.
 * Rejects circular/unserializable inputs, payloads > 16 KB, unknown keys, and out-of-range values.
 */
export function validateRuleSet(raw: unknown): ValidationResult {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return {
      ok: false,
      errors: [
        {
          path: '',
          code: 'UNSERIALIZABLE',
          message: 'RuleSet must be JSON-serializable.',
        },
      ],
    };
  }

  if (serialized === undefined) {
    return {
      ok: false,
      errors: [
        {
          path: '',
          code: 'INVALID_TYPE',
          message: 'RuleSet must be a JSON object.',
        },
      ],
    };
  }

  const byteLength = new TextEncoder().encode(serialized).byteLength;
  if (byteLength > MAX_RULESET_BYTES) {
    return {
      ok: false,
      errors: [
        {
          path: '',
          code: 'RULESET_TOO_LARGE',
          message: `Serialized RuleSet (${byteLength} bytes) exceeds maximum of ${MAX_RULESET_BYTES} bytes.`,
        },
      ],
    };
  }

  const parsed = RuleSetSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: mapZodIssues(parsed.error.issues),
    };
  }

  return { ok: true, ruleSet: parsed.data };
}
