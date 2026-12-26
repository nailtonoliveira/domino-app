import {
  ADMIN_ERROR_CODES,
  AdminArchiveResponseSchema,
  AdminAuditQuerySchema,
  AdminAuditResponseSchema,
  AdminCreateModeSchema,
  AdminListModesResponseSchema,
  AdminModeDetailResponseSchema,
  AdminModeVersionDetailResponseSchema,
  AdminRestoreRequestSchema,
  AdminUpdateDraftSchema,
  AdminValidationResponseSchema,
  MAX_ADMIN_BODY_BYTES,
  ModeIdParamsSchema,
  ModeVersionParamsSchema,
  type AdminAuditEntry,
  type AdminModeSummary,
  type AdminModeVersionDetailResponse,
  type AdminModeVersionSummary,
} from '@domino/protocol';
import { describeRuleSet, getPresetRuleSet, validateRuleSet } from '@domino/rules';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  DraftNotFoundError,
  ImmutableVersionError,
  ModeExistsError,
  ModeNotFoundError,
  VersionNotFoundError,
  extractPublicOptions,
  type AdminAuditRecord,
  type ModeRecord,
  type ModeRepository,
  type ModeStatus,
  type ModeVersionRecord,
} from '../infra/mode-repository.js';
import type { Clock } from '../infra/rate-limiter.js';
import { requireAdminCsrf, requireAdminSession, sendAdminError } from './admin-auth.js';

export interface AdminModesOptions {
  modeRepository: ModeRepository;
  clock?: Clock;
}

interface ModeIdRouteParams {
  id: string;
}

interface ModeVersionRouteParams {
  id: string;
  v: string;
}

const EmptyObjectSchema = z.object({}).strict();

function toAdminModeSummary(mode: ModeRecord, hasDraft: boolean): AdminModeSummary {
  return {
    id: mode.id,
    name: mode.name,
    description: mode.description,
    status: mode.status,
    publishedVersion: mode.publishedVersion,
    hasDraft,
    isSeed: mode.isSeed,
    createdAt: mode.createdAt,
    updatedAt: mode.updatedAt,
  };
}

function toAdminModeVersionSummary(version: ModeVersionRecord): AdminModeVersionSummary {
  return {
    version: version.version,
    state: version.status,
    summary: [...version.rulesSummary],
    changelog: version.changelog,
    simReport: version.lastSimReport ? structuredClone(version.lastSimReport) : null,
    createdAt: version.createdAt,
    publishedAt: version.publishedAt,
  };
}

function toAdminModeVersionDetail(version: ModeVersionRecord): AdminModeVersionDetailResponse {
  return {
    modeId: version.modeId,
    version: version.version,
    state: version.status,
    ruleSet: structuredClone(version.ruleSet) as unknown as Record<string, unknown>,
    summary: [...version.rulesSummary],
    changelog: version.changelog,
    simReport: version.lastSimReport ? structuredClone(version.lastSimReport) : null,
    createdAt: version.createdAt,
    publishedAt: version.publishedAt,
  };
}

function toAdminAuditEntry(entry: AdminAuditRecord): AdminAuditEntry {
  return {
    id: entry.id,
    ts: entry.createdAt,
    action: entry.action,
    modeId: entry.targetModeId,
    version: entry.targetVersion,
    detail: entry.details === null ? null : JSON.stringify(entry.details),
  };
}

