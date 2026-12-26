import type { ModeId } from '@domino/protocol';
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
  type PublicModeItem,
  type PublishDraftInput,
  type RecordSimulationInput,
  type RestoreVersionInput,
  type SaveDraftInput,
} from './mode-repository.js';

const DEFAULT_AUDIT_LIMIT = 100;

/**
 * In-memory `ModeRepository` implementation with boundary deep cloning and
 * strict immutability enforcement for published mode versions.
 */
export class InMemoryModeRepository implements ModeRepository {
  private readonly modes = new Map<ModeId, ModeRecord>();
  private readonly versions = new Map<ModeId, Map<number, ModeVersionRecord>>();
  private readonly auditLog: AdminAuditRecord[] = [];
  private nextAuditId = 1;

  async listPublicModes(): Promise<PublicModeItem[]> {
    const items: PublicModeItem[] = [];
    const sortedModes = Array.from(this.modes.values()).sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    );

    for (const mode of sortedModes) {
      if (mode.status !== 'active' || mode.publishedVersion === null) {
        continue;
      }
      const published = this.versions.get(mode.id)?.get(mode.publishedVersion);
      if (!published || published.status !== 'published') {
        continue;
      }
      items.push({
        mode: structuredClone(mode),
        publishedVersion: structuredClone(published),
      });
    }

