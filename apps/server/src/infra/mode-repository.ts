import { createHash } from 'node:crypto';
import type {
  AdminAuditAction,
  AdminModeStatus,
  AdminModeVersionState,
  ModeId,
  RoomOptionPublic,
  SimulationReport,
} from '@domino/protocol';
import type { RuleSet } from '@domino/rules';

export type ModeStatus = AdminModeStatus;
export type ModeVersionStatus = AdminModeVersionState;

/** Error thrown when attempting to modify or delete a published mode version. */
export class ImmutableVersionError extends Error {
  readonly code = 'IMMUTABLE_VERSION' as const;

  constructor(modeId: ModeId, version: number, message?: string) {
    super(message ?? `Published version ${version} of mode "${modeId}" is immutable.`);
    this.name = 'ImmutableVersionError';
  }
}

/** Error thrown when attempting to create a mode whose ID already exists. */
export class ModeExistsError extends Error {
  readonly code = 'MODE_EXISTS' as const;

  constructor(modeId: ModeId) {
    super(`Game mode "${modeId}" already exists.`);
    this.name = 'ModeExistsError';
  }
}

/** Error thrown when a requested game mode cannot be found. */
export class ModeNotFoundError extends Error {
  readonly code = 'MODE_NOT_FOUND' as const;

  constructor(modeId: ModeId) {
    super(`Game mode "${modeId}" was not found.`);
    this.name = 'ModeNotFoundError';
  }
}

/** Error thrown when a requested mode version cannot be found. */
export class VersionNotFoundError extends Error {
  readonly code = 'VERSION_NOT_FOUND' as const;

  constructor(modeId: ModeId, version: number) {
    super(`Version ${version} of game mode "${modeId}" was not found.`);
    this.name = 'VersionNotFoundError';
  }
}

/** Error thrown when an operation requires an active draft for a mode without one. */
export class DraftNotFoundError extends Error {
  readonly code = 'DRAFT_NOT_FOUND' as const;

  constructor(modeId: ModeId) {
    super(`Game mode "${modeId}" has no active draft.`);
    this.name = 'DraftNotFoundError';
  }
}