async function handleArchiveStatusChange(
  modeRepository: ModeRepository,
  clock: Clock,
  idParam: string,
  body: unknown,
  status: ModeStatus,
  reply: FastifyReply,
) {
  const parsedParams = ModeIdParamsSchema.safeParse({ id: idParam });
  if (!parsedParams.success) {
    return sendAdminError(reply, 400, ADMIN_ERROR_CODES.INVALID_INPUT, 'Invalid mode ID.');
  }

  if (body !== undefined && body !== null) {
    const parsedBody = EmptyObjectSchema.safeParse(body);
    if (!parsedBody.success) {
      return sendAdminError(
        reply,
        400,
        ADMIN_ERROR_CODES.INVALID_INPUT,
        'Invalid request payload.',
      );
    }
  }

  const now = clock();
  const updated = await modeRepository.setModeStatus(parsedParams.data.id, status, now);
  await modeRepository.appendAudit({
    action: status === 'archived' ? 'archive' : 'unarchive',
    targetModeId: updated.id,
    targetVersion: null,
    details: null,
    actorIp: null,
    now,
  });

  const payload = AdminArchiveResponseSchema.parse({
    ok: true,
    modeId: updated.id,
    status: updated.status,
  });
  return reply.code(200).send(payload);
}

/**
 * Registers `/api/admin/modes*` and `/api/admin/audit` CRUD endpoints inside an
 * isolated Fastify scope with session auth, CSRF protection on mutations, and
 * strict body/RuleSet size limits.
 */