    return items;
  }

  async listAllModes(): Promise<ModeAdminListItem[]> {
    const sortedModes = Array.from(this.modes.values()).sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    );

    return sortedModes.map((mode) => ({
      ...structuredClone(mode),
      hasDraft: this.findDraftSync(mode.id) !== null,
    }));
  }

  async getMode(modeId: ModeId): Promise<ModeRecord | null> {
    const mode = this.modes.get(modeId);
    return mode ? structuredClone(mode) : null;
  }

  async getPublishedVersion(modeId: ModeId, version?: number): Promise<ModeVersionRecord | null> {
    const mode = this.modes.get(modeId);
    if (!mode) {
      return null;
    }

    const targetVersion = version ?? mode.publishedVersion;
    if (targetVersion === null) {
      return null;
    }

    const record = this.versions.get(modeId)?.get(targetVersion);
    if (!record || record.status !== 'published') {
      return null;
    }

    return structuredClone(record);
  }

  async getVersion(modeId: ModeId, version: number): Promise<ModeVersionRecord | null> {
    const record = this.versions.get(modeId)?.get(version);
    return record ? structuredClone(record) : null;
  }

  async getDraft(modeId: ModeId): Promise<ModeVersionRecord | null> {
    const draft = this.findDraftSync(modeId);
    return draft ? structuredClone(draft) : null;
  }

  async listVersions(modeId: ModeId): Promise<ModeVersionRecord[]> {
    const modeVersions = this.versions.get(modeId);
    if (!modeVersions) {
      return [];
    }
    return Array.from(modeVersions.values())
      .sort((a, b) => a.version - b.version)
      .map((ver) => structuredClone(ver));
  }

  async createMode(
    input: CreateModeInput,
  ): Promise<{ mode: ModeRecord; version: ModeVersionRecord }> {
    if (this.modes.has(input.id)) {
      throw new ModeExistsError(input.id);
    }

    const initialState = input.initialState ?? 'draft';
    const ruleSetCopy = structuredClone(input.ruleSet);
    const optionsSchema = input.optionsSchema
      ? structuredClone(input.optionsSchema)
      : extractPublicOptions(ruleSetCopy);

    const mode: ModeRecord = {
      id: input.id,
      name: input.name,
      description: input.description,
      highlights: structuredClone(input.highlights ?? []),
      status: 'active',
      publishedVersion: initialState === 'published' ? 1 : null,
      isSeed: input.isSeed ?? false,
      createdAt: input.now,
      updatedAt: input.now,
    };

    const versionRecord: ModeVersionRecord = {
      modeId: input.id,
      version: 1,
      status: initialState,
      ruleSet: ruleSetCopy,
      optionsSchema,
      rulesSummary: structuredClone(input.rulesSummary),
      rulesetHash: computeRuleSetHash(ruleSetCopy),
      changelog: input.changelog ?? null,
      lastSimHash: null,
      lastSimOk: null,
      lastSimAt: null,
      lastSimReport: null,
      createdAt: input.now,
      publishedAt: initialState === 'published' ? input.now : null,
    };

    this.modes.set(input.id, mode);
    this.versions.set(input.id, new Map([[1, versionRecord]]));

    return {
      mode: structuredClone(mode),
      version: structuredClone(versionRecord),
    };
  }

  async cloneMode(
    input: CloneModeInput,
  ): Promise<{ mode: ModeRecord; draft: ModeVersionRecord }> {
    const sourceMode = this.modes.get(input.sourceModeId);
    if (!sourceMode) {
      throw new ModeNotFoundError(input.sourceModeId);
    }
    const sourceVersion = this.versions.get(input.sourceModeId)?.get(input.sourceVersion);
    if (!sourceVersion) {
      throw new VersionNotFoundError(input.sourceModeId, input.sourceVersion);
    }

    const created = await this.createMode({
      id: input.newId,
      name: input.name,
      description: input.description,
      highlights: input.highlights ?? sourceMode.highlights,
      ruleSet: sourceVersion.ruleSet,
      optionsSchema: sourceVersion.optionsSchema,
      rulesSummary: sourceVersion.rulesSummary,
      initialState: 'draft',
      isSeed: false,
      now: input.now,
    });

    return { mode: created.mode, draft: created.version };
  }

  async saveDraft(input: SaveDraftInput): Promise<ModeVersionRecord> {
    const mode = this.modes.get(input.modeId);
    if (!mode) {
      throw new ModeNotFoundError(input.modeId);
    }

    const modeVersions = this.getOrCreateVersionMap(input.modeId);
    let targetDraft: ModeVersionRecord | null = null;

    if (input.targetVersion !== undefined) {
      const explicitTarget = modeVersions.get(input.targetVersion);
      if (!explicitTarget) {
        throw new VersionNotFoundError(input.modeId, input.targetVersion);
      }
      if (explicitTarget.status === 'published') {
        throw new ImmutableVersionError(input.modeId, input.targetVersion);
      }
      targetDraft = explicitTarget;
    } else {
      targetDraft = this.findDraftSync(input.modeId);
    }

    const ruleSetCopy = structuredClone(input.ruleSet);
    const nextHash = computeRuleSetHash(ruleSetCopy);
    const nextOptionsSchema = input.optionsSchema
      ? structuredClone(input.optionsSchema)
      : extractPublicOptions(ruleSetCopy);
    const nextSummary = structuredClone(input.rulesSummary);

    let savedDraft: ModeVersionRecord;
    if (targetDraft) {
      const hashChanged = nextHash !== targetDraft.rulesetHash;
      savedDraft = {
        ...targetDraft,
        ruleSet: ruleSetCopy,
        optionsSchema: nextOptionsSchema,
        rulesSummary: nextSummary,
        rulesetHash: nextHash,
        lastSimHash: hashChanged ? null : targetDraft.lastSimHash,
        lastSimOk: hashChanged ? null : targetDraft.lastSimOk,
        lastSimAt: hashChanged ? null : targetDraft.lastSimAt,
        lastSimReport: hashChanged ? null : structuredClone(targetDraft.lastSimReport),
      };
      modeVersions.set(targetDraft.version, savedDraft);
    } else {
      const nextVersion = this.getMaxVersionSync(input.modeId) + 1;
      savedDraft = {
        modeId: input.modeId,
        version: nextVersion,
        status: 'draft',
        ruleSet: ruleSetCopy,
        optionsSchema: nextOptionsSchema,
        rulesSummary: nextSummary,
        rulesetHash: nextHash,
        changelog: null,
        lastSimHash: null,
        lastSimOk: null,
        lastSimAt: null,
        lastSimReport: null,
        createdAt: input.now,
        publishedAt: null,
      };
      modeVersions.set(nextVersion, savedDraft);
    }

    const updatedMode: ModeRecord = {
      ...mode,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.highlights !== undefined ? { highlights: structuredClone(input.highlights) } : {}),
      updatedAt: input.now,
    };
    this.modes.set(input.modeId, updatedMode);

    return structuredClone(savedDraft);
  }

  async recordSimulation(input: RecordSimulationInput): Promise<ModeVersionRecord> {
    const mode = this.modes.get(input.modeId);
    if (!mode) {
      throw new ModeNotFoundError(input.modeId);
    }

    const modeVersions = this.getOrCreateVersionMap(input.modeId);
    let targetDraft: ModeVersionRecord | null = null;

    if (input.version !== undefined) {
      const explicitTarget = modeVersions.get(input.version);
      if (!explicitTarget) {
        throw new VersionNotFoundError(input.modeId, input.version);
      }
      if (explicitTarget.status === 'published') {
        throw new ImmutableVersionError(input.modeId, input.version);
      }
      targetDraft = explicitTarget;
    } else {
      targetDraft = this.findDraftSync(input.modeId);
      if (!targetDraft) {
        throw new DraftNotFoundError(input.modeId);
      }
    }

    const updated: ModeVersionRecord = {
      ...targetDraft,
      lastSimHash: input.simHash,
      lastSimOk: input.ok,
      lastSimAt: input.now,
      lastSimReport: structuredClone(input.report),
    };
    modeVersions.set(targetDraft.version, updated);

    return structuredClone(updated);
  }

  async publishDraft(
    input: PublishDraftInput,
  ): Promise<{ mode: ModeRecord; version: ModeVersionRecord }> {
    const mode = this.modes.get(input.modeId);
    if (!mode) {
      throw new ModeNotFoundError(input.modeId);
    }

    const draft = this.findDraftSync(input.modeId);
    if (!draft) {
      throw new DraftNotFoundError(input.modeId);
    }
    if (draft.status !== 'draft') {
      throw new ImmutableVersionError(input.modeId, draft.version);
    }

    const published: ModeVersionRecord = {
      ...draft,
      status: 'published',
      changelog: input.changelog,
      publishedAt: input.now,
    };
    this.getOrCreateVersionMap(input.modeId).set(draft.version, published);

    const updatedMode: ModeRecord = {
      ...mode,
      publishedVersion: draft.version,
      updatedAt: input.now,
    };
    this.modes.set(input.modeId, updatedMode);

    return {
      mode: structuredClone(updatedMode),
      version: structuredClone(published),
    };
  }

  async restoreVersionAsDraft(input: RestoreVersionInput): Promise<ModeVersionRecord> {
    const mode = this.modes.get(input.modeId);
    if (!mode) {
      throw new ModeNotFoundError(input.modeId);
    }

    const modeVersions = this.getOrCreateVersionMap(input.modeId);
    const source = modeVersions.get(input.sourceVersion);
    if (!source) {
      throw new VersionNotFoundError(input.modeId, input.sourceVersion);
    }

    const existingDraft = this.findDraftSync(input.modeId);
    const draftVersionNumber = existingDraft
      ? existingDraft.version
      : this.getMaxVersionSync(input.modeId) + 1;

    const restoredDraft: ModeVersionRecord = {
      modeId: input.modeId,
      version: draftVersionNumber,
      status: 'draft',
      ruleSet: structuredClone(source.ruleSet),
      optionsSchema: structuredClone(source.optionsSchema),
      rulesSummary: structuredClone(source.rulesSummary),
      rulesetHash: source.rulesetHash,
      changelog: null,
      lastSimHash: null,
      lastSimOk: null,
      lastSimAt: null,
      lastSimReport: null,
      createdAt: existingDraft ? existingDraft.createdAt : input.now,
      publishedAt: null,
    };

    modeVersions.set(draftVersionNumber, restoredDraft);
    this.modes.set(input.modeId, { ...mode, updatedAt: input.now });

    return structuredClone(restoredDraft);
  }

  async setModeStatus(modeId: ModeId, status: ModeStatus, now: number): Promise<ModeRecord> {
    const mode = this.modes.get(modeId);
    if (!mode) {
      throw new ModeNotFoundError(modeId);
    }

    const updated: ModeRecord = {
      ...mode,
      status,
      updatedAt: now,
    };
    this.modes.set(modeId, updated);
    return structuredClone(updated);
  }

  async appendAudit(input: AppendAuditInput): Promise<AdminAuditRecord> {
    const record: AdminAuditRecord = {
      id: this.nextAuditId++,
      action: input.action,
      targetModeId: input.targetModeId ?? null,
      targetVersion: input.targetVersion ?? null,
      details: input.details ? structuredClone(input.details) : null,
      actorIp: input.actorIp ?? null,
      createdAt: input.now,
    };
    this.auditLog.push(record);
    return structuredClone(record);
  }

  async listAudit(limit = DEFAULT_AUDIT_LIMIT): Promise<AdminAuditRecord[]> {
    if (limit <= 0) {
      return [];
    }
    return this.auditLog
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)
      .slice(0, limit)
      .map((entry) => structuredClone(entry));
  }

  private getOrCreateVersionMap(modeId: ModeId): Map<number, ModeVersionRecord> {
    let map = this.versions.get(modeId);
    if (!map) {
      map = new Map<number, ModeVersionRecord>();
      this.versions.set(modeId, map);
    }
    return map;
  }

  private findDraftSync(modeId: ModeId): ModeVersionRecord | null {
    const modeVersions = this.versions.get(modeId);
    if (!modeVersions) {
      return null;
    }
    for (const version of modeVersions.values()) {
      if (version.status === 'draft') {
        return version;
      }
    }
    return null;
  }

  private getMaxVersionSync(modeId: ModeId): number {
    const modeVersions = this.versions.get(modeId);
    if (!modeVersions) {
      return 0;
    }
    let max = 0;
    for (const version of modeVersions.keys()) {
      if (version > max) {
        max = version;
      }
    }
    return max;
  }
}
