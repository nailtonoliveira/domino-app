import {
  ADMIN_ERROR_CODES,
  AdminArchiveResponseSchema,
  AdminAuditResponseSchema,
  AdminListModesResponseSchema,
  AdminMeResponseSchema,
  AdminModeDetailResponseSchema,
  AdminModeVersionDetailResponseSchema,
  AdminValidationResponseSchema,
  HttpErrorResponseSchema,
  ListModesResponseSchema,
  MAX_ADMIN_BODY_BYTES,
  MAX_RULESET_BYTES,
} from '@domino/protocol';
import { describeRuleSet, getPresetRuleSet } from '@domino/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '../app.js';
import { loadConfig } from '../config.js';
import { InMemoryRepository } from '../infra/memory.js';
import { InMemoryModeRepository } from '../infra/mode-memory.js';
import type { ModeRepository } from '../infra/mode-repository.js';
import { SqliteModeRepository } from '../infra/mode-sqlite.js';
import { SqliteRepository } from '../infra/sqlite.js';

const ADMIN_PASSWORD = 'super-secret-admin-password-2026';

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) {
    throw new Error('Expected Set-Cookie header to be present');
  }
  const semiIdx = raw.indexOf(';');
  return semiIdx === -1 ? raw : raw.slice(0, semiIdx);
}