export function registerAdminModeRoutes(
  app: FastifyInstance,
  options: AdminModesOptions,
): void {
  const { modeRepository } = options;
  const clock = options.clock ?? Date.now;

  void app.register(async (scoped) => {
    scoped.setErrorHandler((err, request, reply) => {
      if (err instanceof ModeExistsError) {
        return sendAdminError(reply, 409, ADMIN_ERROR_CODES.INVALID_INPUT, err.message);
      }
      if (
        err instanceof ModeNotFoundError ||
        err instanceof VersionNotFoundError ||
        err instanceof DraftNotFoundError
      ) {
        return sendAdminError(reply, 404, ADMIN_ERROR_CODES.MODE_NOT_FOUND, err.message);
      }
      if (err instanceof ImmutableVersionError) {
        return sendAdminError(reply, 409, ADMIN_ERROR_CODES.IMMUTABLE_VERSION, err.message);
      }

      const fastifyErr = err as { statusCode?: number; message?: string };
      if (fastifyErr.statusCode === 400 || fastifyErr.statusCode === 413) {
        return sendAdminError(
          reply,
          fastifyErr.statusCode,
          ADMIN_ERROR_CODES.INVALID_INPUT,
          fastifyErr.statusCode === 413
            ? 'Request body exceeds maximum allowed size.'
            : (fastifyErr.message ?? 'Invalid request payload.'),
        );
      }

      request.log.error({ code: 'INTERNAL_ERROR' }, 'Unhandled error in admin mode routes');
      reply.header('Cache-Control', 'no-store');
      return reply.code(500).send({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      });
    });

    scoped.get(
      '/api/admin/modes',
      { preHandler: [requireAdminSession] },
      async (_request, reply) => {
        const items = await modeRepository.listAllModes();
        const payload = AdminListModesResponseSchema.parse({
          modes: items.map((item) => toAdminModeSummary(item, item.hasDraft)),
        });
        return reply.code(200).send(payload);
      },
    );

    scoped.post(
      '/api/admin/modes',
      {
        bodyLimit: MAX_ADMIN_BODY_BYTES,
        preHandler: [requireAdminSession, requireAdminCsrf],
      },
      async (request, reply) => {
        const parsedBody = AdminCreateModeSchema.safeParse(request.body);
        if (!parsedBody.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid mode creation payload.',
          );
        }

        const { id, name, description, cloneFrom } = parsedBody.data;
        const now = clock();

        if (cloneFrom) {
          const cloned = await modeRepository.cloneMode({
            sourceModeId: cloneFrom.modeId,
            sourceVersion: cloneFrom.version,
            newId: id,
            name,
            description,
            now,
          });
          await modeRepository.appendAudit({
            action: 'clone',
            targetModeId: cloned.mode.id,
            targetVersion: cloned.draft.version,
            details: {
              sourceModeId: cloneFrom.modeId,
              sourceVersion: cloneFrom.version,
            },
            actorIp: null,
            now,
          });

          const payload = AdminModeDetailResponseSchema.parse({
            mode: toAdminModeSummary(cloned.mode, true),
            versions: [toAdminModeVersionSummary(cloned.draft)],
          });
          return reply.code(201).send(payload);
        }

        const baseRuleSet = structuredClone(getPresetRuleSet('cinco-pontos-mvp'));
        baseRuleSet.display = { name, description };
        const rulesSummary = describeRuleSet(baseRuleSet);
        const optionsSchema = extractPublicOptions(baseRuleSet);

        const created = await modeRepository.createMode({
          id,
          name,
          description,
          highlights: [],
          ruleSet: baseRuleSet,
          optionsSchema,
          rulesSummary,
          initialState: 'draft',
          now,
        });

        await modeRepository.appendAudit({
          action: 'create',
          targetModeId: created.mode.id,
          targetVersion: created.version.version,
          details: null,
          actorIp: null,
          now,
        });

        const payload = AdminModeDetailResponseSchema.parse({
          mode: toAdminModeSummary(created.mode, true),
          versions: [toAdminModeVersionSummary(created.version)],
        });
        return reply.code(201).send(payload);
      },
    );

    scoped.get<{ Params: ModeIdRouteParams }>(
      '/api/admin/modes/:id',
      { preHandler: [requireAdminSession] },
      async (request, reply) => {
        const parsedParams = ModeIdParamsSchema.safeParse(request.params);
        if (!parsedParams.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid mode ID.',
          );
        }

        const { id } = parsedParams.data;
        const mode = await modeRepository.getMode(id);
        if (!mode) {
          return sendAdminError(
            reply,
            404,
            ADMIN_ERROR_CODES.MODE_NOT_FOUND,
            `Game mode "${id}" was not found.`,
          );
        }

        const versions = await modeRepository.listVersions(id);
        const hasDraft = versions.some((v) => v.status === 'draft');

        const payload = AdminModeDetailResponseSchema.parse({
          mode: toAdminModeSummary(mode, hasDraft),
          versions: versions.map(toAdminModeVersionSummary),
        });
        return reply.code(200).send(payload);
      },
    );

    scoped.get<{ Params: ModeVersionRouteParams }>(
      '/api/admin/modes/:id/versions/:v',
      { preHandler: [requireAdminSession] },
      async (request, reply) => {
        const parsedParams = ModeVersionParamsSchema.safeParse(request.params);
        if (!parsedParams.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid mode ID or version.',
          );
        }

        const { id, v } = parsedParams.data;
        const mode = await modeRepository.getMode(id);
        if (!mode) {
          return sendAdminError(
            reply,
            404,
            ADMIN_ERROR_CODES.MODE_NOT_FOUND,
            `Game mode "${id}" was not found.`,
          );
        }

        const version = await modeRepository.getVersion(id, v);
        if (!version) {
          return sendAdminError(
            reply,
            404,
            ADMIN_ERROR_CODES.MODE_NOT_FOUND,
            `Version ${v} of game mode "${id}" was not found.`,
          );
        }

        const payload = AdminModeVersionDetailResponseSchema.parse(
          toAdminModeVersionDetail(version),
        );
        return reply.code(200).send(payload);
      },
    );

    scoped.put<{ Params: ModeIdRouteParams }>(
      '/api/admin/modes/:id/draft',
      {
        bodyLimit: MAX_ADMIN_BODY_BYTES,
        preHandler: [requireAdminSession, requireAdminCsrf],
      },
      async (request, reply) => {
        const parsedParams = ModeIdParamsSchema.safeParse(request.params);
        if (!parsedParams.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid mode ID.',
          );
        }

        const parsedBody = AdminUpdateDraftSchema.safeParse(request.body);
        if (!parsedBody.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid draft payload.',
          );
        }

        const { id } = parsedParams.data;
        const existingMode = await modeRepository.getMode(id);
        if (!existingMode) {
          return sendAdminError(
            reply,
            404,
            ADMIN_ERROR_CODES.MODE_NOT_FOUND,
            `Game mode "${id}" was not found.`,
          );
        }

        const validation = validateRuleSet(parsedBody.data.ruleSet);
        if (!validation.ok) {
          const payload = AdminValidationResponseSchema.parse({
            ok: false,
            errors: validation.errors,
            summary: [],
          });
          return reply.code(422).send(payload);
        }

        const summary = describeRuleSet(validation.ruleSet);
        const now = clock();
        const savedDraft = await modeRepository.saveDraft({
          modeId: id,
          ruleSet: validation.ruleSet,
          rulesSummary: summary,
          optionsSchema: extractPublicOptions(validation.ruleSet),
          ...(parsedBody.data.name !== undefined ? { name: parsedBody.data.name } : {}),
          ...(parsedBody.data.description !== undefined
            ? { description: parsedBody.data.description }
            : {}),
          now,
        });

        await modeRepository.appendAudit({
          action: 'save-draft',
          targetModeId: id,
          targetVersion: savedDraft.version,
          details: null,
          actorIp: null,
          now,
        });

        const payload = AdminValidationResponseSchema.parse({
          ok: true,
          errors: [],
          summary,
        });
        return reply.code(200).send(payload);
      },
    );

    scoped.post<{ Params: ModeIdRouteParams }>(
      '/api/admin/modes/:id/restore',
      {
        bodyLimit: MAX_ADMIN_BODY_BYTES,
        preHandler: [requireAdminSession, requireAdminCsrf],
      },
      async (request, reply) => {
        const parsedParams = ModeIdParamsSchema.safeParse(request.params);
        if (!parsedParams.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid mode ID.',
          );
        }

        const parsedBody = AdminRestoreRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid restore payload.',
          );
        }

        const { id } = parsedParams.data;
        const { version } = parsedBody.data;
        const now = clock();

        const restored = await modeRepository.restoreVersionAsDraft({
          modeId: id,
          sourceVersion: version,
          now,
        });

        await modeRepository.appendAudit({
          action: 'restore',
          targetModeId: id,
          targetVersion: restored.version,
          details: { sourceVersion: version },
          actorIp: null,
          now,
        });

        const payload = AdminModeVersionDetailResponseSchema.parse(
          toAdminModeVersionDetail(restored),
        );
        return reply.code(200).send(payload);
      },
    );

    scoped.post<{ Params: ModeIdRouteParams }>(
      '/api/admin/modes/:id/archive',
      {
        bodyLimit: MAX_ADMIN_BODY_BYTES,
        preHandler: [requireAdminSession, requireAdminCsrf],
      },
      async (request, reply) =>
        handleArchiveStatusChange(
          modeRepository,
          clock,
          request.params.id,
          request.body,
          'archived',
          reply,
        ),
    );

    scoped.post<{ Params: ModeIdRouteParams }>(
      '/api/admin/modes/:id/unarchive',
      {
        bodyLimit: MAX_ADMIN_BODY_BYTES,
        preHandler: [requireAdminSession, requireAdminCsrf],
      },
      async (request, reply) =>
        handleArchiveStatusChange(
          modeRepository,
          clock,
          request.params.id,
          request.body,
          'active',
          reply,
        ),
    );

    scoped.get(
      '/api/admin/audit',
      { preHandler: [requireAdminSession] },
      async (request, reply) => {
        const parsedQuery = AdminAuditQuerySchema.safeParse(request.query);
        if (!parsedQuery.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid audit query parameters.',
          );
        }

        const records = await modeRepository.listAudit(parsedQuery.data.limit);
        const payload = AdminAuditResponseSchema.parse({
          entries: records.map(toAdminAuditEntry),
        });
        return reply.code(200).send(payload);
      },
    );
  });
}
