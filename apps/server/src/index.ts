export { buildApp, buildServer, LOG_REDACT_PATHS, type BuildAppOptions, type BuildServerOptions } from './app.js';
export { loadConfig, VALID_LOG_LEVELS, type LogLevel, type ServerConfig } from './config.js';
export { AppError } from './domain/errors.js';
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
export { InMemoryRepository, RoomCodeExistsError } from './infra/memory.js';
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
