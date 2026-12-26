import type { DatabaseSync, SQLRow, StatementSync } from 'node:sqlite';
import type {
  AdminAuditAction,
  ModeId,
  RoomOptionPublic,
  SimulationReport,
} from '@domino/protocol';
import type { RuleSet } from '@domino/rules';
import {
  DraftNotFoundError,
  ImmutableVersionError,
  ModeExistsError,
  ModeNotFoundError,
  VersionNotFoundError,
  computeRuleSetHash,
  extractPublicOptions,
  type AdminAuditRecord,
  type AppendAuditInput,
  type CloneModeInput,
  type CreateModeInput,
  type ModeAdminListItem,
  type ModeRecord,
  type ModeRepository,
  type ModeStatus,
  type ModeVersionRecord,
  type ModeVersionStatus,
  type PublicModeItem,
  type PublishDraftInput,
  type RecordSimulationInput,
  type RestoreVersionInput,
  type SaveDraftInput,
} from './mode-repository.js';
import { SqliteRepository } from './sqlite.js';

const DEFAULT_AUDIT_LIMIT = 100;

function isSqliteUniqueConstraintError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const sqliteErr = err as { errcode?: unknown; message?: unknown };
  if (sqliteErr.errcode === 1555 || sqliteErr.errcode === 2067 || sqliteErr.errcode === 19) {
    return true;
  }
  return (
    typeof sqliteErr.message === 'string' &&
    sqliteErr.message.includes('UNIQUE constraint failed')
  );
}

function isImmutableTriggerError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const sqliteErr = err as { message?: unknown };
  return (
    typeof sqliteErr.message === 'string' &&
    sqliteErr.message.includes('IMMUTABLE_VERSION')
  );
}

