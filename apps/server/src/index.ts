export { buildApp, buildServer, LOG_REDACT_PATHS, type BuildAppOptions, type BuildServerOptions } from './app.js';
export { loadConfig, VALID_LOG_LEVELS, type LogLevel, type ServerConfig } from './config.js';
export {
  CHAT_RATE_LIMIT,
  ChatService,
  sanitizeChatText,
  type ChatServiceOptions,
} from './domain/chat-service.js';
export { AppError } from './domain/errors.js';
export { GameSessionService, type GameSessionServiceOptions } from './domain/game-session.js';
export { LobbyService, type LobbyServiceOptions } from './domain/lobby-service.js';
export { RoomService, type RoomServiceOptions } from './domain/room-service.js';
export {
  registerHealthRoutes,
  type HealthMetricsProvider,
  type HealthStatusResponse,
} from './http/health.js';
export { registerRoomRoutes } from './http/rooms.js';
export { CONTENT_SECURITY_POLICY, registerSecurityHeaders } from './http/security.js';
export { registerStaticRoutes } from './http/static.js';
export {
  generateRoomCode,
  generateToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from './infra/crypto.js';
export {
  DEFAULT_CLEANUP_INTERVAL_MS,
  DEFAULT_EMPTY_LOBBY_TTL_MS,
  RoomCleanupJob,
  type RoomCleanupJobOptions,
} from './infra/cleanup.js';
export { InMemoryRepository, RoomCodeExistsError } from './infra/memory.js';
export { SqliteRepository } from './infra/sqlite.js';
export { getLanUrls } from './infra/network.js';
export {
  CREATE_ROOM_RATE_LIMIT,
  JOIN_ROOM_RATE_LIMIT,
  PASSWORD_FAILURE_RATE_LIMIT,
  SlidingWindowRateLimiter,
  type Clock,
  type RateLimitResult,
  type RateLimiterOptions,
} from './infra/rate-limiter.js';
export type {
  AddPlayerAtomicResult,
  AddPlayerInput,
  ChatMessageRecord,
  CreateRoomInput,
  GameSnapshotRecord,
  PlayerRecord,
  Repository,
  RoomRecord,
  UpdatePlayerPatch,
  UpdateRoomPatch,
} from './infra/repository.js';
export {
  FakeScheduler,
  RealScheduler,
  type Scheduler,
  type TimerHandle,
} from './infra/scheduler.js';
export {
  ConnectionRegistry,
  WS_READY_STATE_CONNECTING,
  WS_READY_STATE_OPEN,
  type ClientConnection,
  type WebSocketLike,
} from './ws/connection-registry.js';
export {
  DEFAULT_HELLO_TIMEOUT_MS,
  DEFAULT_MAX_PAYLOAD_BYTES,
  isOriginAllowed,
  registerWsGateway,
  WS_ACTION_RATE_LIMIT,
  WS_CLOSE_CODES,
  WS_FLOOD_RATE_LIMIT,
  WsActionError,
  type ActionMessageType,
  type AuthenticatedContext,
  type MessageForType,
  type WsGatewayOptions,
  type WsMessageHandler,
  type WsMessageHandlers,
} from './ws/gateway.js';
