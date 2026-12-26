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
import { RealScheduler, type Scheduler } from './infra/scheduler.js';
import { ConnectionRegistry } from './ws/connection-registry.js';
import {
  DEFAULT_HELLO_TIMEOUT_MS,
  DEFAULT_MAX_PAYLOAD_BYTES,
  registerWsGateway,
  type AuthenticatedContext,
  type WsMessageHandlers,
} from './ws/gateway.js';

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
  scheduler?: Scheduler;
  roomService?: RoomService;
  connections?: ConnectionRegistry;
  wsHandlers?: WsMessageHandlers;
  onWsConnect?: (ctx: AuthenticatedContext) => void | Promise<void>;
  onWsDisconnect?: (ctx: AuthenticatedContext) => void | Promise<void>;
  wsHelloTimeoutMs?: number;
  wsMaxPayloadBytes?: number;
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

  const scheduler = options.scheduler ?? new RealScheduler(options.clock);
  const clock = options.clock ?? (() => scheduler.now());
  const repo = options.repo ?? new InMemoryRepository();
  const connections = options.connections ?? new ConnectionRegistry();
  const roomService = options.roomService ?? new RoomService({ repo, clock });
  const wsMaxPayloadBytes = options.wsMaxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;

  const metrics: HealthMetricsProvider = options.metrics ?? {
    getRoomsCount: () => repo.countRooms(),
    getConnectionsCount: () => connections.getConnectionCount(),
  };

  await app.register(fastifyWebsocket, {
    options: {
      maxPayload: wsMaxPayloadBytes,
    },
    errorHandler(error, socket, request) {
      const wsErr = error as { code?: string };
      if (wsErr.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') {
        request.log.warn({ code: wsErr.code }, 'WebSocket message exceeded max payload');
        // ws already initiates a 1009 close frame; avoid terminate() so clients receive 1009 cleanly.
        return;
      }
      request.log.error(error);
      socket.terminate();
    },
  });

  registerSecurityHeaders(app);
  registerHealthRoutes(app, metrics);
  registerRoomRoutes(app, roomService);
  registerWsGateway(app, {
    repo,
    connections,
    allowedOrigins: config.allowedOrigins,
    scheduler,
    clock,
    handlers: options.wsHandlers,
    onConnect: options.onWsConnect,
    onDisconnect: options.onWsDisconnect,
    helloTimeoutMs: options.wsHelloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS,
    maxPayloadBytes: wsMaxPayloadBytes,
  });
  registerStaticRoutes(app, config.staticDir);

  return app;
}

/** Convenience wrapper that loads default config and builds the server. */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig();
  return buildServer(config, options);
}