function toModeRecord(row: SQLRow): ModeRecord {
  return {
    id: String(row.id) as ModeId,
    name: String(row.name),
    description: String(row.description),
    highlights: JSON.parse(String(row.highlights_json)) as string[],
    status: String(row.status) as ModeStatus,
    publishedVersion: row.published_version === null ? null : Number(row.published_version),
    isSeed: Number(row.is_seed) !== 0,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toModeVersionRecord(row: SQLRow): ModeVersionRecord {
  return {
    modeId: String(row.mode_id) as ModeId,
    version: Number(row.version),
    status: String(row.status) as ModeVersionStatus,
    ruleSet: JSON.parse(String(row.ruleset_json)) as RuleSet,
    optionsSchema: JSON.parse(String(row.options_schema_json)) as RoomOptionPublic[],
    rulesSummary: JSON.parse(String(row.rules_summary_json)) as string[],
    rulesetHash: String(row.ruleset_hash),
    changelog: row.changelog === null ? null : String(row.changelog),
    lastSimHash: row.last_sim_hash === null ? null : String(row.last_sim_hash),
    lastSimOk: row.last_sim_ok === null ? null : Number(row.last_sim_ok) !== 0,
    lastSimAt: row.last_sim_at === null ? null : Number(row.last_sim_at),
    lastSimReport:
      row.last_sim_report_json === null
        ? null
        : (JSON.parse(String(row.last_sim_report_json)) as SimulationReport),
    createdAt: Number(row.created_at),
    publishedAt: row.published_at === null ? null : Number(row.published_at),
  };
}

function toAdminAuditRecord(row: SQLRow): AdminAuditRecord {
  return {
    id: Number(row.id),
    action: String(row.action) as AdminAuditAction,
    targetModeId: row.target_mode_id === null ? null : (String(row.target_mode_id) as ModeId),
    targetVersion: row.target_version === null ? null : Number(row.target_version),
    details:
      row.details_json === null
        ? null
        : (JSON.parse(String(row.details_json)) as Record<string, unknown>),
    actorIp: row.actor_ip === null ? null : String(row.actor_ip),
    createdAt: Number(row.created_at),
  };
}

/**
 * SQLite-backed `ModeRepository` implementation sharing schema migrations with
 * `SqliteRepository` and enforcing published-version immutability in both TypeScript
 * and SQLite triggers.
 */
export class SqliteModeRepository implements ModeRepository {
  private readonly ownedRepo: SqliteRepository | null;
  private readonly db: DatabaseSync;

  private readonly selectPublicModesStmt: StatementSync;
  private readonly selectAllModesWithDraftStmt: StatementSync;
  private readonly selectModeStmt: StatementSync;
  private readonly insertModeStmt: StatementSync;
  private readonly updateModeMetaStmt: StatementSync;
  private readonly updateModePublishedVersionStmt: StatementSync;
  private readonly updateModeStatusStmt: StatementSync;

  private readonly selectVersionStmt: StatementSync;
  private readonly selectDraftStmt: StatementSync;
  private readonly selectVersionsByModeStmt: StatementSync;
  private readonly selectMaxVersionStmt: StatementSync;
  private readonly insertVersionStmt: StatementSync;
  private readonly updateDraftStmt: StatementSync;
  private readonly updateSimulationStmt: StatementSync;
  private readonly publishDraftStmt: StatementSync;
  private readonly restoreDraftStmt: StatementSync;

  private readonly insertAuditStmt: StatementSync;
  private readonly selectAuditStmt: StatementSync;

  constructor(source: SqliteRepository | string = ':memory:') {
    if (typeof source === 'string') {
      this.ownedRepo = new SqliteRepository(source);
      this.db = this.ownedRepo.getDatabase();
    } else {
      this.ownedRepo = null;
      this.db = source.getDatabase();
    }

    this.selectPublicModesStmt = this.db.prepare(
      `SELECT id, name, description, highlights_json, status, published_version, is_seed, created_at, updated_at
       FROM game_modes
       WHERE status = 'active' AND published_version IS NOT NULL
       ORDER BY created_at ASC, id ASC`,
    );
    this.selectAllModesWithDraftStmt = this.db.prepare(
      `SELECT m.id, m.name, m.description, m.highlights_json, m.status, m.published_version, m.is_seed, m.created_at, m.updated_at,
              EXISTS(
                SELECT 1 FROM game_mode_versions v
                WHERE v.mode_id = m.id AND v.status = 'draft'
              ) AS has_draft
       FROM game_modes m
       ORDER BY m.created_at ASC, m.id ASC`,
    );
    this.selectModeStmt = this.db.prepare(
      `SELECT id, name, description, highlights_json, status, published_version, is_seed, created_at, updated_at
       FROM game_modes WHERE id = ?`,
    );
    this.insertModeStmt = this.db.prepare(
      `INSERT INTO game_modes (id, name, description, highlights_json, status, published_version, is_seed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.updateModeMetaStmt = this.db.prepare(
      `UPDATE game_modes SET name = ?, description = ?, highlights_json = ?, updated_at = ? WHERE id = ?`,
    );
    this.updateModePublishedVersionStmt = this.db.prepare(
      `UPDATE game_modes SET published_version = ?, updated_at = ? WHERE id = ?`,
    );
    this.updateModeStatusStmt = this.db.prepare(
      `UPDATE game_modes SET status = ?, updated_at = ? WHERE id = ?`,
    );

    this.selectVersionStmt = this.db.prepare(
      `SELECT mode_id, version, status, ruleset_json, options_schema_json, rules_summary_json, ruleset_hash,
              changelog, last_sim_hash, last_sim_ok, last_sim_at, last_sim_report_json, created_at, published_at
       FROM game_mode_versions WHERE mode_id = ? AND version = ?`,
    );
    this.selectDraftStmt = this.db.prepare(
      `SELECT mode_id, version, status, ruleset_json, options_schema_json, rules_summary_json, ruleset_hash,
              changelog, last_sim_hash, last_sim_ok, last_sim_at, last_sim_report_json, created_at, published_at
       FROM game_mode_versions WHERE mode_id = ? AND status = 'draft'`,
    );
    this.selectVersionsByModeStmt = this.db.prepare(
      `SELECT mode_id, version, status, ruleset_json, options_schema_json, rules_summary_json, ruleset_hash,
              changelog, last_sim_hash, last_sim_ok, last_sim_at, last_sim_report_json, created_at, published_at
       FROM game_mode_versions WHERE mode_id = ? ORDER BY version ASC`,
    );
    this.selectMaxVersionStmt = this.db.prepare(
      `SELECT COALESCE(MAX(version), 0) AS max_version FROM game_mode_versions WHERE mode_id = ?`,
    );
    this.insertVersionStmt = this.db.prepare(
      `INSERT INTO game_mode_versions (
         mode_id, version, status, ruleset_json, options_schema_json, rules_summary_json, ruleset_hash,
         changelog, last_sim_hash, last_sim_ok, last_sim_at, last_sim_report_json, created_at, published_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.updateDraftStmt = this.db.prepare(
      `UPDATE game_mode_versions
       SET ruleset_json = ?, options_schema_json = ?, rules_summary_json = ?, ruleset_hash = ?,
           last_sim_hash = ?, last_sim_ok = ?, last_sim_at = ?, last_sim_report_json = ?
       WHERE mode_id = ? AND version = ? AND status = 'draft'`,
    );
    this.updateSimulationStmt = this.db.prepare(
      `UPDATE game_mode_versions
       SET last_sim_hash = ?, last_sim_ok = ?, last_sim_at = ?, last_sim_report_json = ?
       WHERE mode_id = ? AND version = ? AND status = 'draft'`,
    );
    this.publishDraftStmt = this.db.prepare(
      `UPDATE game_mode_versions
       SET status = 'published', changelog = ?, published_at = ?
       WHERE mode_id = ? AND version = ? AND status = 'draft'`,
    );
    this.restoreDraftStmt = this.db.prepare(
      `UPDATE game_mode_versions
       SET ruleset_json = ?, options_schema_json = ?, rules_summary_json = ?, ruleset_hash = ?,
           changelog = NULL, last_sim_hash = NULL, last_sim_ok = NULL, last_sim_at = NULL,
           last_sim_report_json = NULL, published_at = NULL
       WHERE mode_id = ? AND version = ? AND status = 'draft'`,
    );

    this.insertAuditStmt = this.db.prepare(
      `INSERT INTO admin_audit_log (action, target_mode_id, target_version, details_json, actor_ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    this.selectAuditStmt = this.db.prepare(
      `SELECT id, action, target_mode_id, target_version, details_json, actor_ip, created_at
       FROM admin_audit_log
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    );
  }

  /** Returns the underlying SQLite handle (useful for trigger/migration tests). */
  getDatabase(): DatabaseSync {
    return this.db;
  }

  /** Closes the owned `SqliteRepository` if this instance created it. */
  close(): void {
    this.ownedRepo?.close();
  }

  async listPublicModes(): Promise<PublicModeItem[]> {
    const modeRows = this.selectPublicModesStmt.all();
    const items: PublicModeItem[] = [];

    for (const modeRow of modeRows) {
      const mode = toModeRecord(modeRow);
      if (mode.publishedVersion === null) {
        continue;
      }
      const verRow = this.selectVersionStmt.get(mode.id, mode.publishedVersion);
      if (!verRow) {
        continue;
      }
      const publishedVersion = toModeVersionRecord(verRow);
      if (publishedVersion.status !== 'published') {
        continue;
      }
      items.push({ mode, publishedVersion });
    }

    return items;
  }

  async listAllModes(): Promise<ModeAdminListItem[]> {
    return this.selectAllModesWithDraftStmt.all().map((row) => ({
      ...toModeRecord(row),
      hasDraft: Number(row.has_draft) !== 0,
    }));
  }

  async getMode(modeId: ModeId): Promise<ModeRecord | null> {
    const row = this.selectModeStmt.get(modeId);
    return row ? toModeRecord(row) : null;
  }

  async getPublishedVersion(modeId: ModeId, version?: number): Promise<ModeVersionRecord | null> {
    const modeRow = this.selectModeStmt.get(modeId);
    if (!modeRow) {
      return null;
    }

    const mode = toModeRecord(modeRow);
    const targetVersion = version ?? mode.publishedVersion;
    if (targetVersion === null) {
      return null;
    }

    const verRow = this.selectVersionStmt.get(modeId, targetVersion);
    if (!verRow) {
      return null;
    }

    const ver = toModeVersionRecord(verRow);
    return ver.status === 'published' ? ver : null;
  }

  async getVersion(modeId: ModeId, version: number): Promise<ModeVersionRecord | null> {
    const row = this.selectVersionStmt.get(modeId, version);
    return row ? toModeVersionRecord(row) : null;
  }

  async getDraft(modeId: ModeId): Promise<ModeVersionRecord | null> {
    const row = this.selectDraftStmt.get(modeId);
    return row ? toModeVersionRecord(row) : null;
  }

  async listVersions(modeId: ModeId): Promise<ModeVersionRecord[]> {
    return this.selectVersionsByModeStmt.all(modeId).map(toModeVersionRecord);
  }

  async createMode(
    input: CreateModeInput,
  ): Promise<{ mode: ModeRecord; version: ModeVersionRecord }> {
    return this.runInTransaction(() => this.createModeSync(input));
  }

  async cloneMode(
    input: CloneModeInput,
  ): Promise<{ mode: ModeRecord; draft: ModeVersionRecord }> {
    return this.runInTransaction(() => {
      const sourceModeRow = this.selectModeStmt.get(input.sourceModeId);
      if (!sourceModeRow) {
        throw new ModeNotFoundError(input.sourceModeId);
      }
      const sourceVerRow = this.selectVersionStmt.get(input.sourceModeId, input.sourceVersion);
      if (!sourceVerRow) {
        throw new VersionNotFoundError(input.sourceModeId, input.sourceVersion);
      }

      const sourceMode = toModeRecord(sourceModeRow);
      const sourceVer = toModeVersionRecord(sourceVerRow);
      const created = this.createModeSync({
        id: input.newId,
        name: input.name,
        description: input.description,
        highlights: input.highlights ?? sourceMode.highlights,
        ruleSet: sourceVer.ruleSet,
        optionsSchema: sourceVer.optionsSchema,
        rulesSummary: sourceVer.rulesSummary,
        initialState: 'draft',
        isSeed: false,
        now: input.now,
      });

      return { mode: created.mode, draft: created.version };
    });
  }

  async saveDraft(input: SaveDraftInput): Promise<ModeVersionRecord> {
    return this.runInTransaction(() => {
      const modeRow = this.selectModeStmt.get(input.modeId);
      if (!modeRow) {
        throw new ModeNotFoundError(input.modeId);
      }
      const mode = toModeRecord(modeRow);

      let targetDraft: ModeVersionRecord | null = null;
      if (input.targetVersion !== undefined) {
        const explicitRow = this.selectVersionStmt.get(input.modeId, input.targetVersion);
        if (!explicitRow) {
          throw new VersionNotFoundError(input.modeId, input.targetVersion);
        }
        const explicit = toModeVersionRecord(explicitRow);
        if (explicit.status === 'published') {
          throw new ImmutableVersionError(input.modeId, input.targetVersion);
        }
        targetDraft = explicit;
      } else {
        const draftRow = this.selectDraftStmt.get(input.modeId);
        targetDraft = draftRow ? toModeVersionRecord(draftRow) : null;
      }

      const ruleSetCopy = structuredClone(input.ruleSet);
      const nextHash = computeRuleSetHash(ruleSetCopy);
      const nextOptionsSchema = input.optionsSchema
        ? structuredClone(input.optionsSchema)
        : extractPublicOptions(ruleSetCopy);
      const nextSummary = structuredClone(input.rulesSummary);

      let savedVersionNumber: number;
      if (targetDraft) {
        const hashChanged = nextHash !== targetDraft.rulesetHash;
        const nextSimHash = hashChanged ? null : targetDraft.lastSimHash;
        const nextSimOk =
          hashChanged || targetDraft.lastSimOk === null ? null : targetDraft.lastSimOk ? 1 : 0;
        const nextSimAt = hashChanged ? null : targetDraft.lastSimAt;
        const nextSimReportJson =
          hashChanged || targetDraft.lastSimReport === null
            ? null
            : JSON.stringify(targetDraft.lastSimReport);

        this.execVersionMutation(input.modeId, targetDraft.version, () => {
          this.updateDraftStmt.run(
            JSON.stringify(ruleSetCopy),
            JSON.stringify(nextOptionsSchema),
            JSON.stringify(nextSummary),
            nextHash,
            nextSimHash,
            nextSimOk,
            nextSimAt,
            nextSimReportJson,
            input.modeId,
            targetDraft.version,
          );
        });
        savedVersionNumber = targetDraft.version;
      } else {
        const maxRow = this.selectMaxVersionStmt.get(input.modeId);
        const nextVersion = (maxRow ? Number(maxRow.max_version) : 0) + 1;
        this.insertVersionStmt.run(
          input.modeId,
          nextVersion,
          'draft',
          JSON.stringify(ruleSetCopy),
          JSON.stringify(nextOptionsSchema),
          JSON.stringify(nextSummary),
          nextHash,
          null,
          null,
          null,
          null,
          null,
          input.now,
          null,
        );
        savedVersionNumber = nextVersion;
      }

      this.updateModeMetaStmt.run(
        input.name ?? mode.name,
        input.description ?? mode.description,
        JSON.stringify(input.highlights ?? mode.highlights),
        input.now,
        input.modeId,
      );

      const savedRow = this.selectVersionStmt.get(input.modeId, savedVersionNumber);
      if (!savedRow) {
        throw new VersionNotFoundError(input.modeId, savedVersionNumber);
      }
      return toModeVersionRecord(savedRow);
    });
  }

  async recordSimulation(input: RecordSimulationInput): Promise<ModeVersionRecord> {
    return this.runInTransaction(() => {
      const modeRow = this.selectModeStmt.get(input.modeId);
      if (!modeRow) {
        throw new ModeNotFoundError(input.modeId);
      }

      let targetDraft: ModeVersionRecord;
      if (input.version !== undefined) {
        const explicitRow = this.selectVersionStmt.get(input.modeId, input.version);
        if (!explicitRow) {
          throw new VersionNotFoundError(input.modeId, input.version);
        }
        const explicit = toModeVersionRecord(explicitRow);
        if (explicit.status === 'published') {
          throw new ImmutableVersionError(input.modeId, input.version);
        }
        targetDraft = explicit;
      } else {
        const draftRow = this.selectDraftStmt.get(input.modeId);
        if (!draftRow) {
          throw new DraftNotFoundError(input.modeId);
        }
        targetDraft = toModeVersionRecord(draftRow);
      }

      this.execVersionMutation(input.modeId, targetDraft.version, () => {
        this.updateSimulationStmt.run(
          input.simHash,
          input.ok ? 1 : 0,
          input.now,
          JSON.stringify(input.report),
          input.modeId,
          targetDraft.version,
        );
      });

      const updatedRow = this.selectVersionStmt.get(input.modeId, targetDraft.version);
      if (!updatedRow) {
        throw new VersionNotFoundError(input.modeId, targetDraft.version);
      }
      return toModeVersionRecord(updatedRow);
    });
  }

  async publishDraft(
    input: PublishDraftInput,
  ): Promise<{ mode: ModeRecord; version: ModeVersionRecord }> {
    return this.runInTransaction(() => {
      const modeRow = this.selectModeStmt.get(input.modeId);
      if (!modeRow) {
        throw new ModeNotFoundError(input.modeId);
      }

      const draftRow = this.selectDraftStmt.get(input.modeId);
      if (!draftRow) {
        throw new DraftNotFoundError(input.modeId);
      }
      const draft = toModeVersionRecord(draftRow);
      if (draft.status !== 'draft') {
        throw new ImmutableVersionError(input.modeId, draft.version);
      }

      this.execVersionMutation(input.modeId, draft.version, () => {
        this.publishDraftStmt.run(input.changelog, input.now, input.modeId, draft.version);
      });
      this.updateModePublishedVersionStmt.run(draft.version, input.now, input.modeId);

      const updatedModeRow = this.selectModeStmt.get(input.modeId);
      const publishedRow = this.selectVersionStmt.get(input.modeId, draft.version);
      if (!updatedModeRow || !publishedRow) {
        throw new ModeNotFoundError(input.modeId);
      }

      return {
        mode: toModeRecord(updatedModeRow),
        version: toModeVersionRecord(publishedRow),
      };
    });
  }

  async restoreVersionAsDraft(input: RestoreVersionInput): Promise<ModeVersionRecord> {
    return this.runInTransaction(() => {
      const modeRow = this.selectModeStmt.get(input.modeId);
      if (!modeRow) {
        throw new ModeNotFoundError(input.modeId);
      }

      const sourceRow = this.selectVersionStmt.get(input.modeId, input.sourceVersion);
      if (!sourceRow) {
        throw new VersionNotFoundError(input.modeId, input.sourceVersion);
      }
      const source = toModeVersionRecord(sourceRow);

      const existingDraftRow = this.selectDraftStmt.get(input.modeId);
      let draftVersionNumber: number;

      if (existingDraftRow) {
        const existingDraft = toModeVersionRecord(existingDraftRow);
        draftVersionNumber = existingDraft.version;
        this.execVersionMutation(input.modeId, draftVersionNumber, () => {
          this.restoreDraftStmt.run(
            JSON.stringify(source.ruleSet),
            JSON.stringify(source.optionsSchema),
            JSON.stringify(source.rulesSummary),
            source.rulesetHash,
            input.modeId,
            draftVersionNumber,
          );
        });
      } else {
        const maxRow = this.selectMaxVersionStmt.get(input.modeId);
        draftVersionNumber = (maxRow ? Number(maxRow.max_version) : 0) + 1;
        this.insertVersionStmt.run(
          input.modeId,
          draftVersionNumber,
          'draft',
          JSON.stringify(source.ruleSet),
          JSON.stringify(source.optionsSchema),
          JSON.stringify(source.rulesSummary),
          source.rulesetHash,
          null,
          null,
          null,
          null,
          null,
          input.now,
          null,
        );
      }

      const mode = toModeRecord(modeRow);
      this.updateModeMetaStmt.run(
        mode.name,
        mode.description,
        JSON.stringify(mode.highlights),
        input.now,
        input.modeId,
      );

      const restoredRow = this.selectVersionStmt.get(input.modeId, draftVersionNumber);
      if (!restoredRow) {
        throw new VersionNotFoundError(input.modeId, draftVersionNumber);
      }
      return toModeVersionRecord(restoredRow);
    });
  }

  async setModeStatus(modeId: ModeId, status: ModeStatus, now: number): Promise<ModeRecord> {
    return this.runInTransaction(() => {
      const existingRow = this.selectModeStmt.get(modeId);
      if (!existingRow) {
        throw new ModeNotFoundError(modeId);
      }
      this.updateModeStatusStmt.run(status, now, modeId);
      const updatedRow = this.selectModeStmt.get(modeId);
      if (!updatedRow) {
        throw new ModeNotFoundError(modeId);
      }
      return toModeRecord(updatedRow);
    });
  }

  async appendAudit(input: AppendAuditInput): Promise<AdminAuditRecord> {
    const detailsJson = input.details ? JSON.stringify(input.details) : null;
    const result = this.insertAuditStmt.run(
      input.action,
      input.targetModeId ?? null,
      input.targetVersion ?? null,
      detailsJson,
      input.actorIp ?? null,
      input.now,
    );

    const insertedId = Number(result.lastInsertRowid);
    return {
      id: insertedId,
      action: input.action,
      targetModeId: input.targetModeId ?? null,
      targetVersion: input.targetVersion ?? null,
      details: input.details ? structuredClone(input.details) : null,
      actorIp: input.actorIp ?? null,
      createdAt: input.now,
    };
  }

  async listAudit(limit = DEFAULT_AUDIT_LIMIT): Promise<AdminAuditRecord[]> {
    if (limit <= 0) {
      return [];
    }
    return this.selectAuditStmt.all(limit).map(toAdminAuditRecord);
  }

  private createModeSync(
    input: CreateModeInput,
  ): { mode: ModeRecord; version: ModeVersionRecord } {
    const initialState = input.initialState ?? 'draft';
    const publishedVersion = initialState === 'published' ? 1 : null;
    const publishedAt = initialState === 'published' ? input.now : null;
    const ruleSetCopy = structuredClone(input.ruleSet);
    const optionsSchema = input.optionsSchema
      ? structuredClone(input.optionsSchema)
      : extractPublicOptions(ruleSetCopy);
    const rulesetHash = computeRuleSetHash(ruleSetCopy);

    try {
      this.insertModeStmt.run(
        input.id,
        input.name,
        input.description,
        JSON.stringify(input.highlights ?? []),
        'active',
        publishedVersion,
        input.isSeed ? 1 : 0,
        input.now,
        input.now,
      );
    } catch (err) {
      if (isSqliteUniqueConstraintError(err)) {
        throw new ModeExistsError(input.id);
      }
      throw err;
    }

    this.insertVersionStmt.run(
      input.id,
      1,
      initialState,
      JSON.stringify(ruleSetCopy),
      JSON.stringify(optionsSchema),
      JSON.stringify(input.rulesSummary),
      rulesetHash,
      input.changelog ?? null,
      null,
      null,
      null,
      null,
      input.now,
      publishedAt,
    );

    const modeRow = this.selectModeStmt.get(input.id);
    const verRow = this.selectVersionStmt.get(input.id, 1);
    if (!modeRow || !verRow) {
      throw new ModeNotFoundError(input.id);
    }

    return {
      mode: toModeRecord(modeRow),
      version: toModeVersionRecord(verRow),
    };
  }

  private execVersionMutation(modeId: ModeId, version: number, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      if (isImmutableTriggerError(err)) {
        throw new ImmutableVersionError(modeId, version);
      }
      throw err;
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure when transaction is already inactive.
      }
      throw err;
    }
  }
}
