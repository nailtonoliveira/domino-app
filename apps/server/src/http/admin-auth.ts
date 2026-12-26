import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ADMIN_ERROR_CODES,
  AdminLoginRequestSchema,
  AdminMeResponseSchema,
  AdminOkResponseSchema,
  MAX_ADMIN_BODY_BYTES,
  type AdminErrorCode,
} from '@domino/protocol';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ServerConfig } from '../config.js';
import { verifyPassword } from '../infra/crypto.js';
import type { ModeRepository } from '../infra/mode-repository.js';
import {
  PASSWORD_FAILURE_RATE_LIMIT,
  SlidingWindowRateLimiter,
  type Clock,
} from '../infra/rate-limiter.js';

export const ADMIN_COOKIE_NAME = 'admin_session';
export const ADMIN_CSRF_HEADER = 'x-admin-csrf';
export const ADMIN_LOGIN_RATE_LIMIT = PASSWORD_FAILURE_RATE_LIMIT;
export const DEFAULT_ADMIN_LOGIN_FAIL_DELAY_MS = 300;
export const ADMIN_MIN_RECOMMENDED_PASSWORD_LENGTH = 12;

const CSRF_TOKEN_BYTES = 24;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface AdminSession {
  csrf: string;
  exp: number;
}

export interface AdminAuthOptions {
  config: ServerConfig;
  modeRepository: ModeRepository;
  clock?: Clock;
  loginRateLimiter?: SlidingWindowRateLimiter;
  loginFailDelayMs?: number;
}

interface AdminAuthRuntime {
  enabled: boolean;
  sessionSecret: string;
  cookieSecure: boolean;
  clock: Clock;
}

const RUNTIME_SYMBOL = Symbol('domino.adminAuthRuntime');
const requestSessions = new WeakMap<FastifyRequest, AdminSession>();

interface FastifyWithAdminRuntime extends FastifyInstance {
  [RUNTIME_SYMBOL]?: AdminAuthRuntime;
}

function getRuntime(request: FastifyRequest): AdminAuthRuntime | undefined {
  return (request.server as FastifyWithAdminRuntime)[RUNTIME_SYMBOL];
}

function isAdminApiPath(rawUrl: string): boolean {
  const pathname = rawUrl.split('?')[0] ?? '/';
  return pathname === '/api/admin' || pathname.startsWith('/api/admin/');
}

/** Sends a standardized `/api/admin/*` JSON error response with `Cache-Control: no-store`. */
export function sendAdminError(
  reply: FastifyReply,
  statusCode: number,
  code: AdminErrorCode,
  message: string,
) {
  reply.header('Cache-Control', 'no-store');
  return reply.code(statusCode).send({
    error: {
      code,
      message,
    },
  });
}

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest();
  const digestB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

function signSessionToken(session: AdminSession, secret: string): string {
  const payload = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  return `${payload}.${signature}`;
}

function verifySessionToken(
  token: string,
  secret: string,
  now: number,
): AdminSession | null {
  const dotIndex = token.indexOf('.');
  if (dotIndex <= 0 || dotIndex === token.length - 1) {
    return null;
  }
  const payload = token.slice(0, dotIndex);
  const signature = token.slice(dotIndex + 1);
  if (signature.includes('.')) {
    return null;
  }

  const expectedSignature = createHmac('sha256', secret)
    .update(payload, 'utf8')
    .digest('base64url');
  if (signature.length !== expectedSignature.length) {
    return null;
  }
  const sigBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expectedSignature, 'utf8');
  if (!timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.csrf !== 'string' ||
    record.csrf.length === 0 ||
    typeof record.exp !== 'number' ||
    !Number.isFinite(record.exp)
  ) {
    return null;
  }

  if (now >= record.exp) {
    return null;
  }

  return {
    csrf: record.csrf,
    exp: record.exp,
  };
}

function extractCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    const rawKey = part.slice(0, eqIdx).trim();
    if (rawKey !== name) {
      continue;
    }
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawVal) {
      return null;
    }
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return null;
    }
  }

  return null;
}

function isSecureCookie(request: FastifyRequest, cookieSecure: boolean): boolean {
  return cookieSecure || request.protocol === 'https';
}

