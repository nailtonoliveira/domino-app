import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadConfig, type ServerConfig } from './config.js';
import { RoomService } from './domain/room-service.js';
import { registerHealthRoutes, type HealthMetricsProvider } from './http/health.js';
import { registerRoomRoutes } from './http/rooms.js';
import { registerSecurityHeaders } from './http/security.js';
import { registerStaticRoutes } from './http/static.js';
import { InMemoryRepository } from './infra/memory.js';
import type { Clock } from './infra/rate-limiter.js';
import type { Repository } from './infra/repository.js';

export const LOG_REDACT_PATHS: string[] = [
  'password',
  'passwordHash',
  'token',
  'playerToken',
  'tokenHash',
  'authorization',
  'cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.playerToken',
  '*.tokenHash',
  '*.hand',
  '*.tiles',
];

export interface BuildServerOptions {
  logger?: boolean | { level: string; stream?: NodeJS.WritableStream };
  metrics?: HealthMetricsProvider;
  repo?: Repository;
  clock?: Clock;
  roomService?: RoomService;
}

export interface BuildAppOptions {
  logger?: boolean | { level: string; stream?: NodeJS.WritableStream };
}

/** Builds and configures the Fastify server instance from a validated ServerConfig. */
export async function buildServer(
  config: ServerConfig,
  options: BuildServerOptions = {},
): Promise<FastifyInstance> {
  const loggerConfig =
    options.logger === false
      ? false
      : {
          level:
            typeof options.logger === 'object' ? options.logger.level : config.logLevel,
          ...(typeof options.logger === 'object' && options.logger.stream
            ? { stream: options.logger.stream }
            : {}),
          redact: {
            paths: LOG_REDACT_PATHS,
            censor: '[REDACTED]',
          },
        };

  const app = Fastify({
    logger: loggerConfig,
    trustProxy: config.trustProxy,
  });

  const clock = options.clock ?? Date.now;
  const repo = options.repo ?? new InMemoryRepository();
  const roomService = options.roomService ?? new RoomService({ repo, clock });

  await app.register(fastifyWebsocket);

  registerSecurityHeaders(app);
  registerHealthRoutes(app, options.metrics);
  registerRoomRoutes(app, roomService);
  registerStaticRoutes(app, config.staticDir);

  return app;
}

/** Convenience wrapper that loads default config and builds the server. */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig();
  return buildServer(config, options);
}
