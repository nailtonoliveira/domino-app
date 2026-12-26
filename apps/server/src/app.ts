import type { RoomCode } from '@domino/protocol';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadConfig, type ServerConfig } from './config.js';
import { ChatService } from './domain/chat-service.js';
import { GameSessionService } from './domain/game-session.js';
import { LobbyService } from './domain/lobby-service.js';
import { RoomService } from './domain/room-service.js';
import { registerAdminAuthRoutes } from './http/admin-auth.js';
import { registerAdminModeRoutes } from './http/admin-modes.js';
import { registerHealthRoutes, type HealthMetricsProvider } from './http/health.js';
import { registerModeRoutes } from './http/modes.js';
import { registerRoomRoutes } from './http/rooms.js';
import { registerSecurityHeaders } from './http/security.js';
import { registerStaticRoutes } from './http/static.js';
import { RoomCleanupJob } from './infra/cleanup.js';
import { InMemoryRepository } from './infra/memory.js';
import { InMemoryModeRepository } from './infra/mode-memory.js';
import type { ModeRepository } from './infra/mode-repository.js';
import { SqliteModeRepository } from './infra/mode-sqlite.js';
import type { Clock } from './infra/rate-limiter.js';
import type { PlayerRecord, Repository, RoomRecord } from './infra/repository.js';
import { RealScheduler, type Scheduler } from './infra/scheduler.js';
import { seedDefaultModes } from './infra/seed-modes.js';
import { SqliteRepository } from './infra/sqlite.js';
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
  'adminPassword',
  'adminPasswordHash',
  'adminSessionSecret',
  'csrf',
  'token',
  'playerToken',
  'tokenHash',
  'authorization',
  'cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-admin-csrf"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.adminPassword',
  '*.adminPasswordHash',
  '*.adminSessionSecret',
  '*.csrf',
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
  modeRepository?: ModeRepository;
  clock?: Clock;
  scheduler?: Scheduler;
  roomService?: RoomService;
  lobbyService?: LobbyService;
  gameSessionService?: GameSessionService;
  chatService?: ChatService;
  seedGenerator?: () => number;
  onStartGame?: (room: RoomRecord, players: PlayerRecord[]) => Promise<void> | void;
  connections?: ConnectionRegistry;
  wsHandlers?: WsMessageHandlers;
  onWsConnect?: (ctx: AuthenticatedContext) => void | Promise<void>;
  onWsDisconnect?: (ctx: AuthenticatedContext) => void | Promise<void>;
  wsHelloTimeoutMs?: number;
  wsMaxPayloadBytes?: number;
  cleanupJob?: RoomCleanupJob | boolean;
  cleanupIntervalMs?: number;
  emptyLobbyTtlMs?: number;
  adminLoginFailDelayMs?: number;
}

export interface BuildAppOptions {
  logger?: boolean | { level: string; stream?: NodeJS.WritableStream };
  modeRepository?: ModeRepository;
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
  const modeRepository =
    options.modeRepository ??
    (repo instanceof SqliteRepository
      ? new SqliteModeRepository(repo)
      : new InMemoryModeRepository());
  await seedDefaultModes(modeRepository, clock());
  const connections = options.connections ?? new ConnectionRegistry();
  const roomService =
    options.roomService ?? new RoomService({ repo, modeRepository, clock });
  const chatService =
    options.chatService ??
    new ChatService({
      repo,
      connections,
      clock,
    });
  const gameSessionService =
    options.gameSessionService ??
    new GameSessionService({
      repo,
      modeRepository,
      connections,
      scheduler,
      config,
      ...(options.seedGenerator ? { seedGenerator: options.seedGenerator } : {}),
      onRoomDeleted: (roomCode) => {
        chatService.cleanupRoom(roomCode);
      },
    });
  await gameSessionService.restoreSessions();

