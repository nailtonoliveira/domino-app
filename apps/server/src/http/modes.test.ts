import {
  HttpErrorResponseSchema,
  ListModesResponseSchema,
  ModeDetailSchema,
  RoomOptionPublicSchema,
} from '@domino/protocol';
import { getPresetRuleSet } from '@domino/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '../app.js';
import { loadConfig } from '../config.js';
import { InMemoryRepository } from '../infra/memory.js';
import { InMemoryModeRepository } from '../infra/mode-memory.js';
import { SqliteRepository } from '../infra/sqlite.js';

const FORBIDDEN_KEYS = [
  'ruleSet',
  'ruleset',
  'binds',
  'spinner',
  'bonuses',
  'scoring',
  'playScoring',
  'opening',
  'blocked',
  'sideArmsUnlock',
  'cancelOnBlock',
  'match',
  'deal',
  'rulesetHash',
  'lastSimReport',
] as const;

function collectAllKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectAllKeys(item, keys);
    }
    return keys;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      keys.add(key);
      collectAllKeys(entry, keys);
    }
  }
  return keys;
}

function assertNoForbiddenKeys(rawBody: string, parsedJson: unknown): void {
  const keys = collectAllKeys(parsedJson);
  for (const forbidden of FORBIDDEN_KEYS) {
    expect(keys.has(forbidden)).toBe(false);
    expect(rawBody).not.toContain(`"${forbidden}":`);
  }
}

