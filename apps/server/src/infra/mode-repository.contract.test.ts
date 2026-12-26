import type { ModeId, SimulationReport } from '@domino/protocol';
import { getPresetRuleSet, type RuleSet } from '@domino/rules';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryModeRepository } from './mode-memory.js';
import {
  DraftNotFoundError,
  ImmutableVersionError,
  ModeExistsError,
  computeRuleSetHash,
  extractPublicOptions,
  type ModeRepository,
} from './mode-repository.js';
import { SqliteModeRepository } from './mode-sqlite.js';
import { seedDefaultModes } from './seed-modes.js';

function makeCustomRuleSet(targetPoints = 150): RuleSet {
  const base = getPresetRuleSet('cinco-pontos-mvp');
  base.match.targetPoints = targetPoints;
  base.display.name = `Custom ${targetPoints}`;
  base.display.description = `Custom mode ${targetPoints}`;
  return base;
}

function makeSimReport(games = 100): SimulationReport {
  return {
    games,
    completed: games,
    endedByTarget: games,
    stuck: 0,
    invariantViolations: [],
    avgRounds: 4.5,
    avgSteps: 28.2,
    bonusCounts: {},
    errors: [],
  };
}

function runModeRepositoryContractTests(
  name: string,
  createRepo: () => ModeRepository | Promise<ModeRepository>,
  cleanupRepo?: (repo: ModeRepository) => void | Promise<void>,
): void {
  describe(`${name} ModeRepository contract`, () => {
    let repo: ModeRepository;

    beforeEach(async () => {
      repo = await createRepo();
    });

    afterEach(async () => {
      if (cleanupRepo) {
        await cleanupRepo(repo);
      }
    });

    it('seeds the 2 presets idempotently without overwriting edits, new versions, or archived status', async () => {
      await seedDefaultModes(repo, 1000);

      const publicModes1 = await repo.listPublicModes();
      expect(publicModes1.map((item) => item.mode.id)).toEqual([
        'cinco-pontos-familia',
        'cinco-pontos-mvp',
      ]);
      expect(publicModes1[0]?.mode.isSeed).toBe(true);
      expect(publicModes1[0]?.mode.publishedVersion).toBe(1);
      expect(publicModes1[0]?.publishedVersion.rulesSummary.length).toBeGreaterThan(0);
      expect(publicModes1[0]?.publishedVersion.optionsSchema.map((o) => o.key)).toEqual([
        'bucho',
        'compra',
        'meta',
      ]);
      // Ensure `binds` are never leaked in optionsSchema
      expect('binds' in (publicModes1[0]?.publishedVersion.optionsSchema[0] ?? {})).toBe(false);

      // Modify one preset (publish v2) and archive the other
      const editedFamilia = getPresetRuleSet('cinco-pontos-familia');
      editedFamilia.match.targetPoints = 200;
      const draftV2 = await repo.saveDraft({
        modeId: 'cinco-pontos-familia',
        ruleSet: editedFamilia,
        rulesSummary: ['Meta customizada para 200 pontos'],
        name: 'Família Editado',
        now: 2000,
      });
      await repo.recordSimulation({
        modeId: 'cinco-pontos-familia',
        simHash: draftV2.rulesetHash,
        ok: true,
        report: makeSimReport(100),
        now: 2010,
      });
      await repo.publishDraft({
        modeId: 'cinco-pontos-familia',
        changelog: 'Meta para 200',
        now: 2020,
      });
      await repo.setModeStatus('cinco-pontos-mvp', 'archived', 2030);

      // Re-running seedDefaultModes must NOT duplicate or revert changes
      await seedDefaultModes(repo, 3000);

      const allModes = await repo.listAllModes();
      expect(allModes).toHaveLength(2);

      const familia = await repo.getMode('cinco-pontos-familia');
      expect(familia?.name).toBe('Família Editado');
      expect(familia?.publishedVersion).toBe(2);

      const mvp = await repo.getMode('cinco-pontos-mvp');
      expect(mvp?.status).toBe('archived');

      const publicModes2 = await repo.listPublicModes();
      expect(publicModes2.map((item) => item.mode.id)).toEqual(['cinco-pontos-familia']);
    });

    it('rejects modifying a published version with IMMUTABLE_VERSION', async () => {
      await seedDefaultModes(repo, 1000);

      await expect(
        repo.saveDraft({
          modeId: 'cinco-pontos-familia',
          targetVersion: 1,
          ruleSet: makeCustomRuleSet(200),
          rulesSummary: ['Tentativa ilegal'],
          now: 2000,
        }),
      ).rejects.toMatchObject({
        name: 'ImmutableVersionError',
        code: 'IMMUTABLE_VERSION',
      });

      await expect(
        repo.recordSimulation({
          modeId: 'cinco-pontos-familia',
          version: 1,
          simHash: 'abc',
          ok: true,
          report: makeSimReport(),
          now: 2001,
        }),
      ).rejects.toBeInstanceOf(ImmutableVersionError);

      // Original v1 remains intact
      const v1 = await repo.getPublishedVersion('cinco-pontos-familia', 1);
      expect(v1?.ruleSet.match.targetPoints).toBe(100);
    });

    it('supports full draft lifecycle (single draft per mode), simulation, publishing, cloning, and restoring', async () => {
      const customId = 'mesa-rapida' as ModeId;
      const rs1 = makeCustomRuleSet(50);

      const created = await repo.createMode({
        id: customId,
        name: 'Mesa Rápida',
        description: 'Partidas curtas de 50 pontos',
        highlights: ['Meta 50'],
        ruleSet: rs1,
        rulesSummary: ['Meta de 50 pontos'],
        optionsSchema: extractPublicOptions(rs1),
        now: 1000,
      });
      expect(created.mode.publishedVersion).toBeNull();
      expect(created.version.status).toBe('draft');
      expect(await repo.listPublicModes()).toEqual([]);

      await expect(
        repo.createMode({
          id: customId,
          name: 'Duplicado',
          description: '',
          ruleSet: rs1,
          rulesSummary: [],
          now: 1001,
        }),
      ).rejects.toBeInstanceOf(ModeExistsError);

      // Updating draft keeps a single draft (version 1)
      const rs1Updated = makeCustomRuleSet(75);
      const draft1 = await repo.saveDraft({
        modeId: customId,
        ruleSet: rs1Updated,
        rulesSummary: ['Meta de 75 pontos'],
        now: 1100,
      });
      expect(draft1.version).toBe(1);
      expect(draft1.rulesetHash).toBe(computeRuleSetHash(rs1Updated));

      const simReport1 = makeSimReport(50);
      const simmed1 = await repo.recordSimulation({
        modeId: customId,
        simHash: draft1.rulesetHash,
        ok: true,
        report: simReport1,
        now: 1200,
      });
      expect(simmed1.lastSimOk).toBe(true);
      expect(simmed1.lastSimReport).toEqual(simReport1);

      const pub1 = await repo.publishDraft({
        modeId: customId,
        changelog: 'Primeira versão',
        now: 1300,
      });
      expect(pub1.mode.publishedVersion).toBe(1);
      expect(pub1.version.status).toBe('published');
      expect(pub1.version.changelog).toBe('Primeira versão');
      expect(await repo.getDraft(customId)).toBeNull();
      expect((await repo.listPublicModes()).map((m) => m.mode.id)).toEqual([customId]);

      // Recording simulation with no active draft throws DraftNotFoundError
      await expect(
        repo.recordSimulation({
          modeId: customId,
          simHash: 'none',
          ok: true,
          report: simReport1,
          now: 1350,
        }),
      ).rejects.toBeInstanceOf(DraftNotFoundError);

      // Saving a new draft creates version 2 while keeping v1 immutable
      const rs2 = makeCustomRuleSet(150);
      const draft2 = await repo.saveDraft({
        modeId: customId,
        ruleSet: rs2,
        rulesSummary: ['Meta de 150 pontos'],
        now: 1400,
      });
      expect(draft2.version).toBe(2);
      expect(draft2.status).toBe('draft');

      // Saving again overwrites draft v2 (still at most 1 draft per mode)
      const rs2b = makeCustomRuleSet(180);
      const draft2b = await repo.saveDraft({
        modeId: customId,
        ruleSet: rs2b,
        rulesSummary: ['Meta de 180 pontos'],
        now: 1450,
      });
      expect(draft2b.version).toBe(2);

      await repo.publishDraft({
        modeId: customId,
        changelog: 'Aumenta meta para 180',
        now: 1500,
      });

      const v1Check = await repo.getPublishedVersion(customId, 1);
      const v2Check = await repo.getPublishedVersion(customId);
      expect(v1Check?.ruleSet.match.targetPoints).toBe(75);
      expect(v2Check?.version).toBe(2);
      expect(v2Check?.ruleSet.match.targetPoints).toBe(180);

      // Restoring v1 creates draft v3 with v1's ruleset without modifying v1
      const restoredDraft = await repo.restoreVersionAsDraft({
        modeId: customId,
        sourceVersion: 1,
        now: 1600,
      });
      expect(restoredDraft.version).toBe(3);
      expect(restoredDraft.status).toBe('draft');
      expect(restoredDraft.ruleSet.match.targetPoints).toBe(75);
      expect(restoredDraft.lastSimOk).toBeNull();

      // Restoring again updates existing draft v3 instead of creating v4
      const restoredAgain = await repo.restoreVersionAsDraft({
        modeId: customId,
        sourceVersion: 2,
        now: 1650,
      });
      expect(restoredAgain.version).toBe(3);
      expect(restoredAgain.ruleSet.match.targetPoints).toBe(180);

      const allModes = await repo.listAllModes();
      expect(allModes.find((m) => m.id === customId)?.hasDraft).toBe(true);

      // Cloning from v1 creates a new unpublished mode with draft v1
      const cloned = await repo.cloneMode({
        sourceModeId: customId,
        sourceVersion: 1,
        newId: 'mesa-clonada' as ModeId,
        name: 'Mesa Clonada',
        description: 'Clone da v1',
        now: 1700,
      });
      expect(cloned.mode.publishedVersion).toBeNull();
      expect(cloned.draft.version).toBe(1);
      expect(cloned.draft.status).toBe('draft');
      expect(cloned.draft.ruleSet.match.targetPoints).toBe(75);

      // Archiving removes from public list while keeping versions and admin visibility
      await repo.setModeStatus(customId, 'archived', 1800);
      expect(await repo.listPublicModes()).toEqual([]);
      expect((await repo.listVersions(customId)).map((v) => v.version)).toEqual([1, 2, 3]);
      expect((await repo.listAllModes()).find((m) => m.id === customId)?.status).toBe('archived');

      // Unarchiving makes it public again
      await repo.setModeStatus(customId, 'active', 1900);
      expect((await repo.listPublicModes()).map((m) => m.mode.id)).toEqual([customId]);
    });

    it('appends and lists admin audit entries in newest-first order with limit', async () => {
      await repo.appendAudit({
        action: 'login-ok',
        now: 1000,
      });
      await repo.appendAudit({
        action: 'create',
        targetModeId: 'cinco-pontos-familia',
        targetVersion: 1,
        details: { source: 'seed' },
        actorIp: null,
        now: 2000,
      });
      await repo.appendAudit({
        action: 'publish',
        targetModeId: 'cinco-pontos-familia',
        targetVersion: 1,
        details: { changelog: 'Initial' },
        now: 3000,
      });

      const recentTwo = await repo.listAudit(2);
      expect(recentTwo).toHaveLength(2);
      expect(recentTwo.map((e) => e.action)).toEqual(['publish', 'create']);
      expect(recentTwo[0]?.targetModeId).toBe('cinco-pontos-familia');
      expect(recentTwo[1]?.details).toEqual({ source: 'seed' });
    });

    it('isolates stored RuleSets from caller mutations', async () => {
      const rs = makeCustomRuleSet(100);
      await repo.createMode({
        id: 'mut-test' as ModeId,
        name: 'Mut Test',
        description: 'Mutation isolation',
        ruleSet: rs,
        rulesSummary: ['Resumo'],
        now: 1000,
      });

      rs.match.targetPoints = 999;
      const draft = await repo.getDraft('mut-test' as ModeId);
      expect(draft?.ruleSet.match.targetPoints).toBe(100);

      if (draft) {
        draft.ruleSet.match.targetPoints = 888;
      }
      const draftAgain = await repo.getDraft('mut-test' as ModeId);
      expect(draftAgain?.ruleSet.match.targetPoints).toBe(100);
    });
  });
}