/** Persisted game mode metadata record. */
export interface ModeRecord {
  id: ModeId;
  name: string;
  description: string;
  highlights: string[];
  status: ModeStatus;
  publishedVersion: number | null;
  isSeed: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Persisted version record (draft or immutable published snapshot) for a game mode. */
export interface ModeVersionRecord {
  modeId: ModeId;
  version: number;
  status: ModeVersionStatus;
  ruleSet: RuleSet;
  optionsSchema: RoomOptionPublic[];
  rulesSummary: string[];
  rulesetHash: string;
  changelog: string | null;
  lastSimHash: string | null;
  lastSimOk: boolean | null;
  lastSimAt: number | null;
  lastSimReport: SimulationReport | null;
  createdAt: number;
  publishedAt: number | null;
}

/** Mode metadata combined with whether an editable draft currently exists. */
export interface ModeAdminListItem extends ModeRecord {
  hasDraft: boolean;
}

/** Active mode paired with its current published version for public discovery endpoints. */
export interface PublicModeItem {
  mode: ModeRecord;
  publishedVersion: ModeVersionRecord;
}

/** Persisted admin audit log entry. */
export interface AdminAuditRecord {
  id: number;
  action: AdminAuditAction;
  targetModeId: ModeId | null;
  targetVersion: number | null;
  details: Record<string, unknown> | null;
  actorIp: string | null;
  createdAt: number;
}

export interface CreateModeInput {
  id: ModeId;
  name: string;
  description: string;
  highlights?: string[];
  ruleSet: RuleSet;
  rulesSummary: string[];
  optionsSchema?: RoomOptionPublic[];
  initialState?: ModeVersionStatus;
  changelog?: string | null;
  isSeed?: boolean;
  now: number;
}

export interface CloneModeInput {
  sourceModeId: ModeId;
  sourceVersion: number;
  newId: ModeId;
  name: string;
  description: string;
  highlights?: string[];
  now: number;
}

export interface SaveDraftInput {
  modeId: ModeId;
  ruleSet: RuleSet;
  rulesSummary: string[];
  optionsSchema?: RoomOptionPublic[];
  highlights?: string[];
  name?: string;
  description?: string;
  targetVersion?: number;
  now: number;
}

export interface RecordSimulationInput {
  modeId: ModeId;
  version?: number;
  simHash: string;
  ok: boolean;
  report: SimulationReport;
  now: number;
}

export interface PublishDraftInput {
  modeId: ModeId;
  changelog: string;
  now: number;
}

export interface RestoreVersionInput {
  modeId: ModeId;
  sourceVersion: number;
  now: number;
}

export interface AppendAuditInput {
  action: AdminAuditAction;
  targetModeId?: ModeId | null;
  targetVersion?: number | null;
  details?: Record<string, unknown> | null;
  actorIp?: string | null;
  now: number;
}

/** Strips admin-only `binds` from a RuleSet's `roomOptions` to produce public option schemas. */
export function extractPublicOptions(ruleSet: RuleSet): RoomOptionPublic[] {
  return ruleSet.roomOptions.map((opt) => {
    const base = {
      key: opt.key,
      label: opt.label,
      ...(opt.help !== undefined ? { help: opt.help } : {}),
    };

    if (opt.type === 'boolean') {
      return { ...base, type: 'boolean' as const, default: opt.default };
    }
    if (opt.type === 'enum') {
      return {
        ...base,
        type: 'enum' as const,
        default: opt.default,
        choices: opt.choices.map((choice) => ({ value: choice.value, label: choice.label })),
      };
    }
    return {
      ...base,
      type: 'number' as const,
      default: opt.default,
      ...(opt.min !== undefined ? { min: opt.min } : {}),
      ...(opt.max !== undefined ? { max: opt.max } : {}),
      ...(opt.step !== undefined ? { step: opt.step } : {}),
    };
  });
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeJson(entry);
      }
    }
    return sorted;
  }
  return value;
}

/** Computes a deterministic SHA-256 hex digest of a RuleSet using canonical key ordering. */
export function computeRuleSetHash(ruleSet: RuleSet): string {
  const canonical = JSON.stringify(canonicalizeJson(ruleSet));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Storage contract for game modes, versioned rulesets, drafts, and admin audit logs. */
export interface ModeRepository {
  listPublicModes(): Promise<PublicModeItem[]>;
  listAllModes(): Promise<ModeAdminListItem[]>;
  getMode(modeId: ModeId): Promise<ModeRecord | null>;
  getPublishedVersion(modeId: ModeId, version?: number): Promise<ModeVersionRecord | null>;
  getVersion(modeId: ModeId, version: number): Promise<ModeVersionRecord | null>;
  getDraft(modeId: ModeId): Promise<ModeVersionRecord | null>;
  listVersions(modeId: ModeId): Promise<ModeVersionRecord[]>;

  createMode(input: CreateModeInput): Promise<{ mode: ModeRecord; version: ModeVersionRecord }>;
  cloneMode(input: CloneModeInput): Promise<{ mode: ModeRecord; draft: ModeVersionRecord }>;
  saveDraft(input: SaveDraftInput): Promise<ModeVersionRecord>;
  recordSimulation(input: RecordSimulationInput): Promise<ModeVersionRecord>;
  publishDraft(input: PublishDraftInput): Promise<{ mode: ModeRecord; version: ModeVersionRecord }>;
  restoreVersionAsDraft(input: RestoreVersionInput): Promise<ModeVersionRecord>;
  setModeStatus(modeId: ModeId, status: ModeStatus, now: number): Promise<ModeRecord>;

  appendAudit(input: AppendAuditInput): Promise<AdminAuditRecord>;
  listAudit(limit?: number): Promise<AdminAuditRecord[]>;
}