describe('HTTP public mode routes (/api/modes)', () => {
  const resourcesToClose: { close: () => Promise<void> | void }[] = [];

  afterEach(async () => {
    while (resourcesToClose.length > 0) {
      const resource = resourcesToClose.pop();
      if (resource) {
        await resource.close();
      }
    }
  });

  async function setupServer(modeRepository = new InMemoryModeRepository()) {
    const repo = new InMemoryRepository();
    const config = loadConfig({ DB_PATH: '', LOG_LEVEL: 'silent' });
    const app = await buildServer(config, {
      logger: false,
      repo,
      modeRepository,
      clock: () => 1_700_000_000_000,
    });
    resourcesToClose.push(app);
    return { app, modeRepository };
  }

  it('lists the two seeded active published modes validated by ListModesResponseSchema', async () => {
    const { app } = await setupServer();

    const res = await app.inject({
      method: 'GET',
      url: '/api/modes',
    });

    expect(res.statusCode).toBe(200);
    const parsed = ListModesResponseSchema.parse(res.json());
    expect(parsed.modes).toHaveLength(2);
    expect(parsed.modes.map((m) => m.id)).toEqual([
      'cinco-pontos-familia',
      'cinco-pontos-mvp',
    ]);
    for (const mode of parsed.modes) {
      expect(mode.version).toBe(1);
      for (const option of mode.options) {
        expect(RoomOptionPublicSchema.parse(option)).toEqual(option);
      }
    }
  });

  it('returns ModeDetail for seeded modes with public options and rulesSummary', async () => {
    const { app } = await setupServer();

    for (const modeId of ['cinco-pontos-familia', 'cinco-pontos-mvp'] as const) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/modes/${modeId}`,
      });

      expect(res.statusCode).toBe(200);
      const detail = ModeDetailSchema.parse(res.json());
      expect(detail.id).toBe(modeId);
      expect(detail.version).toBe(1);
      expect(detail.rulesSummary.length).toBeGreaterThan(0);
      expect(detail.options.length).toBeGreaterThan(0);
      for (const option of detail.options) {
        expect(RoomOptionPublicSchema.parse(option)).toEqual(option);
        expect('binds' in option).toBe(false);
      }
    }
  });

  it('never leaks RuleSet, binds, or internal rule keys in /api/modes or /api/modes/:id', async () => {
    const { app } = await setupServer();

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/modes',
    });
    expect(listRes.statusCode).toBe(200);
    assertNoForbiddenKeys(listRes.body, listRes.json());

    for (const modeId of ['cinco-pontos-familia', 'cinco-pontos-mvp']) {
      const detailRes = await app.inject({
        method: 'GET',
        url: `/api/modes/${modeId}`,
      });
      expect(detailRes.statusCode).toBe(200);
      assertNoForbiddenKeys(detailRes.body, detailRes.json());
    }
  });

  it('excludes archived modes from GET /api/modes and returns 404 MODE_NOT_FOUND on GET /api/modes/:id', async () => {
    const modeRepository = new InMemoryModeRepository();
    const { app } = await setupServer(modeRepository);

    await modeRepository.setModeStatus('cinco-pontos-mvp', 'archived', 1_700_000_001_000);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/modes',
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = ListModesResponseSchema.parse(listRes.json());
    expect(listBody.modes.map((m) => m.id)).toEqual(['cinco-pontos-familia']);

    const detailRes = await app.inject({
      method: 'GET',
      url: '/api/modes/cinco-pontos-mvp',
    });
    expect(detailRes.statusCode).toBe(404);
    const errBody = HttpErrorResponseSchema.parse(detailRes.json());
    expect(errBody.error.code).toBe('MODE_NOT_FOUND');
  });

  it('excludes draft-only modes without published version and returns 404 MODE_NOT_FOUND', async () => {
    const modeRepository = new InMemoryModeRepository();
    await modeRepository.createMode({
      id: 'rascunho-sem-publicar',
      name: 'Modo Rascunho',
      description: 'Ainda em edição',
      highlights: ['Rascunho'],
      ruleSet: getPresetRuleSet('cinco-pontos-mvp'),
      rulesSummary: ['Regra em rascunho'],
      initialState: 'draft',
      now: 1_700_000_000_500,
    });

    const { app } = await setupServer(modeRepository);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/modes',
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = ListModesResponseSchema.parse(listRes.json());
    expect(listBody.modes.map((m) => m.id)).not.toContain('rascunho-sem-publicar');

    const detailRes = await app.inject({
      method: 'GET',
      url: '/api/modes/rascunho-sem-publicar',
    });
    expect(detailRes.statusCode).toBe(404);
    const errBody = HttpErrorResponseSchema.parse(detailRes.json());
    expect(errBody.error.code).toBe('MODE_NOT_FOUND');
  });

  it('returns 404 MODE_NOT_FOUND for nonexistent or invalid mode IDs', async () => {
    const { app } = await setupServer();

    for (const id of ['modo-inexistente', 'xx', 'INVALID_SLUG']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/modes/${id}`,
      });
      expect(res.statusCode).toBe(404);
      const errBody = HttpErrorResponseSchema.parse(res.json());
      expect(errBody.error.code).toBe('MODE_NOT_FOUND');
    }
  });

  it('wires SqliteModeRepository automatically when SqliteRepository is configured and seeds idempotently', async () => {
    const sqliteRepo = new SqliteRepository(':memory:');
    resourcesToClose.push(sqliteRepo);
    const config = loadConfig({ DB_PATH: ':memory:', LOG_LEVEL: 'silent' });

    const app1 = await buildServer(config, {
      logger: false,
      repo: sqliteRepo,
      clock: () => 1_700_000_000_000,
    });
    resourcesToClose.push(app1);

    const res1 = await app1.inject({ method: 'GET', url: '/api/modes' });
    expect(res1.statusCode).toBe(200);
    expect(ListModesResponseSchema.parse(res1.json()).modes).toHaveLength(2);

    // Boot a second server against the same SQLite handle to verify idempotent seeding
    const app2 = await buildServer(config, {
      logger: false,
      repo: sqliteRepo,
      clock: () => 1_700_000_005_000,
    });
    resourcesToClose.push(app2);

    const res2 = await app2.inject({ method: 'GET', url: '/api/modes' });
    expect(res2.statusCode).toBe(200);
    expect(ListModesResponseSchema.parse(res2.json()).modes).toHaveLength(2);
  });
});
