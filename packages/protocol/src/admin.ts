import type { RuleValidationError, SimulationReport } from '@domino/rules';
import { z } from 'zod';
import { ModeIdSchema } from './http.js';

/** Admin validation and payload limits (`modos-admin-api-v1.md` §4.2). */
export const ADMIN_MODE_NAME_MAX = 40 as const;
export const ADMIN_MODE_DESCRIPTION_MAX = 300 as const;
export const ADMIN_CHANGELOG_MAX = 500 as const;
export const ADMIN_SIM_GAMES_MIN = 50 as const;
export const ADMIN_SIM_GAMES_MAX = 500 as const;
export const ADMIN_AUDIT_LIMIT_DEFAULT = 100 as const;
export const ADMIN_AUDIT_LIMIT_MAX = 500 as const;
export const MAX_ADMIN_BODY_BYTES = 32768 as const;
export const MAX_RULESET_BYTES = 16384 as const;

/** Schema for `POST /api/admin/login` request body. */
export const AdminLoginRequestSchema = z
  .object({
    password: z.string().min(1).max(256),
  })
  .strict();

/** Schema for `GET /api/admin/me` response. */
export const AdminMeResponseSchema = z
  .object({
    authenticated: z.boolean(),
    csrf: z.string().min(1).nullable(),
  })
  .strict();

/** Schema for generic `{ ok: true }` admin responses (login/logout). */
export const AdminOkResponseSchema = z
  .object({
    ok: z.literal(true),
  })
  .strict();

/** Schema for route params containing `:id` and `:v` (mode version). */
export const ModeVersionParamsSchema = z
  .object({
    id: ModeIdSchema,
    v: z.coerce.number().int().min(1),
  })
  .strict();

// ---------------------------------------------------------------------------
// Rule Editor Schema (`GET /api/admin/rule-editor-schema`)
// ---------------------------------------------------------------------------

/** Field widget types rendered by the admin rule editor. */
export const RuleEditorFieldTypeSchema = z.enum([
  'boolean',
  'number',
  'string',
  'enum',
  'piece',
  'multi-enum',
  'room-options',
]);

/** Selectable option for enum/multi-enum fields in the rule editor descriptor. */
export const RuleEditorOptionSchema = z
  .object({
    value: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

/** Visual dependency predicate controlling field visibility in the admin editor. */
export const RuleEditorVisibilityConditionSchema = z
  .object({
    path: z.string().min(1),
    equals: z.union([z.boolean(), z.string(), z.number()]).optional(),
    notEquals: z.union([z.boolean(), z.string(), z.number()]).optional(),
  })
  .strict()
  .refine((cond) => cond.equals !== undefined || cond.notEquals !== undefined, {
    message: 'Visibility condition must specify equals or notEquals.',
  });

/** Schema for a single field descriptor in the rule editor form. */
export const RuleEditorFieldSchema = z
  .object({
    path: z.string().min(1),
    label: z.string().min(1),
    help: z.string().optional(),
    type: RuleEditorFieldTypeSchema,
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().finite().positive().optional(),
    maxLength: z.number().int().positive().optional(),
    options: z.array(RuleEditorOptionSchema).optional(),
    visibleWhen: z.array(RuleEditorVisibilityConditionSchema).optional(),
  })
  .strict();

/** Schema for a section grouping fields in the rule editor form. */
export const RuleEditorSectionSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    description: z.string().optional(),
    fields: z.array(RuleEditorFieldSchema).min(1),
  })
  .strict();

/** Schema for `GET /api/admin/rule-editor-schema` response. */
export const RuleEditorSchema = z
  .object({
    schemaVersion: z.literal(2),
    sections: z.array(RuleEditorSectionSchema).min(1),
  })
  .strict();

// ---------------------------------------------------------------------------
// Modes, Drafts, Validation, Simulation & Publishing
// ---------------------------------------------------------------------------

/** Schema for game mode status (`'active' | 'archived'`). */
export const AdminModeStatusSchema = z.enum(['active', 'archived']);

/** Schema for game mode version state (`'draft' | 'published'`). */
export const AdminModeVersionStateSchema = z.enum(['draft', 'published']);

/**
 * Untyped RuleSet JSON payload container for transport over Admin API.
 * Full structural and semantic validation happens server-side with `@domino/rules`.
 */
export const RuleSetPayloadSchema = z.record(z.string(), z.unknown());

/** Schema for structured validation errors returned by draft save/validate. */
export const AdminValidationErrorSchema: z.ZodType<RuleValidationError> = z
  .object({
    path: z.string(),
    code: z.string().min(1),
    message: z.string().min(1),
  })
  .strict();