describe('Admin mode CRUD routes (/api/admin/modes*, /api/admin/audit)', () => {
  const resourcesToClose: { close: () => Promise<void> | void }[] = [];

  afterEach(async () => {
    while (resourcesToClose.length > 0) {
      const resource = resourcesToClose.pop();
      if (resource) {
        await resource.close();
      }
    }
  });

  async function setupServer(options?: {
    adminEnabled?: boolean;
    useSqlite?: boolean;
  }) {
    let now = 1_700_000_000_000;
    const tick = () => {
      now += 1000;
      return now;
    };

    const sqliteRepo = options?.useSqlite ? new SqliteRepository(':memory:') : null;
    if (sqliteRepo) {
      resourcesToClose.push(sqliteRepo);
    }

    const modeRepository: ModeRepository = sqliteRepo
      ? new SqliteModeRepository(sqliteRepo)
      : new InMemoryModeRepository();

    const repo = sqliteRepo ?? new InMemoryRepository();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: 'silent',
      ...(options?.adminEnabled === false
        ? {}
        : {
            ADMIN_PASSWORD,
            ADMIN_SESSION_SECRET: 'admin-modes-test-session-secret-1234',
          }),
    });

    const app = await buildServer(config, {
      logger: false,
      repo,
      modeRepository,
      clock: tick,
      adminLoginFailDelayMs: 0,
    });
    resourcesToClose.push(app);

    return { app, modeRepository, advanceClock: () => tick() };
  }

  async function loginAsAdmin(app: Awaited<ReturnType<typeof buildServer>>) {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: ADMIN_PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = extractCookiePair(loginRes.headers['set-cookie']);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: { cookie },
    });
    expect(meRes.statusCode).toBe(200);
    const meBody = AdminMeResponseSchema.parse(meRes.json());
    expect(meBody.authenticated).toBe(true);
    expect(meBody.csrf).toBeTruthy();

    return { cookie, csrf: meBody.csrf! };
  }

  it('enforces 404 ADMIN_DISABLED, 401 UNAUTHORIZED, 403 CSRF_INVALID, and Cache-Control: no-store on all routes', async () => {
    const { app: disabledApp } = await setupServer({ adminEnabled: false });

    const allEndpoints = [
      { method: 'GET' as const, url: '/api/admin/modes' },
      { method: 'POST' as const, url: '/api/admin/modes', payload: { id: 'm1', name: 'M1', description: 'D' } },
      { method: 'GET' as const, url: '/api/admin/modes/cinco-pontos-mvp' },
      { method: 'GET' as const, url: '/api/admin/modes/cinco-pontos-mvp/versions/1' },
      { method: 'PUT' as const, url: '/api/admin/modes/cinco-pontos-mvp/draft', payload: { ruleSet: getPresetRuleSet('cinco-pontos-mvp') } },
      { method: 'POST' as const, url: '/api/admin/modes/cinco-pontos-mvp/restore', payload: { version: 1 } },
      { method: 'POST' as const, url: '/api/admin/modes/cinco-pontos-mvp/archive' },
      { method: 'POST' as const, url: '/api/admin/modes/cinco-pontos-mvp/unarchive' },
      { method: 'GET' as const, url: '/api/admin/audit' },
    ];

    for (const req of allEndpoints) {
      const res = await disabledApp.inject(req);
      expect(res.statusCode).toBe(404);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(HttpErrorResponseSchema.parse(res.json()).error.code).toBe(
        ADMIN_ERROR_CODES.ADMIN_DISABLED,
      );
    }

    const { app } = await setupServer();

    for (const req of allEndpoints) {
      const unauthRes = await app.inject(req);
      expect(unauthRes.statusCode).toBe(401);
      expect(unauthRes.headers['cache-control']).toBe('no-store');
      expect(HttpErrorResponseSchema.parse(unauthRes.json()).error.code).toBe(
        ADMIN_ERROR_CODES.UNAUTHORIZED,
      );

      const badCookieRes = await app.inject({
        ...req,
        headers: { cookie: 'admin_session=invalid.signature' },
      });
      expect(badCookieRes.statusCode).toBe(401);
      expect(badCookieRes.headers['cache-control']).toBe('no-store');
    }

    const { cookie, csrf } = await loginAsAdmin(app);
    const mutatingEndpoints = allEndpoints.filter((r) => r.method !== 'GET');

    for (const req of mutatingEndpoints) {
      const noCsrfRes = await app.inject({
        ...req,
        headers: { cookie },
      });
      expect(noCsrfRes.statusCode).toBe(403);
      expect(noCsrfRes.headers['cache-control']).toBe('no-store');
      expect(HttpErrorResponseSchema.parse(noCsrfRes.json()).error.code).toBe(
        ADMIN_ERROR_CODES.CSRF_INVALID,
      );

      const wrongCsrfRes = await app.inject({
        ...req,
        headers: { cookie, 'x-admin-csrf': `${csrf}-wrong` },
      });
      expect(wrongCsrfRes.statusCode).toBe(403);
      expect(wrongCsrfRes.headers['cache-control']).toBe('no-store');
      expect(HttpErrorResponseSchema.parse(wrongCsrfRes.json()).error.code).toBe(
        ADMIN_ERROR_CODES.CSRF_INVALID,
      );
    }
  });

  it('lists all modes (active, draft-only, archived) in admin while public GET /api/modes hides draft-only and archived', async () => {
    const { app, modeRepository } = await setupServer();
    const { cookie, csrf } = await loginAsAdmin(app);

    const createDraftOnlyRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'draft-only-mode',
        name: 'Draft Only',
        description: 'Ainda sem publicação',
      },
    });
    expect(createDraftOnlyRes.statusCode).toBe(201);

    await modeRepository.setModeStatus('cinco-pontos-mvp', 'archived', 1_700_000_050_000);

    const adminListRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes',
      headers: { cookie },
    });
    expect(adminListRes.statusCode).toBe(200);
    expect(adminListRes.headers['cache-control']).toBe('no-store');
    const adminList = AdminListModesResponseSchema.parse(adminListRes.json());
    expect(adminList.modes.map((m) => m.id)).toEqual([
      'cinco-pontos-familia',
      'cinco-pontos-mvp',
      'draft-only-mode',
    ]);

    const mvp = adminList.modes.find((m) => m.id === 'cinco-pontos-mvp')!;
    expect(mvp.status).toBe('archived');
    expect(mvp.publishedVersion).toBe(1);
    expect(mvp.hasDraft).toBe(false);

    const draftOnly = adminList.modes.find((m) => m.id === 'draft-only-mode')!;
    expect(draftOnly.status).toBe('active');
    expect(draftOnly.publishedVersion).toBeNull();
    expect(draftOnly.hasDraft).toBe(true);

    const publicListRes = await app.inject({ method: 'GET', url: '/api/modes' });
    expect(publicListRes.statusCode).toBe(200);
    const publicList = ListModesResponseSchema.parse(publicListRes.json());
    expect(publicList.modes.map((m) => m.id)).toEqual(['cinco-pontos-familia']);
  });

  it('creates new modes and clones from existing modes, rejecting duplicate slugs and missing clone sources', async () => {
    const { app } = await setupServer();
    const { cookie, csrf } = await loginAsAdmin(app);

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'meu-modo-novo',
        name: 'Meu Modo Novo',
        description: 'Modo criado do zero',
      },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.headers['cache-control']).toBe('no-store');
    const created = AdminModeDetailResponseSchema.parse(createRes.json());
    expect(created.mode.id).toBe('meu-modo-novo');
    expect(created.mode.publishedVersion).toBeNull();
    expect(created.mode.hasDraft).toBe(true);
    expect(created.mode.isSeed).toBe(false);
    expect(created.versions).toHaveLength(1);
    expect(created.versions[0]!.version).toBe(1);
    expect(created.versions[0]!.state).toBe('draft');

    const cloneRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'familia-custom',
        name: 'Família Custom',
        description: 'Clonado da família',
        cloneFrom: { modeId: 'cinco-pontos-familia', version: 1 },
      },
    });
    expect(cloneRes.statusCode).toBe(201);
    const cloned = AdminModeDetailResponseSchema.parse(cloneRes.json());
    expect(cloned.mode.id).toBe('familia-custom');
    expect(cloned.mode.publishedVersion).toBeNull();
    expect(cloned.mode.hasDraft).toBe(true);
    expect(cloned.versions).toHaveLength(1);
    expect(cloned.versions[0]!.state).toBe('draft');

    const clonedVerRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/familia-custom/versions/1',
      headers: { cookie },
    });
    expect(clonedVerRes.statusCode).toBe(200);
    const clonedVer = AdminModeVersionDetailResponseSchema.parse(clonedVerRes.json());
    expect(clonedVer.ruleSet).toEqual(getPresetRuleSet('cinco-pontos-familia'));

    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'familia-custom',
        name: 'Duplicado',
        description: 'Erro esperado',
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(HttpErrorResponseSchema.parse(dupRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.INVALID_INPUT,
    );

    const missingCloneModeRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'clone-inexistente',
        name: 'Clone Falho',
        description: 'Origem não existe',
        cloneFrom: { modeId: 'nao-existe', version: 1 },
      },
    });
    expect(missingCloneModeRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(missingCloneModeRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.MODE_NOT_FOUND,
    );

    const missingCloneVersionRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'clone-versao-inexistente',
        name: 'Clone Falho',
        description: 'Versão não existe',
        cloneFrom: { modeId: 'cinco-pontos-familia', version: 99 },
      },
    });
    expect(missingCloneVersionRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(missingCloneVersionRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.MODE_NOT_FOUND,
    );
  });

  it('returns mode detail and version detail and rejects invalid params or missing targets', async () => {
    const { app } = await setupServer();
    const { cookie } = await loginAsAdmin(app);

    const detailRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-familia',
      headers: { cookie },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = AdminModeDetailResponseSchema.parse(detailRes.json());
    expect(detail.mode.id).toBe('cinco-pontos-familia');
    expect(detail.versions).toHaveLength(1);
    expect(detail.versions[0]!.state).toBe('published');

    const verRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-familia/versions/1',
      headers: { cookie },
    });
    expect(verRes.statusCode).toBe(200);
    const verDetail = AdminModeVersionDetailResponseSchema.parse(verRes.json());
    expect(verDetail.modeId).toBe('cinco-pontos-familia');
    expect(verDetail.version).toBe(1);
    expect(verDetail.state).toBe('published');
    expect(verDetail.ruleSet).toEqual(getPresetRuleSet('cinco-pontos-familia'));

    const invalidIdRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/INVALID_ID',
      headers: { cookie },
    });
    expect(invalidIdRes.statusCode).toBe(400);
    expect(HttpErrorResponseSchema.parse(invalidIdRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.INVALID_INPUT,
    );

    const invalidVersionRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-familia/versions/0',
      headers: { cookie },
    });
    expect(invalidVersionRes.statusCode).toBe(400);
    expect(HttpErrorResponseSchema.parse(invalidVersionRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.INVALID_INPUT,
    );

    const missingModeRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/modo-inexistente',
      headers: { cookie },
    });
    expect(missingModeRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(missingModeRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.MODE_NOT_FOUND,
    );

    const missingVersionRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-familia/versions/2',
      headers: { cookie },
    });
    expect(missingVersionRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(missingVersionRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.MODE_NOT_FOUND,
    );
  });

  it('PUT /api/admin/modes/:id/draft enforces single draft per mode, regenerates summary, leaves published untouched, and validates limits', async () => {
    const { app } = await setupServer();
    const { cookie, csrf } = await loginAsAdmin(app);

    const v1BeforeRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-mvp/versions/1',
      headers: { cookie },
    });
    const v1Before = AdminModeVersionDetailResponseSchema.parse(v1BeforeRes.json());

    const draftRuleSet1 = structuredClone(getPresetRuleSet('cinco-pontos-mvp'));
    draftRuleSet1.match.targetPoints = 150;

    const put1Res = await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/cinco-pontos-mvp/draft',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        ruleSet: draftRuleSet1,
        name: 'MVP Editado',
        description: 'Nova descrição em rascunho',
      },
    });
    expect(put1Res.statusCode).toBe(200);
    const put1Body = AdminValidationResponseSchema.parse(put1Res.json());
    expect(put1Body.ok).toBe(true);
    expect(put1Body.errors).toEqual([]);
    expect(put1Body.summary).toEqual(describeRuleSet(draftRuleSet1));

    const draftRuleSet2 = structuredClone(draftRuleSet1);
    draftRuleSet2.match.targetPoints = 200;

    const put2Res = await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/cinco-pontos-mvp/draft',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { ruleSet: draftRuleSet2 },
    });
    expect(put2Res.statusCode).toBe(200);
    const put2Body = AdminValidationResponseSchema.parse(put2Res.json());
    expect(put2Body.summary).toEqual(describeRuleSet(draftRuleSet2));

    // Still only 1 draft (v2) alongside immutable published v1
    const modeDetailRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-mvp',
      headers: { cookie },
    });
    const modeDetail = AdminModeDetailResponseSchema.parse(modeDetailRes.json());
    expect(modeDetail.mode.name).toBe('MVP Editado');
    expect(modeDetail.mode.description).toBe('Nova descrição em rascunho');
    expect(modeDetail.mode.hasDraft).toBe(true);
    expect(modeDetail.mode.publishedVersion).toBe(1);
    expect(modeDetail.versions.map((v) => ({ version: v.version, state: v.state }))).toEqual([
      { version: 1, state: 'published' },
      { version: 2, state: 'draft' },
    ]);

    const v1AfterRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-mvp/versions/1',
      headers: { cookie },
    });
    expect(AdminModeVersionDetailResponseSchema.parse(v1AfterRes.json())).toEqual(v1Before);

    // Invalid RuleSet returns 422 without mutating mode metadata or draft
    const invalidRuleSet = structuredClone(draftRuleSet2) as unknown as Record<string, unknown>;
    (invalidRuleSet.match as Record<string, unknown>).targetPoints = 99999;

    const invalidPutRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/cinco-pontos-mvp/draft',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        ruleSet: invalidRuleSet,
        name: 'Não Deve Aplicar',
      },
    });
    expect(invalidPutRes.statusCode).toBe(422);
    const invalidBody = AdminValidationResponseSchema.parse(invalidPutRes.json());
    expect(invalidBody.ok).toBe(false);
    expect(invalidBody.errors.length).toBeGreaterThan(0);
    expect(invalidBody.summary).toEqual([]);

    const afterInvalidRes = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-mvp',
      headers: { cookie },
    });
    expect(AdminModeDetailResponseSchema.parse(afterInvalidRes.json()).mode.name).toBe(
      'MVP Editado',
    );

    // RuleSet > 16 KB (with total body < 32 KB) returns 422 RULESET_TOO_LARGE
    const oversizedRuleSet = structuredClone(draftRuleSet2) as unknown as Record<string, unknown>;
    oversizedRuleSet.extraPadding = 'x'.repeat(MAX_RULESET_BYTES + 100);
    const oversizedRsPayload = JSON.stringify({ ruleSet: oversizedRuleSet });
    expect(Buffer.byteLength(oversizedRsPayload, 'utf8')).toBeLessThan(MAX_ADMIN_BODY_BYTES);

    const largeRsRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/cinco-pontos-mvp/draft',
      headers: {
        cookie,
        'x-admin-csrf': csrf,
        'content-type': 'application/json',
      },
      payload: oversizedRsPayload,
    });
    expect(largeRsRes.statusCode).toBe(422);
    const largeRsBody = AdminValidationResponseSchema.parse(largeRsRes.json());
    expect(largeRsBody.ok).toBe(false);
    expect(largeRsBody.errors[0]?.code).toBe('RULESET_TOO_LARGE');

    // Body > 32 KB returns 413 INVALID_INPUT
    const oversizedBodyRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/cinco-pontos-mvp/draft',
      headers: {
        cookie,
        'x-admin-csrf': csrf,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({
        ruleSet: draftRuleSet2,
        description: 'y'.repeat(MAX_ADMIN_BODY_BYTES + 500),
      }),
    });
    expect(oversizedBodyRes.statusCode).toBe(413);
    expect(HttpErrorResponseSchema.parse(oversizedBodyRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.INVALID_INPUT,
    );
  });

  it('POST /api/admin/modes/:id/restore creates or overwrites draft from published version while preserving published version', async () => {
    const { app } = await setupServer();
    const { cookie, csrf } = await loginAsAdmin(app);

    const originalV1 = getPresetRuleSet('cinco-pontos-familia');

    // Restore when no draft exists creates v2 draft
    const restore1Res = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-familia/restore',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { version: 1 },
    });
    expect(restore1Res.statusCode).toBe(200);
    const restored1 = AdminModeVersionDetailResponseSchema.parse(restore1Res.json());
    expect(restored1.version).toBe(2);
    expect(restored1.state).toBe('draft');
    expect(restored1.ruleSet).toEqual(originalV1);

    // Edit draft v2 to diverge from v1
    const modifiedRuleSet = structuredClone(originalV1);
    modifiedRuleSet.match.targetPoints = 300;
    const editRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/cinco-pontos-familia/draft',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { ruleSet: modifiedRuleSet },
    });
    expect(editRes.statusCode).toBe(200);

    // Restore again overwrites v2 draft back to v1
    const restore2Res = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-familia/restore',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { version: 1 },
    });
    expect(restore2Res.statusCode).toBe(200);
    const restored2 = AdminModeVersionDetailResponseSchema.parse(restore2Res.json());
    expect(restored2.version).toBe(2);
    expect(restored2.state).toBe('draft');
    expect(restored2.ruleSet).toEqual(originalV1);

    // Published v1 remains intact
    const v1Res = await app.inject({
      method: 'GET',
      url: '/api/admin/modes/cinco-pontos-familia/versions/1',
      headers: { cookie },
    });
    const v1 = AdminModeVersionDetailResponseSchema.parse(v1Res.json());
    expect(v1.state).toBe('published');
    expect(v1.ruleSet).toEqual(originalV1);

    const missingVersionRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-familia/restore',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { version: 99 },
    });
    expect(missingVersionRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(missingVersionRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.MODE_NOT_FOUND,
    );
  });

  it('POST /api/admin/modes/:id/archive and unarchive toggle visibility on public GET /api/modes', async () => {
    const { app } = await setupServer();
    const { cookie, csrf } = await loginAsAdmin(app);

    const archiveRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-mvp/archive',
      headers: { cookie, 'x-admin-csrf': csrf },
    });
    expect(archiveRes.statusCode).toBe(200);
    expect(AdminArchiveResponseSchema.parse(archiveRes.json())).toEqual({
      ok: true,
      modeId: 'cinco-pontos-mvp',
      status: 'archived',
    });

    const publicAfterArchive = ListModesResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/modes' })).json(),
    );
    expect(publicAfterArchive.modes.map((m) => m.id)).toEqual(['cinco-pontos-familia']);

    const unarchiveRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-mvp/unarchive',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {},
    });
    expect(unarchiveRes.statusCode).toBe(200);
    expect(AdminArchiveResponseSchema.parse(unarchiveRes.json())).toEqual({
      ok: true,
      modeId: 'cinco-pontos-mvp',
      status: 'active',
    });

    const publicAfterUnarchive = ListModesResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/modes' })).json(),
    );
    expect(publicAfterUnarchive.modes.map((m) => m.id)).toEqual([
      'cinco-pontos-familia',
      'cinco-pontos-mvp',
    ]);

    const badBodyArchiveRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-mvp/archive',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { unexpected: true },
    });
    expect(badBodyArchiveRes.statusCode).toBe(400);
    expect(HttpErrorResponseSchema.parse(badBodyArchiveRes.json()).error.code).toBe(
      ADMIN_ERROR_CODES.INVALID_INPUT,
    );
  });

  it('GET /api/admin/audit returns all recorded CRUD actions with limit validation', async () => {
    const { app } = await setupServer();
    const { cookie, csrf } = await loginAsAdmin(app);

    await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { id: 'audit-created', name: 'Audit Created', description: 'Desc' },
    });

    await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'audit-cloned',
        name: 'Audit Cloned',
        description: 'Desc',
        cloneFrom: { modeId: 'cinco-pontos-familia', version: 1 },
      },
    });

    await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/audit-created/draft',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { ruleSet: getPresetRuleSet('cinco-pontos-mvp') },
    });

    await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-familia/restore',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { version: 1 },
    });

    await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-mvp/archive',
      headers: { cookie, 'x-admin-csrf': csrf },
    });

    await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-mvp/unarchive',
      headers: { cookie, 'x-admin-csrf': csrf },
    });

    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/admin/audit',
      headers: { cookie },
    });
    expect(auditRes.statusCode).toBe(200);
    expect(auditRes.headers['cache-control']).toBe('no-store');
    const audit = AdminAuditResponseSchema.parse(auditRes.json());

    const actions = audit.entries.map((e) => e.action);
    expect(actions).toEqual([
      'unarchive',
      'archive',
      'restore',
      'save-draft',
      'clone',
      'create',
      'login-ok',
    ]);

    const cloneEntry = audit.entries.find((e) => e.action === 'clone')!;
    expect(cloneEntry.modeId).toBe('audit-cloned');
    expect(cloneEntry.version).toBe(1);
    expect(JSON.parse(cloneEntry.detail!)).toEqual({
      sourceModeId: 'cinco-pontos-familia',
      sourceVersion: 1,
    });

    const restoreEntry = audit.entries.find((e) => e.action === 'restore')!;
    expect(restoreEntry.modeId).toBe('cinco-pontos-familia');
    expect(restoreEntry.version).toBe(2);
    expect(JSON.parse(restoreEntry.detail!)).toEqual({ sourceVersion: 1 });

    const limitedRes = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?limit=3',
      headers: { cookie },
    });
    expect(limitedRes.statusCode).toBe(200);
    const limited = AdminAuditResponseSchema.parse(limitedRes.json());
    expect(limited.entries).toHaveLength(3);
    expect(limited.entries.map((e) => e.action)).toEqual(['unarchive', 'archive', 'restore']);

    for (const badQuery of ['limit=0', 'limit=501', 'limit=abc', 'extra=1']) {
      const badRes = await app.inject({
        method: 'GET',
        url: `/api/admin/audit?${badQuery}`,
        headers: { cookie },
      });
      expect(badRes.statusCode).toBe(400);
      expect(HttpErrorResponseSchema.parse(badRes.json()).error.code).toBe(
        ADMIN_ERROR_CODES.INVALID_INPUT,
      );
    }
  });

  it('persists CRUD, restore, archive, and audit accurately when backed by SqliteModeRepository', async () => {
    const { app } = await setupServer({ useSqlite: true });
    const { cookie, csrf } = await loginAsAdmin(app);

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: {
        id: 'sqlite-mode',
        name: 'SQLite Mode',
        description: 'Teste com SQLite',
        cloneFrom: { modeId: 'cinco-pontos-mvp', version: 1 },
      },
    });
    expect(createRes.statusCode).toBe(201);

    const editedRuleSet = structuredClone(getPresetRuleSet('cinco-pontos-mvp'));
    editedRuleSet.match.targetPoints = 250;
    const draftRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/modes/sqlite-mode/draft',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { ruleSet: editedRuleSet, name: 'SQLite Editado' },
    });
    expect(draftRes.statusCode).toBe(200);

    const restoreRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-mvp/restore',
      headers: { cookie, 'x-admin-csrf': csrf },
      payload: { version: 1 },
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(AdminModeVersionDetailResponseSchema.parse(restoreRes.json()).version).toBe(2);

    const archiveRes = await app.inject({
      method: 'POST',
      url: '/api/admin/modes/cinco-pontos-mvp/archive',
      headers: { cookie, 'x-admin-csrf': csrf },
    });
    expect(archiveRes.statusCode).toBe(200);

    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/admin/audit?limit=10',
      headers: { cookie },
    });
    expect(auditRes.statusCode).toBe(200);
    const audit = AdminAuditResponseSchema.parse(auditRes.json());
    expect(audit.entries.map((e) => e.action)).toEqual([
      'archive',
      'restore',
      'save-draft',
      'clone',
      'login-ok',
    ]);
  });
});
