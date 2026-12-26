import { HTTP_ERROR_CODES } from '@domino/protocol';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../domain/errors.js';
import type { RoomService } from '../domain/room-service.js';

interface RoomCodeRouteParams {
  code: string;
}

/** Registers HTTP room lifecycle routes (`/api/rooms*`) inside an isolated plugin scope. */
export function registerRoomRoutes(app: FastifyInstance, roomService: RoomService): void {
  void app.register(async (scoped) => {
    scoped.setErrorHandler((err, request, reply) => {
      if (err instanceof AppError) {
        if (err.retryAfterSeconds !== undefined) {
          reply.header('Retry-After', String(err.retryAfterSeconds));
        }
        return reply.code(err.statusCode).send({
          error: {
            code: err.code,
            message: err.message,
            ...(err.details && err.details.length > 0 ? { details: err.details } : {}),
          },
        });
      }

      const fastifyErr = err as { statusCode?: number; message?: string };
      if (fastifyErr.statusCode === 400) {
        return reply.code(400).send({
          error: {
            code: HTTP_ERROR_CODES.INVALID_INPUT,
            message: fastifyErr.message ?? 'Invalid request payload',
          },
        });
      }

      request.log.error({ err }, 'Unhandled error in room HTTP routes');
      return reply.code(500).send({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      });
    });

    scoped.post('/api/rooms', async (request, reply) => {
      const result = await roomService.createRoom(request.body, request.ip);
      return reply.code(201).send(result);
    });

    scoped.get<{ Params: RoomCodeRouteParams }>('/api/rooms/:code', async (request, reply) => {
      const result = await roomService.getRoomMeta(request.params.code);
      return reply.code(200).send(result);
    });

    scoped.post<{ Params: RoomCodeRouteParams }>(
      '/api/rooms/:code/join',
      async (request, reply) => {
        const result = await roomService.joinRoom(request.params.code, request.body, request.ip);
        return reply.code(200).send(result);
      },
    );
  });
}