  const lobbyService =
    options.lobbyService ??
    new LobbyService({
      repo,
      modeRepository,
      connections,
      scheduler,
      config,
      onStartGame:
        options.onStartGame ??
        ((room, players) => gameSessionService.startGame(room, players)),
      onPlayingLeave: (ctx, room) => gameSessionService.handleLeavePlaying(ctx, room),
      onRoomDeleted: (roomCode) => {
        chatService.cleanupRoom(roomCode);
        gameSessionService.cleanupRoom(roomCode);
      },
    });
  const wsMaxPayloadBytes = options.wsMaxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;

  const defaultWsHandlers: WsMessageHandlers = {
    setConfig: (ctx, msg) => lobbyService.handleSetConfig(ctx, msg),
    swapSeats: (ctx, msg) => lobbyService.handleSwapSeats(ctx, msg),
    start: (ctx) => lobbyService.handleStart(ctx),
    play: (ctx, msg) => gameSessionService.handlePlay(ctx, msg),
    draw: (ctx) => gameSessionService.handleDraw(ctx),
    pass: (ctx) => gameSessionService.handlePass(ctx),
    nextRound: (ctx) => gameSessionService.handleNextRound(ctx),
    rematch: (ctx) => gameSessionService.handleRematch(ctx),
    leave: (ctx) => lobbyService.handleLeave(ctx),
    chat: (ctx, msg) => chatService.handleChat(ctx, msg),
  };
  const wsHandlers: WsMessageHandlers = {
    ...defaultWsHandlers,
    ...options.wsHandlers,
  };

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
  registerModeRoutes(app, modeRepository);
  registerRoomRoutes(app, roomService);
  registerAdminAuthRoutes(app, {
    config,
    modeRepository,
    clock,
    ...(options.adminLoginFailDelayMs !== undefined
      ? { loginFailDelayMs: options.adminLoginFailDelayMs }
      : {}),
  });
  registerAdminModeRoutes(app, { modeRepository, clock });
  registerWsGateway(app, {
    repo,
    connections,
    allowedOrigins: config.allowedOrigins,
    scheduler,
    clock,
    handlers: wsHandlers,
    onConnect:
      options.onWsConnect ??
      (async (ctx) => {
        const room = await repo.getRoom(ctx.roomCode);
        if (!room) {
          return;
        }
        if (room.status === 'lobby') {
          await lobbyService.handleConnect(ctx);
          return;
        }
        await gameSessionService.handleConnect(ctx);
      }),
    onDisconnect:
      options.onWsDisconnect ??
      (async (ctx) => {
        const room = await repo.getRoom(ctx.roomCode);
        if (!room) {
          return;
        }
        if (room.status === 'lobby') {
          await lobbyService.handleDisconnect(ctx);
          return;
        }
        await gameSessionService.handleDisconnect(ctx);
      }),
    helloTimeoutMs: options.wsHelloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS,
    maxPayloadBytes: wsMaxPayloadBytes,
  });
  registerStaticRoutes(app, config.staticDir);

  const shouldEnableCleanup =
    options.cleanupJob instanceof RoomCleanupJob
      ? true
      : options.cleanupJob ?? options.scheduler === undefined;

  const cleanupJob =
    options.cleanupJob instanceof RoomCleanupJob
      ? options.cleanupJob
      : shouldEnableCleanup
        ? new RoomCleanupJob({
            repo,
            scheduler,
            config,
            intervalMs: options.cleanupIntervalMs,
            emptyLobbyTtlMs: options.emptyLobbyTtlMs,
            onRoomDeleted: (roomCode: RoomCode) => {
              lobbyService.cancelRoomTimers(roomCode);
              chatService.cleanupRoom(roomCode);
              gameSessionService.cleanupRoom(roomCode);
              connections.closeRoom(roomCode, 1000, 'ROOM_EXPIRED');
            },
          })
        : undefined;
  cleanupJob?.start();

  app.addHook('onClose', async () => {
    cleanupJob?.stop();
    gameSessionService.dispose();
  });

  return app;
}

/** Convenience wrapper that loads default config and builds the server. */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig();
  return buildServer(config, options);
}