/** Schema for `PUT /api/admin/modes/:id/draft` and `POST /api/admin/modes/:id/validate` response. */
export const AdminValidationResponseSchema = z
  .object({
    ok: z.boolean(),
    errors: z.array(AdminValidationErrorSchema),
    summary: z.array(z.string()),
  })
  .strict();

/** Schema for simulation error count entry. */
export const SimulationErrorCountSchema = z
  .object({
    code: z.string().min(1),
    count: z.number().int().min(0),
  })
  .strict();

/** Schema for `SimulationReport` returned by `POST /api/admin/modes/:id/simulate`. */
export const SimulationReportSchema: z.ZodType<SimulationReport> = z
  .object({
    games: z.number().int().min(0),
    completed: z.number().int().min(0),
    endedByTarget: z.number().int().min(0),
    stuck: z.number().int().min(0),
    invariantViolations: z.array(z.string()),
    avgRounds: z.number().finite().min(0),
    avgSteps: z.number().finite().min(0),
    bonusCounts: z.record(z.string(), z.number().int().min(0)),
    errors: z.array(SimulationErrorCountSchema),
  })
  .strict();

/** Schema for a mode entry in `GET /api/admin/modes`. */
export const AdminModeSummarySchema = z
  .object({
    id: ModeIdSchema,
    name: z.string().min(1).max(ADMIN_MODE_NAME_MAX),
    description: z.string().max(ADMIN_MODE_DESCRIPTION_MAX),
    status: AdminModeStatusSchema,
    publishedVersion: z.number().int().min(1).nullable(),
    hasDraft: z.boolean(),
    isSeed: z.boolean(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

/** Schema for `GET /api/admin/modes` response. */
export const AdminListModesResponseSchema = z
  .object({
    modes: z.array(AdminModeSummarySchema),
  })
  .strict();

/** Schema for `cloneFrom` source version reference when creating a mode. */
export const AdminCloneFromSchema = z
  .object({
    modeId: ModeIdSchema,
    version: z.number().int().min(1),
  })
  .strict();

/** Schema for `POST /api/admin/modes` request body. */
export const AdminCreateModeSchema = z
  .object({
    id: ModeIdSchema,
    name: z.string().trim().min(1).max(ADMIN_MODE_NAME_MAX),
    description: z.string().trim().max(ADMIN_MODE_DESCRIPTION_MAX),
    cloneFrom: AdminCloneFromSchema.optional(),
  })
  .strict();

/** Schema for a version summary in `GET /api/admin/modes/:id`. */
export const AdminModeVersionSummarySchema = z
  .object({
    version: z.number().int().min(1),
    state: AdminModeVersionStateSchema,
    summary: z.array(z.string()),
    changelog: z.string().nullable(),
    simReport: SimulationReportSchema.nullable(),
    createdAt: z.number().int().nonnegative(),
    publishedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();

/** Schema for `GET /api/admin/modes/:id` response. */
export const AdminModeDetailResponseSchema = z
  .object({
    mode: AdminModeSummarySchema,
    versions: z.array(AdminModeVersionSummarySchema),
  })
  .strict();

/** Schema for `GET /api/admin/modes/:id/versions/:v` response. */
export const AdminModeVersionDetailResponseSchema = z
  .object({
    modeId: ModeIdSchema,
    version: z.number().int().min(1),
    state: AdminModeVersionStateSchema,
    ruleSet: RuleSetPayloadSchema,
    summary: z.array(z.string()),
    changelog: z.string().nullable(),
    simReport: SimulationReportSchema.nullable(),
    createdAt: z.number().int().nonnegative(),
    publishedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();

/** Schema for `PUT /api/admin/modes/:id/draft` request body. */
export const AdminUpdateDraftSchema = z
  .object({
    ruleSet: RuleSetPayloadSchema,
    name: z.string().trim().min(1).max(ADMIN_MODE_NAME_MAX).optional(),
    description: z.string().trim().max(ADMIN_MODE_DESCRIPTION_MAX).optional(),
  })
  .strict();

/** Alias for `AdminUpdateDraftSchema`. */
export const AdminModeDraftSchema = AdminUpdateDraftSchema;

/** Schema for `POST /api/admin/modes/:id/simulate` request body. */
export const AdminSimulateRequestSchema = z
  .object({
    games: z.number().int().min(ADMIN_SIM_GAMES_MIN).max(ADMIN_SIM_GAMES_MAX).optional(),
    seed: z.number().int().nonnegative().optional(),
  })
  .strict();

/** Schema for `POST /api/admin/modes/:id/publish` request body. */
export const AdminPublishRequestSchema = z
  .object({
    changelog: z.string().trim().min(1).max(ADMIN_CHANGELOG_MAX),
  })
  .strict();

/** Schema for `POST /api/admin/modes/:id/publish` response. */
export const AdminPublishResponseSchema = z
  .object({
    ok: z.literal(true),
    modeId: ModeIdSchema,
    publishedVersion: z.number().int().min(1),
    summary: z.array(z.string()),
    simReport: SimulationReportSchema,
  })
  .strict();

/** Schema for `POST /api/admin/modes/:id/restore` request body. */
export const AdminRestoreRequestSchema = z
  .object({
    version: z.number().int().min(1),
  })
  .strict();

/** Schema for `POST /api/admin/modes/:id/archive` and `unarchive` responses. */
export const AdminArchiveResponseSchema = z
  .object({
    ok: z.literal(true),
    modeId: ModeIdSchema,
    status: AdminModeStatusSchema,
  })
  .strict();

// ---------------------------------------------------------------------------
// Audit log (`GET /api/admin/audit?limit=100`)
// ---------------------------------------------------------------------------

/** Schema for admin audit action types. */
export const AdminAuditActionSchema = z.enum([
  'login-ok',
  'login-fail',
  'logout',
  'create',
  'save-draft',
  'publish',
  'archive',
  'unarchive',
  'clone',
  'restore',
]);

/** Schema for `GET /api/admin/audit` query params. */
export const AdminAuditQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ADMIN_AUDIT_LIMIT_MAX)
      .default(ADMIN_AUDIT_LIMIT_DEFAULT),
  })
  .strict();

/** Schema for a single admin audit log entry. */
export const AdminAuditEntrySchema = z
  .object({
    id: z.number().int().min(1),
    ts: z.number().int().nonnegative(),
    action: AdminAuditActionSchema,
    modeId: ModeIdSchema.nullable(),
    version: z.number().int().min(1).nullable(),
    detail: z.string().nullable(),
  })
  .strict();

/** Schema for `GET /api/admin/audit` response. */
export const AdminAuditResponseSchema = z
  .object({
    entries: z.array(AdminAuditEntrySchema),
  })
  .strict();

export type AdminLoginRequest = z.infer<typeof AdminLoginRequestSchema>;
export type AdminMeResponse = z.infer<typeof AdminMeResponseSchema>;
export type AdminOkResponse = z.infer<typeof AdminOkResponseSchema>;
export type ModeVersionParams = z.infer<typeof ModeVersionParamsSchema>;
export type RuleEditorFieldType = z.infer<typeof RuleEditorFieldTypeSchema>;
export type RuleEditorOption = z.infer<typeof RuleEditorOptionSchema>;
export type RuleEditorVisibilityCondition = z.infer<typeof RuleEditorVisibilityConditionSchema>;
export type RuleEditorField = z.infer<typeof RuleEditorFieldSchema>;
export type RuleEditorSection = z.infer<typeof RuleEditorSectionSchema>;
export type RuleEditor = z.infer<typeof RuleEditorSchema>;
export type AdminModeStatus = z.infer<typeof AdminModeStatusSchema>;
export type AdminModeVersionState = z.infer<typeof AdminModeVersionStateSchema>;
export type AdminValidationResponse = z.infer<typeof AdminValidationResponseSchema>;
export type AdminModeSummary = z.infer<typeof AdminModeSummarySchema>;
export type AdminListModesResponse = z.infer<typeof AdminListModesResponseSchema>;
export type AdminCloneFrom = z.infer<typeof AdminCloneFromSchema>;
export type AdminCreateMode = z.infer<typeof AdminCreateModeSchema>;
export type AdminModeVersionSummary = z.infer<typeof AdminModeVersionSummarySchema>;
export type AdminModeDetailResponse = z.infer<typeof AdminModeDetailResponseSchema>;
export type AdminModeVersionDetailResponse = z.infer<typeof AdminModeVersionDetailResponseSchema>;
export type AdminUpdateDraft = z.infer<typeof AdminUpdateDraftSchema>;
export type AdminModeDraft = z.infer<typeof AdminModeDraftSchema>;
export type AdminSimulateRequest = z.infer<typeof AdminSimulateRequestSchema>;
export type AdminPublishRequest = z.infer<typeof AdminPublishRequestSchema>;
export type AdminPublishResponse = z.infer<typeof AdminPublishResponseSchema>;
export type AdminRestoreRequest = z.infer<typeof AdminRestoreRequestSchema>;
export type AdminArchiveResponse = z.infer<typeof AdminArchiveResponseSchema>;
export type AdminAuditAction = z.infer<typeof AdminAuditActionSchema>;
export type AdminAuditQuery = z.infer<typeof AdminAuditQuerySchema>;
export type AdminAuditEntry = z.infer<typeof AdminAuditEntrySchema>;
export type AdminAuditResponse = z.infer<typeof AdminAuditResponseSchema>;
