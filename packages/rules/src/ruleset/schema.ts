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
import { isAllowedOptionPath } from './paths.js';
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

const STEP_ALIGNMENT_EPSILON = 1e-9;

/** Checks whether `value` aligns with `step` starting from `base`. */
export function isStepAligned(value: number, base: number, step: number): boolean {
  const ratio = (value - base) / step;
  return Math.abs(ratio - Math.round(ratio)) < STEP_ALIGNMENT_EPSILON;
}

function validateBindPaths(
  binds: readonly Bind[],
  basePath: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  for (let i = 0; i < binds.length; i++) {
    const bind = binds[i]!;
    if (!isAllowedOptionPath(bind.path)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...basePath, i, 'path'],
        params: { errorCode: 'DISALLOWED_OPTION_PATH' },
        message: `Option bind path "${bind.path}" is not in the allowlist.`,
      });
    }
  }
}

/** Strict schema for a room option definition. */
export const RoomOptionDefSchema: z.ZodType<RoomOptionDef, z.ZodTypeDef, unknown> = z
  .discriminatedUnion('type', [
    BooleanRoomOptionSchema,
    EnumRoomOptionSchema,
    NumberRoomOptionSchema,
  ])
  .superRefine((opt, ctx) => {
    if (opt.type === 'boolean') {
      validateBindPaths(opt.binds.true, ['binds', 'true'], ctx);
      validateBindPaths(opt.binds.false, ['binds', 'false'], ctx);
      return;
    }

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

      for (const choiceValue of seenValues) {
        if (!Object.prototype.hasOwnProperty.call(opt.binds.byValue, choiceValue)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['binds', 'byValue', choiceValue],
            params: { errorCode: 'MISSING_OPTION_BIND' },
            message: `Choice "${choiceValue}" must have an entry in binds.byValue.`,
          });
        }
      }

      for (const [key, binds] of Object.entries(opt.binds.byValue)) {
        if (!seenValues.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['binds', 'byValue', key],
            message: `Bind key "${key}" does not match any declared choice.`,
          });
        }
        validateBindPaths(binds, ['binds', 'byValue', key], ctx);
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
      if (
        opt.step !== undefined &&
        opt.min !== undefined &&
        !isStepAligned(opt.default, opt.min, opt.step)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['default'],
          params: { errorCode: 'UNALIGNED_OPTION_DEFAULT' },
          message: `Default (${opt.default}) must align with min (${opt.min}) and step (${opt.step}).`,
        });
      }
      for (let i = 0; i < opt.binds.paths.length; i++) {
        const bindPath = opt.binds.paths[i]!;
        if (!isAllowedOptionPath(bindPath)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['binds', 'paths', i],
            params: { errorCode: 'DISALLOWED_OPTION_PATH' },
            message: `Option bind path "${bindPath}" is not in the allowlist.`,
          });
        }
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
        min: z.number().int().min(PLAYERS_MIN).max(PLAYERS_MAX),
        max: z.number().int().min(PLAYERS_MIN).max(PLAYERS_MAX),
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
  .strict()
  .superRefine((rs, ctx) => {
    if (rs.players.min > rs.players.max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['players', 'min'],
        params: { errorCode: 'PLAYERS_MIN_EXCEEDS_MAX' },
        message: `players.min (${rs.players.min}) cannot exceed players.max (${rs.players.max}).`,
      });
    }

    if (rs.players.teamModes.includes('pairs') && rs.players.max !== 4) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['players', 'teamModes'],
        params: { errorCode: 'PAIRS_REQUIRES_4_PLAYERS' },
        message: 'Pairs team mode requires players.max to be 4.',
      });
    }

    if (!rs.deal.drawEnabled && rs.players.max * rs.deal.handSize.drawOff > 28) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deal', 'handSize', 'drawOff'],
        params: { errorCode: 'HAND_TOO_BIG' },
        message: `Total dealt tiles (${rs.players.max * rs.deal.handSize.drawOff}) exceeds 28.`,
      });
    }

    if (rs.deal.drawEnabled && 28 - rs.players.max * rs.deal.handSize.drawOn < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deal', 'handSize', 'drawOn'],
        params: { errorCode: 'BONEYARD_TOO_SMALL' },
        message: `Boneyard size (${28 - rs.players.max * rs.deal.handSize.drawOn}) must be at least 2 when draw is enabled.`,
      });
    }
  });

function formatIssuePath(path: readonly (string | number)[]): string {
  return path.map(String).join('.');
}

function mapZodIssues(issues: readonly z.ZodIssue[]): RuleValidationError[] {
  return issues.map((issue) => {
    const customCode =
      issue.code === z.ZodIssueCode.custom && typeof issue.params?.errorCode === 'string'
        ? issue.params.errorCode
        : issue.code;
    return {
      path: formatIssuePath(issue.path),
      code: customCode,
      message: issue.message,
    };
  });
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
