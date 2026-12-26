import {
  HTTP_ERROR_CODES,
  ListModesResponseSchema,
  ModeDetailSchema,
  ModeIdParamsSchema,
  type ModeCard,
  type ModeDetail,
} from '@domino/protocol';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type {
  ModeRecord,
  ModeRepository,
  ModeVersionRecord,
} from '../infra/mode-repository.js';

interface ModeIdRouteParams {
  id: string;
}

function toModeCard(mode: ModeRecord, publishedVersion: ModeVersionRecord): ModeCard {
  return {
    id: mode.id,
    name: mode.name,
    description: mode.description,
    version: publishedVersion.version,
    players: {
      min: publishedVersion.ruleSet.players.min,
      max: publishedVersion.ruleSet.players.max,
      teamModes: [...publishedVersion.ruleSet.players.teamModes],
    },
    highlights: [...mode.highlights],
    options: structuredClone(publishedVersion.optionsSchema),
  };
}

function toModeDetail(mode: ModeRecord, publishedVersion: ModeVersionRecord): ModeDetail {
  return {
    ...toModeCard(mode, publishedVersion),
    rulesSummary: [...publishedVersion.rulesSummary],
  };
}

function sendModeNotFound(reply: FastifyReply, modeId?: string) {
  return reply.code(404).send({
    error: {
      code: HTTP_ERROR_CODES.MODE_NOT_FOUND,
      message: modeId ? `Game mode "${modeId}" was not found.` : 'Game mode was not found.',
    },
  });
}

/** Registers public HTTP mode discovery routes (`GET /api/modes` and `GET /api/modes/:id`). */
export function registerModeRoutes(app: FastifyInstance, modeRepository: ModeRepository): void {
  void app.register(async (scoped) => {
    scoped.setErrorHandler((err, request, reply) => {
      request.log.error({ err }, 'Unhandled error in mode HTTP routes');
      return reply.code(500).send({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      });
    });

    scoped.get('/api/modes', async (_request, reply) => {
      const publicModes = await modeRepository.listPublicModes();
      const payload = ListModesResponseSchema.parse({
        modes: publicModes.map(({ mode, publishedVersion }) =>
          toModeCard(mode, publishedVersion),
        ),
      });
      return reply.code(200).send(payload);
    });

    scoped.get<{ Params: ModeIdRouteParams }>('/api/modes/:id', async (request, reply) => {
      const parsedParams = ModeIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return sendModeNotFound(reply);
      }

      const { id } = parsedParams.data;
      const mode = await modeRepository.getMode(id);
      if (!mode || mode.status !== 'active' || mode.publishedVersion === null) {
        return sendModeNotFound(reply, id);
      }

      const publishedVersion = await modeRepository.getPublishedVersion(id, mode.publishedVersion);
      if (!publishedVersion || publishedVersion.status !== 'published') {
        return sendModeNotFound(reply, id);
      }

      const payload = ModeDetailSchema.parse(toModeDetail(mode, publishedVersion));
      return reply.code(200).send(payload);
    });
  });
}
