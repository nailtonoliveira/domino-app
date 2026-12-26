import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const VALID_LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;

export type LogLevel = (typeof VALID_LOG_LEVELS)[number];

export interface ServerConfig {
  port: number;
  host: string;
  dbPath: string;
  allowedOrigins: string[];
  reconnectGraceSeconds: number;
  hostMigrateSeconds: number;
  roomRetentionHours: number;
  logLevel: LogLevel;
  trustProxy: boolean;
  staticDir: string;
  adminPassword: string | undefined;
  adminPasswordHash: string | undefined;
  adminSessionSecret: string;
  adminSessionTtlMs: number;
  adminCookieSecure: boolean;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultStaticDir = path.resolve(currentDir, '../../web/dist');

function parseIntegerInRange(
  raw: string | undefined,
  name: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name}: "${raw}" must be an integer`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${name}: "${raw}" must be between ${min} and ${max}`);
  }
  return parsed;
}

function parsePositiveNumber(
  raw: string | undefined,
  name: string,
  defaultValue: number,
): number {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name}: "${raw}" must be a positive number`);
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, name: string, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new Error(`Invalid ${name}: "${raw}" must be a boolean (true/false/1/0)`);
}

function parseLogLevel(raw: string | undefined): LogLevel {
  if (raw === undefined || raw.trim() === '') {
    return 'info';
  }
  const normalized = raw.trim().toLowerCase();
  if ((VALID_LOG_LEVELS as readonly string[]).includes(normalized)) {
    return normalized as LogLevel;
  }
  throw new Error(
    `Invalid LOG_LEVEL: "${raw}" must be one of ${VALID_LOG_LEVELS.join(', ')}`,
  );
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') {
    return [];
  }
  const origins: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid ALLOWED_ORIGINS entry: "${trimmed}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Invalid ALLOWED_ORIGINS protocol for "${trimmed}"`);
    }
    origins.push(parsed.origin);
  }
  return origins;
}

/** Loads and validates server configuration from environment variables. */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const port = parseIntegerInRange(env.PORT, 'PORT', 3000, 1, 65535);
  const host = env.HOST !== undefined && env.HOST.trim() !== '' ? env.HOST.trim() : '0.0.0.0';
  const dbPath = env.DB_PATH === undefined ? './data/domino.sqlite' : env.DB_PATH.trim();
  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const reconnectGraceSeconds = parseIntegerInRange(
    env.RECONNECT_GRACE_SECONDS,
    'RECONNECT_GRACE_SECONDS',
    60,
    1,
    86400,
  );
  const hostMigrateSeconds = parseIntegerInRange(
    env.HOST_MIGRATE_SECONDS,
    'HOST_MIGRATE_SECONDS',
    15,
    1,
    86400,
  );
  const roomRetentionHours = parsePositiveNumber(
    env.ROOM_RETENTION_HOURS,
    'ROOM_RETENTION_HOURS',
    24,
  );
  const logLevel = parseLogLevel(env.LOG_LEVEL);
  const trustProxy = parseBoolean(env.TRUST_PROXY, 'TRUST_PROXY', false);
  const staticDir =
    env.STATIC_DIR !== undefined && env.STATIC_DIR.trim() !== ''
      ? path.resolve(env.STATIC_DIR.trim())
      : defaultStaticDir;
  const adminPassword =
    env.ADMIN_PASSWORD !== undefined && env.ADMIN_PASSWORD.trim() !== ''
      ? env.ADMIN_PASSWORD
      : undefined;
  const adminPasswordHash =
    env.ADMIN_PASSWORD_HASH !== undefined && env.ADMIN_PASSWORD_HASH.trim() !== ''
      ? env.ADMIN_PASSWORD_HASH.trim()
      : undefined;
  const adminSessionSecret =
    env.ADMIN_SESSION_SECRET !== undefined && env.ADMIN_SESSION_SECRET.trim() !== ''
      ? env.ADMIN_SESSION_SECRET
      : randomBytes(32).toString('hex');
  const adminSessionTtlMs = parseIntegerInRange(
    env.ADMIN_SESSION_TTL_MS,
    'ADMIN_SESSION_TTL_MS',
    DEFAULT_ADMIN_SESSION_TTL_MS,
    1,
    MAX_ADMIN_SESSION_TTL_MS,
  );
  const adminCookieSecure = parseBoolean(
    env.ADMIN_COOKIE_SECURE,
    'ADMIN_COOKIE_SECURE',
    env.NODE_ENV === 'production',
  );

  return {
    port,
    host,
    dbPath,
    allowedOrigins,
    reconnectGraceSeconds,
    hostMigrateSeconds,
    roomRetentionHours,
    logLevel,
    trustProxy,
    staticDir,
    adminPassword,
    adminPasswordHash,
    adminSessionSecret,
    adminSessionTtlMs,
    adminCookieSecure,
  };
}
