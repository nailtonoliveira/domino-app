import { PassThrough } from 'node:stream';
import {
  ADMIN_ERROR_CODES,
  AdminMeResponseSchema,
  AdminOkResponseSchema,
  HttpErrorResponseSchema,
} from '@domino/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '../app.js';
import { DEFAULT_ADMIN_SESSION_TTL_MS, loadConfig } from '../config.js';
import { hashPassword } from '../infra/crypto.js';
import { InMemoryRepository } from '../infra/memory.js';
import { InMemoryModeRepository } from '../infra/mode-memory.js';
import { requireAdminCsrf, requireAdminSession } from './admin-auth.js';

function extractAdminCookiePair(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) {
    throw new Error('Expected Set-Cookie header to be present');
  }
  const semiIdx = raw.indexOf(';');
  return semiIdx === -1 ? raw : raw.slice(0, semiIdx);
}

describe('Admin authentication & security (/api/admin/*)', () => {
  const appsToClose: { close: () => Promise<void> }[] = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      const app = appsToClose.pop();
      if (app) {
        await app.close();
      }
    }
  });

  async function setupServer(options?: {
    env?: Record<string, string | undefined>;
    now?: () => number;
    loggerStream?: NodeJS.WritableStream;
    registerExtraRoutes?: boolean;
  }) {
    const modeRepository = new InMemoryModeRepository();
    const repo = new InMemoryRepository();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: options?.loggerStream ? 'info' : 'silent',
      ...options?.env,
    });

    const app = await buildServer(config, {
      logger: options?.loggerStream ? { level: 'info', stream: options.loggerStream } : false,
      repo,
      modeRepository,
      clock: options?.now ?? (() => 1_700_000_000_000),
      adminLoginFailDelayMs: 0,
    });

    if (options?.registerExtraRoutes) {
      app.get(
        '/api/admin/test-protected',
        { preHandler: [requireAdminSession, requireAdminCsrf] },
        async (_request, reply) => reply.code(200).send({ ok: true }),
      );
      app.post(
        '/api/admin/test-protected',
        { preHandler: [requireAdminSession, requireAdminCsrf] },
        async (_request, reply) => reply.code(200).send({ ok: true }),
      );
    }

    appsToClose.push(app);
    return { app, config, modeRepository };
  }

  describe('admin configuration loading', () => {
    it('disables admin when ADMIN_PASSWORD is missing or empty and generates ephemeral session secret', () => {
      const defaultCfg = loadConfig({});
      expect(defaultCfg.adminPassword).toBeUndefined();
      expect(defaultCfg.adminSessionSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(defaultCfg.adminSessionTtlMs).toBe(DEFAULT_ADMIN_SESSION_TTL_MS);
      expect(defaultCfg.adminCookieSecure).toBe(false);

      const blankCfg = loadConfig({ ADMIN_PASSWORD: '   ', ADMIN_SESSION_SECRET: '' });
      expect(blankCfg.adminPassword).toBeUndefined();
      expect(blankCfg.adminSessionSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(blankCfg.adminSessionSecret).not.toBe(defaultCfg.adminSessionSecret);
    });

    it('infers adminCookieSecure from NODE_ENV=production and honors explicit overrides', () => {
      expect(loadConfig({ NODE_ENV: 'production' }).adminCookieSecure).toBe(true);
      expect(
        loadConfig({ NODE_ENV: 'production', ADMIN_COOKIE_SECURE: 'false' }).adminCookieSecure,
      ).toBe(false);
      expect(loadConfig({ ADMIN_COOKIE_SECURE: 'true' }).adminCookieSecure).toBe(true);
      expect(loadConfig({ ADMIN_SESSION_TTL_MS: '60000' }).adminSessionTtlMs).toBe(60000);
      expect(() => loadConfig({ ADMIN_SESSION_TTL_MS: '0' })).toThrow(/ADMIN_SESSION_TTL_MS/);
      expect(() => loadConfig({ ADMIN_COOKIE_SECURE: 'invalid' })).toThrow(/ADMIN_COOKIE_SECURE/);
    });
  });

  it('returns 404 ADMIN_DISABLED with Cache-Control: no-store on all /api/admin/* routes when disabled', async () => {
    const { app } = await setupServer({ registerExtraRoutes: true });

    const requests = [
      { method: 'POST' as const, url: '/api/admin/login', payload: { password: 'any-password' } },
      { method: 'GET' as const, url: '/api/admin/me' },
      { method: 'POST' as const, url: '/api/admin/logout' },
      { method: 'GET' as const, url: '/api/admin/modes' },
      { method: 'GET' as const, url: '/api/admin/test-protected' },
    ];

    for (const req of requests) {
      const res = await app.inject(req);
      expect(res.statusCode).toBe(404);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = HttpErrorResponseSchema.parse(res.json());
      expect(body.error.code).toBe(ADMIN_ERROR_CODES.ADMIN_DISABLED);
    }
  });

  it('logs in with valid password, sets HttpOnly SameSite=Strict cookie, exposes CSRF on /me, and records audit without secrets', async () => {
    const adminPassword = 'super-strong-admin-password-123';
    const { app, modeRepository } = await setupServer({
      env: {
        ADMIN_PASSWORD: adminPassword,
        ADMIN_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      },
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: adminPassword },
    });

    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.headers['cache-control']).toBe('no-store');
    expect(AdminOkResponseSchema.parse(loginRes.json())).toEqual({ ok: true });

    const setCookie = loginRes.headers['set-cookie'];
    const rawCookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(rawCookieHeader).toBeDefined();
    expect(rawCookieHeader).toContain('admin_session=');
    expect(rawCookieHeader).toContain('HttpOnly');
    expect(rawCookieHeader).toContain('SameSite=Strict');
    expect(rawCookieHeader).toContain('Path=/api/admin');
    expect(rawCookieHeader).not.toContain('Secure');

    const cookiePair = extractAdminCookiePair(setCookie);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: { cookie: cookiePair },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.headers['cache-control']).toBe('no-store');
    const meBody = AdminMeResponseSchema.parse(meRes.json());
    expect(meBody.authenticated).toBe(true);
    expect(typeof meBody.csrf).toBe('string');
    expect(meBody.csrf!.length).toBeGreaterThanOrEqual(16);

    const audit = await modeRepository.listAudit();
    expect(audit).toHaveLength(1);
    expect(audit[0]!.action).toBe('login-ok');
    expect(audit[0]!.actorIp).toBeNull();
    expect(JSON.stringify(audit)).not.toContain(adminPassword);
    expect(JSON.stringify(audit)).not.toContain(cookiePair);
  });

  it('supports scrypt ADMIN_PASSWORD_HASH and sets Secure cookie when ADMIN_COOKIE_SECURE=true or X-Forwarded-Proto=https', async () => {
    const plain = 'hashed-admin-password-secure';
    const passwordHash = await hashPassword(plain);

    const { app: secureApp } = await setupServer({
      env: {
        ADMIN_PASSWORD_HASH: passwordHash,
        ADMIN_COOKIE_SECURE: 'true',
      },
    });

    const secureRes = await secureApp.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: plain },
    });
    expect(secureRes.statusCode).toBe(200);
    expect(String(secureRes.headers['set-cookie'])).toContain('Secure');

    const { app: proxyApp } = await setupServer({
      env: {
        ADMIN_PASSWORD: plain,
        TRUST_PROXY: 'true',
        ADMIN_COOKIE_SECURE: 'false',
      },
    });

    const proxyHttpsRes = await proxyApp.inject({
      method: 'POST',
      url: '/api/admin/login',
      headers: { 'x-forwarded-proto': 'https' },
      payload: { password: plain },
    });
    expect(proxyHttpsRes.statusCode).toBe(200);
    expect(String(proxyHttpsRes.headers['set-cookie'])).toContain('Secure');
  });

  it('rate-limits after 5 failed login attempts per IP with 429 RATE_LIMITED and Retry-After', async () => {
    let now = 1_700_000_000_000;
    const adminPassword = 'correct-admin-password-456';
    const { app, modeRepository } = await setupServer({
      env: { ADMIN_PASSWORD: adminPassword },
      now: () => now,
    });

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/login',
        remoteAddress: '10.0.0.10',
        payload: { password: `wrong-password-${attempt}` },
      });
      expect(res.statusCode).toBe(401);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(HttpErrorResponseSchema.parse(res.json()).error.code).toBe(
        ADMIN_ERROR_CODES.UNAUTHORIZED,
      );
    }

    const sixthRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      remoteAddress: '10.0.0.10',
      payload: { password: adminPassword },
    });
    expect(sixthRes.statusCode).toBe(429);
    expect(sixthRes.headers['cache-control']).toBe('no-store');
    expect(Number(sixthRes.headers['retry-after'])).toBeGreaterThan(0);
    expect(HttpErrorResponseSchema.parse(sixthRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.RATE_LIMITED,
    );

    // Different IP is unaffected.
    const otherIpRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      remoteAddress: '10.0.0.11',
      payload: { password: adminPassword },
    });
    expect(otherIpRes.statusCode).toBe(200);

    // Advancing clock past 10 minutes lifts rate limit for the blocked IP.
    now += 10 * 60_000 + 1;
    const recoveredRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      remoteAddress: '10.0.0.10',
      payload: { password: adminPassword },
    });
    expect(recoveredRes.statusCode).toBe(200);

    const audit = await modeRepository.listAudit();
    const failEntries = audit.filter((entry) => entry.action === 'login-fail');
    expect(failEntries).toHaveLength(5);
    expect(JSON.stringify(audit)).not.toContain('wrong-password');
    expect(JSON.stringify(audit)).not.toContain(adminPassword);
  });

  it('rejects missing, tampered, malformed, and expired session cookies with 401 UNAUTHORIZED', async () => {
    let now = 1_700_000_000_000;
    const { app } = await setupServer({
      env: {
        ADMIN_PASSWORD: 'valid-admin-password-789',
        ADMIN_SESSION_SECRET: 'secret-for-tamper-test',
        ADMIN_SESSION_TTL_MS: '60000',
      },
      now: () => now,
      registerExtraRoutes: true,
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: 'valid-admin-password-789' },
    });
    const validCookie = extractAdminCookiePair(loginRes.headers['set-cookie']);
    const [cookieName, cookieValue] = validCookie.split('=');
    const [payloadPart, sigPart] = cookieValue!.split('.');

    // Tamper signature
    const tamperedSig = `${sigPart!.slice(0, -1)}${sigPart!.endsWith('a') ? 'b' : 'a'}`;
    const tamperedCookie = `${cookieName}=${payloadPart}.${tamperedSig}`;

    // Tamper payload
    const forgedPayload = Buffer.from(
      JSON.stringify({ csrf: 'forged-csrf', exp: now + 999_999 }),
      'utf8',
    ).toString('base64url');
    const forgedCookie = `${cookieName}=${forgedPayload}.${sigPart}`;

    for (const badCookie of [undefined, 'admin_session=malformed', tamperedCookie, forgedCookie]) {
      const meRes = await app.inject({
        method: 'GET',
        url: '/api/admin/me',
        headers: badCookie ? { cookie: badCookie } : undefined,
      });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.headers['cache-control']).toBe('no-store');
      expect(AdminMeResponseSchema.parse(meRes.json())).toEqual({
        authenticated: false,
        csrf: null,
      });

      const protectedRes = await app.inject({
        method: 'GET',
        url: '/api/admin/test-protected',
        headers: badCookie ? { cookie: badCookie } : undefined,
      });
      expect(protectedRes.statusCode).toBe(401);
      expect(protectedRes.headers['cache-control']).toBe('no-store');
      expect(HttpErrorResponseSchema.parse(protectedRes.json()).error.code).toBe(
        ADMIN_ERROR_CODES.UNAUTHORIZED,
      );
    }

    // Valid before expiration
    const okBeforeExpiry = await app.inject({
      method: 'GET',
      url: '/api/admin/test-protected',
      headers: { cookie: validCookie },
    });
    expect(okBeforeExpiry.statusCode).toBe(200);

    // Advance past TTL -> 401 UNAUTHORIZED
    now += 60_000;
    const expiredProtected = await app.inject({
      method: 'GET',
      url: '/api/admin/test-protected',
      headers: { cookie: validCookie },
    });
    expect(expiredProtected.statusCode).toBe(401);
    expect(expiredProtected.headers['cache-control']).toBe('no-store');
    expect(HttpErrorResponseSchema.parse(expiredProtected.json()).error.code).toBe(
      ADMIN_ERROR_CODES.UNAUTHORIZED,
    );

    const expiredMe = await app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: { cookie: validCookie },
    });
    expect(AdminMeResponseSchema.parse(expiredMe.json())).toEqual({
      authenticated: false,
      csrf: null,
    });
  });

  it('enforces X-Admin-Csrf on mutating admin routes with 403 CSRF_INVALID and allows valid logout', async () => {
    const { app, modeRepository } = await setupServer({
      env: { ADMIN_PASSWORD: 'csrf-test-admin-password' },
      registerExtraRoutes: true,
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: 'csrf-test-admin-password' },
    });
    const cookie = extractAdminCookiePair(loginRes.headers['set-cookie']);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: { cookie },
    });
    const { csrf } = AdminMeResponseSchema.parse(meRes.json());
    expect(csrf).toBeTruthy();

    // Missing CSRF header -> 403 CSRF_INVALID
    const missingCsrfLogout = await app.inject({
      method: 'POST',
      url: '/api/admin/logout',
      headers: { cookie },
    });
    expect(missingCsrfLogout.statusCode).toBe(403);
    expect(missingCsrfLogout.headers['cache-control']).toBe('no-store');
    expect(HttpErrorResponseSchema.parse(missingCsrfLogout.json()).error.code).toBe(
      ADMIN_ERROR_CODES.CSRF_INVALID,
    );

    // Wrong CSRF header on protected write route -> 403 CSRF_INVALID
    const wrongCsrfPost = await app.inject({
      method: 'POST',
      url: '/api/admin/test-protected',
      headers: { cookie, 'x-admin-csrf': 'wrong-csrf-token' },
    });
    expect(wrongCsrfPost.statusCode).toBe(403);
    expect(wrongCsrfPost.headers['cache-control']).toBe('no-store');
    expect(HttpErrorResponseSchema.parse(wrongCsrfPost.json()).error.code).toBe(
      ADMIN_ERROR_CODES.CSRF_INVALID,
    );

    // Valid CSRF header on protected write route -> 200
    const validCsrfPost = await app.inject({
      method: 'POST',
      url: '/api/admin/test-protected',
      headers: { cookie, 'x-admin-csrf': csrf! },
    });
    expect(validCsrfPost.statusCode).toBe(200);

    // Valid CSRF header on logout -> 200, clears cookie, records logout audit
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/admin/logout',
      headers: { cookie, 'x-admin-csrf': csrf! },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(logoutRes.headers['cache-control']).toBe('no-store');
    expect(AdminOkResponseSchema.parse(logoutRes.json())).toEqual({ ok: true });
    expect(String(logoutRes.headers['set-cookie'])).toContain('Max-Age=0');

    const audit = await modeRepository.listAudit();
    expect(audit.map((a) => a.action)).toContain('logout');
  });

  it('never leaks admin password, session secret, CSRF header, or session cookies into structured logs', async () => {
    const chunks: string[] = [];
    const stream = new PassThrough();
    stream.on('data', (chunk: Buffer) => {
      chunks.push(chunk.toString('utf8'));
    });

    const adminPassword = 'super-secret-never-logged-pw';
    const sessionSecret = 'super-secret-hmac-signing-key-999';
    const wrongPassword = 'wrong-guess-never-logged';

    const { app } = await setupServer({
      env: {
        ADMIN_PASSWORD: adminPassword,
        ADMIN_SESSION_SECRET: sessionSecret,
      },
      loggerStream: stream,
    });

    await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: wrongPassword },
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: adminPassword },
    });
    const cookie = extractAdminCookiePair(loginRes.headers['set-cookie']);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: { cookie },
    });
    const { csrf } = AdminMeResponseSchema.parse(meRes.json());

    await app.inject({
      method: 'POST',
      url: '/api/admin/logout',
      headers: { cookie, 'x-admin-csrf': csrf! },
    });

    app.log.info(
      {
        adminPassword,
        adminSessionSecret: sessionSecret,
        csrf,
        cookie,
      },
      'explicit secret redaction check',
    );

    const logOutput = chunks.join('');
    expect(logOutput).not.toContain(adminPassword);
    expect(logOutput).not.toContain(wrongPassword);
    expect(logOutput).not.toContain(sessionSecret);
    expect(logOutput).not.toContain(cookie);
    expect(logOutput).not.toContain(csrf!);
  });
});