runModeRepositoryContractTests('InMemoryModeRepository', () => new InMemoryModeRepository());

runModeRepositoryContractTests(
  'SqliteModeRepository',
  () => new SqliteModeRepository(':memory:'),
  (repo) => {
    (repo as SqliteModeRepository).close();
  },
);

describe('SqliteModeRepository immutability triggers', () => {
  it('blocks direct SQL UPDATE and DELETE on published rows in game_mode_versions', async () => {
    const repo = new SqliteModeRepository(':memory:');
    try {
      await seedDefaultModes(repo, 1000);
      const db = repo.getDatabase();

      expect(() => {
        db.prepare(
          `UPDATE game_mode_versions SET changelog = 'tampered' WHERE mode_id = ? AND version = 1`,
        ).run('cinco-pontos-familia');
      }).toThrow(/IMMUTABLE_VERSION/);

      expect(() => {
        db.prepare(`DELETE FROM game_mode_versions WHERE mode_id = ? AND version = 1`).run(
          'cinco-pontos-familia',
        );
      }).toThrow(/IMMUTABLE_VERSION/);

      const v1 = await repo.getPublishedVersion('cinco-pontos-familia', 1);
      expect(v1?.changelog).toBe('Versão inicial padrão.');
    } finally {
      repo.close();
    }
  });
});