function serializeSessionCookie(
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${value}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/api/admin',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (maxAgeSeconds <= 0) {
    parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function verifyAdminCredentials(
  candidatePassword: string,
  config: ServerConfig,
): Promise<boolean> {
  if (config.adminPasswordHash !== undefined) {
    return verifyPassword(candidatePassword, config.adminPasswordHash);
  }
  if (config.adminPassword !== undefined) {
    return timingSafeEqualUtf8(candidatePassword, config.adminPassword);
  }
  return false;
}

function resolveSessionFromRequest(
  request: FastifyRequest,
  runtime: AdminAuthRuntime,
): AdminSession | null {
  const rawCookie = extractCookieValue(request.headers.cookie, ADMIN_COOKIE_NAME);
  if (!rawCookie) {
    return null;
  }
  return verifySessionToken(rawCookie, runtime.sessionSecret, runtime.clock());
}

/** Returns the verified `AdminSession` attached by `requireAdminSession`, if any. */
export function getAdminSession(request: FastifyRequest): AdminSession | undefined {
  return requestSessions.get(request);
}

/**
 * Fastify `preHandler` guard that enforces an active, valid signed admin session cookie.
 * Replies with `404 ADMIN_DISABLED` when admin is off or `401 UNAUTHORIZED` when unauthenticated.
 */
export async function requireAdminSession(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const runtime = getRuntime(request);
  if (!runtime || !runtime.enabled) {
    return sendAdminError(
      reply,
      404,
      ADMIN_ERROR_CODES.ADMIN_DISABLED,
      'Admin API is disabled.',
    );
  }

  const session = resolveSessionFromRequest(request, runtime);
  if (!session) {
    return sendAdminError(
      reply,
      401,
      ADMIN_ERROR_CODES.UNAUTHORIZED,
      'Admin authentication required.',
    );
  }

  requestSessions.set(request, session);
  return undefined;
}

/**
 * Fastify `preHandler` guard that enforces the `X-Admin-Csrf` header on mutating
 * requests (`POST`, `PUT`, `PATCH`, `DELETE`) against the authenticated session's CSRF token.
 */
export async function requireAdminCsrf(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  if (!MUTATING_METHODS.has(request.method)) {
    return undefined;
  }

  const runtime = getRuntime(request);
  if (!runtime || !runtime.enabled) {
    return sendAdminError(
      reply,
      404,
      ADMIN_ERROR_CODES.ADMIN_DISABLED,
      'Admin API is disabled.',
    );
  }

  const session = requestSessions.get(request) ?? resolveSessionFromRequest(request, runtime);
  if (!session) {
    return sendAdminError(
      reply,
      401,
      ADMIN_ERROR_CODES.UNAUTHORIZED,
      'Admin authentication required.',
    );
  }

  const headerValue = request.headers[ADMIN_CSRF_HEADER];
  const csrfHeader = typeof headerValue === 'string' ? headerValue : '';
  if (!csrfHeader || !timingSafeEqualUtf8(csrfHeader, session.csrf)) {
    return sendAdminError(
      reply,
      403,
      ADMIN_ERROR_CODES.CSRF_INVALID,
      'Invalid or missing CSRF token.',
    );
  }
  return undefined;
}

/**
 * Registers `/api/admin/*` security headers (`Cache-Control: no-store`), disabled-admin
 * 404 gate, and authentication routes (`POST /api/admin/login`, `GET /api/admin/me`,
 * `POST /api/admin/logout`).
 */
export function registerAdminAuthRoutes(
  app: FastifyInstance,
  options: AdminAuthOptions,
): void {
  const { config, modeRepository } = options;
  const clock = options.clock ?? Date.now;
  const loginFailDelayMs = options.loginFailDelayMs ?? DEFAULT_ADMIN_LOGIN_FAIL_DELAY_MS;
  const enabled =
    config.adminPassword !== undefined || config.adminPasswordHash !== undefined;

  const loginRateLimiter =
    options.loginRateLimiter ??
    new SlidingWindowRateLimiter({
      ...ADMIN_LOGIN_RATE_LIMIT,
      clock,
    });

  const runtime: AdminAuthRuntime = {
    enabled,
    sessionSecret: config.adminSessionSecret,
    cookieSecure: config.adminCookieSecure,
    clock,
  };

  (app as FastifyWithAdminRuntime)[RUNTIME_SYMBOL] = runtime;

  if (
    config.adminPassword !== undefined &&
    config.adminPassword.length < ADMIN_MIN_RECOMMENDED_PASSWORD_LENGTH
  ) {
    app.log.warn(
      `ADMIN_PASSWORD is shorter than ${ADMIN_MIN_RECOMMENDED_PASSWORD_LENGTH} characters; use a stronger password.`,
    );
  }

  app.addHook('onSend', async (request, reply, payload) => {
    if (isAdminApiPath(request.url)) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  app.addHook('onRequest', async (request, reply) => {
    if (isAdminApiPath(request.url) && !runtime.enabled) {
      return sendAdminError(
        reply,
        404,
        ADMIN_ERROR_CODES.ADMIN_DISABLED,
        'Admin API is disabled.',
      );
    }
  });

  void app.register(async (scoped) => {
    scoped.setErrorHandler((err, request, reply) => {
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

      request.log.error({ code: 'INTERNAL_ERROR' }, 'Unhandled error in admin auth routes');
      return reply.code(500).send({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      });
    });

    scoped.post(
      '/api/admin/login',
      { bodyLimit: MAX_ADMIN_BODY_BYTES },
      async (request, reply) => {
        const rateResult = loginRateLimiter.check(request.ip);
        if (!rateResult.allowed) {
          reply.header('Retry-After', String(rateResult.retryAfterSeconds));
          return sendAdminError(
            reply,
            429,
            ADMIN_ERROR_CODES.RATE_LIMITED,
            'Too many failed login attempts. Try again later.',
          );
        }

        const parsedBody = AdminLoginRequestSchema.safeParse(request.body);
        if (!parsedBody.success) {
          return sendAdminError(
            reply,
            400,
            ADMIN_ERROR_CODES.INVALID_INPUT,
            'Invalid login payload.',
          );
        }

        const valid = await verifyAdminCredentials(parsedBody.data.password, config);
        if (!valid) {
          loginRateLimiter.record(request.ip);
          await modeRepository.appendAudit({
            action: 'login-fail',
            targetModeId: null,
            targetVersion: null,
            details: null,
            actorIp: null,
            now: clock(),
          });
          if (loginFailDelayMs > 0) {
            await sleep(loginFailDelayMs);
          }
          return sendAdminError(
            reply,
            401,
            ADMIN_ERROR_CODES.UNAUTHORIZED,
            'Invalid admin credentials.',
          );
        }

        loginRateLimiter.reset(request.ip);
        const now = clock();
        const session: AdminSession = {
          csrf: randomBytes(CSRF_TOKEN_BYTES).toString('base64url'),
          exp: now + config.adminSessionTtlMs,
        };
        const signedCookie = signSessionToken(session, runtime.sessionSecret);
        const maxAgeSeconds = Math.max(1, Math.floor(config.adminSessionTtlMs / 1000));

        reply.header(
          'Set-Cookie',
          serializeSessionCookie(
            signedCookie,
            maxAgeSeconds,
            isSecureCookie(request, runtime.cookieSecure),
          ),
        );

        await modeRepository.appendAudit({
          action: 'login-ok',
          targetModeId: null,
          targetVersion: null,
          details: null,
          actorIp: null,
          now,
        });

        const responsePayload = AdminOkResponseSchema.parse({ ok: true });
        return reply.code(200).send(responsePayload);
      },
    );

    scoped.get('/api/admin/me', async (request, reply) => {
      const session = resolveSessionFromRequest(request, runtime);
      const payload = AdminMeResponseSchema.parse(
        session
          ? { authenticated: true, csrf: session.csrf }
          : { authenticated: false, csrf: null },
      );
      return reply.code(200).send(payload);
    });

    scoped.post(
      '/api/admin/logout',
      {
        bodyLimit: MAX_ADMIN_BODY_BYTES,
        preHandler: [requireAdminSession, requireAdminCsrf],
      },
      async (request, reply) => {
        reply.header(
          'Set-Cookie',
          serializeSessionCookie('', 0, isSecureCookie(request, runtime.cookieSecure)),
        );

        await modeRepository.appendAudit({
          action: 'logout',
          targetModeId: null,
          targetVersion: null,
          details: null,
          actorIp: null,
          now: clock(),
        });

        const payload = AdminOkResponseSchema.parse({ ok: true });
        return reply.code(200).send(payload);
      },
    );
  });
}
