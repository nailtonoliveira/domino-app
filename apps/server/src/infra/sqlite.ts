import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLRow, type StatementSync } from 'node:sqlite';
import type { ModeId, RoomCode, RoomOptionValues, RoomStatus } from '@domino/protocol';
import type { GameConfig, Seat } from '@domino/rules';
import { RoomCodeExistsError } from './memory.js';
import type {
  AddPlayerAtomicResult,
  AddPlayerInput,
  ChatMessageRecord,
  CreateRoomInput,
  GameSnapshotRecord,
  PlayerRecord,
  Repository,
  RoomRecord,
  StoredGameState,
  UpdatePlayerPatch,
  UpdateRoomPatch,
} from './repository.js';

const ALL_SEATS: readonly Seat[] = [0, 1, 2, 3];

interface Migration {
  readonly version: number;
  readonly sql: string;
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS rooms (
        code TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        host_seat INTEGER NOT NULL,
        password_hash TEXT,
        config_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_activity_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS players (
        token_hash TEXT PRIMARY KEY,
        room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
        seat INTEGER NOT NULL,
        nickname TEXT NOT NULL,
        connected INTEGER NOT NULL,
        joined_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_players_token_hash ON players(token_hash);
      CREATE INDEX IF NOT EXISTS idx_players_room_code ON players(room_code);

      CREATE TABLE IF NOT EXISTS game_snapshots (
        room_code TEXT PRIMARY KEY REFERENCES rooms(code) ON DELETE CASCADE,
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
        seat INTEGER NOT NULL,
        nickname TEXT NOT NULL,
        text TEXT NOT NULL,
        ts INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_messages_room_code ON chat_messages(room_code);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS game_modes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        highlights_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
        published_version INTEGER,
        is_seed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_game_modes_status ON game_modes(status);

      CREATE TABLE IF NOT EXISTS game_mode_versions (
        mode_id TEXT NOT NULL REFERENCES game_modes(id),
        version INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('draft', 'published')),
        ruleset_json TEXT NOT NULL,
        options_schema_json TEXT NOT NULL,
        rules_summary_json TEXT NOT NULL,
        ruleset_hash TEXT NOT NULL,
        changelog TEXT,
        last_sim_hash TEXT,
        last_sim_ok INTEGER,
        last_sim_at INTEGER,
        last_sim_report_json TEXT,
        created_at INTEGER NOT NULL,
        published_at INTEGER,
        PRIMARY KEY (mode_id, version)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_game_mode_versions_single_draft
        ON game_mode_versions(mode_id)
        WHERE status = 'draft';

      CREATE INDEX IF NOT EXISTS idx_game_mode_versions_status
        ON game_mode_versions(mode_id, status);

      CREATE TRIGGER IF NOT EXISTS trg_game_mode_versions_immutable_update
      BEFORE UPDATE ON game_mode_versions
      FOR EACH ROW
      WHEN OLD.status = 'published'
      BEGIN
        SELECT RAISE(ABORT, 'IMMUTABLE_VERSION');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_game_mode_versions_immutable_delete
      BEFORE DELETE ON game_mode_versions
      FOR EACH ROW
      WHEN OLD.status = 'published'
      BEGIN
        SELECT RAISE(ABORT, 'IMMUTABLE_VERSION');
      END;

      CREATE TABLE IF NOT EXISTS admin_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        target_mode_id TEXT,
        target_version INTEGER,
        details_json TEXT,
        actor_ip TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created_at
        ON admin_audit_log(created_at DESC, id DESC);

      ALTER TABLE rooms ADD COLUMN mode_id TEXT;
      ALTER TABLE rooms ADD COLUMN mode_version INTEGER;
      ALTER TABLE rooms ADD COLUMN options_json TEXT;
    `,
  },
];

function normalizeNicknameKey(nickname: string): string {
  return nickname.trim().toLowerCase();
}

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

const LEGACY_FALLBACK_MODE_ID = 'cinco-pontos-mvp' as ModeId;
const LEGACY_FALLBACK_MODE_VERSION = 1;
const VALID_LEGACY_META_VALUES = new Set(['50', '100', '150', '200']);

function deriveLegacyRoomMode(config: unknown): {
  modeId: ModeId;
  modeVersion: number;
  options: RoomOptionValues;
} {
  const raw =
    typeof config === 'object' && config !== null ? (config as Record<string, unknown>) : {};
  const drawEnabled = Boolean(raw.drawEnabled);
  const rawTarget = raw.targetPoints;
  const candidateMeta =
    typeof rawTarget === 'number' && Number.isFinite(rawTarget)
      ? String(rawTarget)
      : typeof rawTarget === 'string' && rawTarget.trim() !== ''
        ? rawTarget.trim()
        : '100';
  const meta = VALID_LEGACY_META_VALUES.has(candidateMeta) ? candidateMeta : '100';

  return {
    modeId: LEGACY_FALLBACK_MODE_ID,
    modeVersion: LEGACY_FALLBACK_MODE_VERSION,
    options: {
      compra: drawEnabled,
      meta,
    },
  };
}

function toRoomRecord(row: SQLRow): RoomRecord {
  const config = JSON.parse(String(row.config_json)) as GameConfig;
  const legacy = row.mode_id === null ? deriveLegacyRoomMode(config) : null;

  return {
    code: String(row.code) as RoomCode,
    status: String(row.status) as RoomStatus,
    hostSeat: Number(row.host_seat) as Seat,
    passwordHash: row.password_hash === null ? null : String(row.password_hash),
    modeId: legacy ? legacy.modeId : (String(row.mode_id) as ModeId),
    modeVersion:
      row.mode_version === null
        ? (legacy ? legacy.modeVersion : null)
        : Number(row.mode_version),
    options:
      row.options_json === null
        ? (legacy ? legacy.options : null)
        : (JSON.parse(String(row.options_json)) as RoomOptionValues),
    config,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    lastActivityAt: Number(row.last_activity_at),
  };
}

function toPlayerRecord(row: SQLRow): PlayerRecord {
  return {
    roomCode: String(row.room_code) as RoomCode,
    seat: Number(row.seat) as Seat,
    nickname: String(row.nickname),
    tokenHash: String(row.token_hash),
    connected: Number(row.connected) !== 0,
    joinedAt: Number(row.joined_at),
    lastSeenAt: Number(row.last_seen_at),
  };
}

function toGameSnapshotRecord(row: SQLRow): GameSnapshotRecord {
  return {
    roomCode: String(row.room_code) as RoomCode,
    state: JSON.parse(String(row.state_json)) as StoredGameState,
    updatedAt: Number(row.updated_at),
  };
}

function toChatMessageRecord(row: SQLRow): ChatMessageRecord {
  return {
    id: String(row.id),
    roomCode: String(row.room_code) as RoomCode,
    seat: Number(row.seat) as Seat,
    nickname: String(row.nickname),
    text: String(row.text),
    ts: Number(row.ts),
  };
}

/**
 * SQLite-backed `Repository` using Node's built-in `node:sqlite` (`DatabaseSync`),
 * WAL journal mode, foreign-key cascades, and versioned schema migrations.
 */
export class SqliteRepository implements Repository {
  private readonly db: DatabaseSync;

  private readonly insertRoomStmt: StatementSync;
  private readonly selectRoomStmt: StatementSync;
  private readonly updateRoomStmt: StatementSync;
  private readonly deleteRoomStmt: StatementSync;
  private readonly listRoomsStmt: StatementSync;
  private readonly countRoomsStmt: StatementSync;
  private readonly touchRoomActivityStmt: StatementSync;

  private readonly insertPlayerStmt: StatementSync;
  private readonly selectPlayersByRoomStmt: StatementSync;
  private readonly selectPlayerByTokenStmt: StatementSync;
  private readonly updatePlayerStmt: StatementSync;
  private readonly deletePlayerByTokenStmt: StatementSync;

  private readonly upsertSnapshotStmt: StatementSync;
  private readonly selectSnapshotStmt: StatementSync;
  private readonly deleteSnapshotStmt: StatementSync;

  private readonly insertChatStmt: StatementSync;
  private readonly selectChatsByRoomStmt: StatementSync;
  private readonly deleteChatsByRoomStmt: StatementSync;

  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:' && !dbPath.startsWith('file::memory:')) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.runMigrations();
    this.ensureLegacyRoomsBackfilled();

    this.insertRoomStmt = this.db.prepare(
      `INSERT INTO rooms (code, status, host_seat, password_hash, mode_id, mode_version, options_json, config_json, created_at, updated_at, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.selectRoomStmt = this.db.prepare(
      `SELECT code, status, host_seat, password_hash, mode_id, mode_version, options_json, config_json, created_at, updated_at, last_activity_at
       FROM rooms WHERE code = ?`,
    );
    this.updateRoomStmt = this.db.prepare(
      `UPDATE rooms
       SET status = ?, host_seat = ?, password_hash = ?, mode_id = ?, mode_version = ?, options_json = ?, config_json = ?, updated_at = ?, last_activity_at = ?
       WHERE code = ?`,
    );
    this.deleteRoomStmt = this.db.prepare(`DELETE FROM rooms WHERE code = ?`);
    this.listRoomsStmt = this.db.prepare(
      `SELECT code, status, host_seat, password_hash, mode_id, mode_version, options_json, config_json, created_at, updated_at, last_activity_at
       FROM rooms ORDER BY created_at ASC, code ASC`,
    );
    this.countRoomsStmt = this.db.prepare(`SELECT COUNT(*) AS count FROM rooms`);
    this.touchRoomActivityStmt = this.db.prepare(
      `UPDATE rooms SET updated_at = ?, last_activity_at = ? WHERE code = ?`,
    );

    this.insertPlayerStmt = this.db.prepare(
      `INSERT INTO players (token_hash, room_code, seat, nickname, connected, joined_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    this.selectPlayersByRoomStmt = this.db.prepare(
      `SELECT token_hash, room_code, seat, nickname, connected, joined_at, last_seen_at
       FROM players WHERE room_code = ? ORDER BY seat ASC`,
    );
    this.selectPlayerByTokenStmt = this.db.prepare(
      `SELECT token_hash, room_code, seat, nickname, connected, joined_at, last_seen_at
       FROM players WHERE token_hash = ?`,
    );
    this.updatePlayerStmt = this.db.prepare(
      `UPDATE players SET seat = ?, nickname = ?, connected = ?, last_seen_at = ? WHERE token_hash = ?`,
    );
    this.deletePlayerByTokenStmt = this.db.prepare(`DELETE FROM players WHERE token_hash = ?`);

    this.upsertSnapshotStmt = this.db.prepare(
      `INSERT INTO game_snapshots (room_code, state_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(room_code) DO UPDATE SET
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`,
    );
    this.selectSnapshotStmt = this.db.prepare(
      `SELECT room_code, state_json, updated_at FROM game_snapshots WHERE room_code = ?`,
    );
    this.deleteSnapshotStmt = this.db.prepare(`DELETE FROM game_snapshots WHERE room_code = ?`);

    this.insertChatStmt = this.db.prepare(
      `INSERT INTO chat_messages (id, room_code, seat, nickname, text, ts)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    this.selectChatsByRoomStmt = this.db.prepare(
      `SELECT id, room_code, seat, nickname, text, ts
       FROM chat_messages WHERE room_code = ? ORDER BY ts ASC, rowid ASC`,
    );
    this.deleteChatsByRoomStmt = this.db.prepare(`DELETE FROM chat_messages WHERE room_code = ?`);
  }

  /** Returns the highest applied schema migration version. */
  getSchemaVersion(): number {
    const row = this.db.prepare(`SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations`).get();
    return row ? Number(row.version) : 0;
  }

  /** Returns the underlying SQLite database handle for sibling repositories sharing migrations. */
  getDatabase(): DatabaseSync {
    return this.db;
  }

  /** Closes the underlying SQLite database handle if open. */
  close(): void {
    if (this.db.isOpen) {
      this.db.close();
    }
  }

  async createRoom(input: CreateRoomInput): Promise<RoomRecord> {
    const configCopy = structuredClone(input.config);
    const configJson = JSON.stringify(configCopy);
    const legacy = input.modeId == null ? deriveLegacyRoomMode(configCopy) : null;
    const modeId = input.modeId ?? legacy!.modeId;
    const modeVersion =
      input.modeVersion !== undefined && input.modeVersion !== null
        ? input.modeVersion
        : (legacy ? legacy.modeVersion : null);
    const optionsCopy =
      input.options !== undefined && input.options !== null
        ? structuredClone(input.options)
        : (legacy ? legacy.options : null);
    const optionsJson = optionsCopy === null ? null : JSON.stringify(optionsCopy);

    try {
      this.insertRoomStmt.run(
        input.code,
        input.status,
        input.hostSeat,
        input.passwordHash,
        modeId,
        modeVersion,
        optionsJson,
        configJson,
        input.now,
        input.now,
        input.now,
      );
    } catch (err) {
      if (isSqliteUniqueConstraintError(err)) {
        throw new RoomCodeExistsError(input.code);
      }
      throw err;
    }

    return {
      code: input.code,
      status: input.status,
      hostSeat: input.hostSeat,
      passwordHash: input.passwordHash,
      modeId,
      modeVersion,
      options: optionsCopy,
      config: configCopy,
      createdAt: input.now,
      updatedAt: input.now,
      lastActivityAt: input.now,
    };
  }

  async getRoom(code: RoomCode): Promise<RoomRecord | null> {
    const row = this.selectRoomStmt.get(code);
    return row ? toRoomRecord(row) : null;
  }

  async updateRoom(code: RoomCode, patch: UpdateRoomPatch): Promise<RoomRecord | null> {
    return this.runInTransaction(() => {
      const existingRow = this.selectRoomStmt.get(code);
      if (!existingRow) {
        return null;
      }

      const existing = toRoomRecord(existingRow);
      const nextStatus = patch.status ?? existing.status;
      const nextHostSeat = patch.hostSeat ?? existing.hostSeat;
      const nextPasswordHash =
        patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash;
      const nextModeId = patch.modeId !== undefined ? patch.modeId : existing.modeId;
      const nextModeVersion =
        patch.modeVersion !== undefined ? patch.modeVersion : existing.modeVersion;
      const nextOptions =
        patch.options !== undefined
          ? patch.options === null
            ? null
            : structuredClone(patch.options)
          : existing.options;
      const nextOptionsJson = nextOptions === null ? null : JSON.stringify(nextOptions);
      const nextConfig =
        patch.config !== undefined ? structuredClone(patch.config) : existing.config;
      const nextUpdatedAt = patch.updatedAt;
      const nextLastActivityAt = patch.lastActivityAt ?? existing.lastActivityAt;

      this.updateRoomStmt.run(
        nextStatus,
        nextHostSeat,
        nextPasswordHash,
        nextModeId,
        nextModeVersion,
        nextOptionsJson,
        JSON.stringify(nextConfig),
        nextUpdatedAt,
        nextLastActivityAt,
        code,
      );

      return {
        code: existing.code,
        status: nextStatus,
        hostSeat: nextHostSeat,
        passwordHash: nextPasswordHash,
        modeId: nextModeId,
        modeVersion: nextModeVersion,
        options: nextOptions,
        config: nextConfig,
        createdAt: existing.createdAt,
        updatedAt: nextUpdatedAt,
        lastActivityAt: nextLastActivityAt,
      };
    });
  }

  async deleteRoom(code: RoomCode): Promise<boolean> {
    const result = this.deleteRoomStmt.run(code);
    return Number(result.changes) > 0;
  }

  async listRooms(): Promise<RoomRecord[]> {
    return this.listRoomsStmt.all().map(toRoomRecord);
  }

  async countRooms(): Promise<number> {
    const row = this.countRoomsStmt.get();
    return row ? Number(row.count) : 0;
  }

  async addPlayerAtomic(input: AddPlayerInput): Promise<AddPlayerAtomicResult> {
    return this.runInTransaction(() => {
      const roomRow = this.selectRoomStmt.get(input.roomCode);
      if (!roomRow) {
        return { ok: false, reason: 'ROOM_NOT_FOUND' };
      }

      const room = toRoomRecord(roomRow);
      if (room.status !== 'lobby') {
        return { ok: false, reason: 'GAME_ALREADY_STARTED' };
      }

      const roomPlayers = this.selectPlayersByRoomStmt.all(input.roomCode).map(toPlayerRecord);
      const desiredNameKey = normalizeNicknameKey(input.nickname);

      for (const existing of roomPlayers) {
        if (normalizeNicknameKey(existing.nickname) === desiredNameKey) {
          return { ok: false, reason: 'NICKNAME_TAKEN' };
        }
      }

      const occupiedSeats = new Set<Seat>(roomPlayers.map((player) => player.seat));
      let assignedSeat: Seat | undefined;

      if (input.preferredSeat !== undefined && !occupiedSeats.has(input.preferredSeat)) {
        assignedSeat = input.preferredSeat;
      } else {
        assignedSeat = ALL_SEATS.find((seat) => !occupiedSeats.has(seat));
      }

      if (assignedSeat === undefined) {
        return { ok: false, reason: 'ROOM_FULL' };
      }

      const trimmedNickname = input.nickname.trim();
      const connected = input.connected ?? false;

      this.insertPlayerStmt.run(
        input.tokenHash,
        input.roomCode,
        assignedSeat,
        trimmedNickname,
        connected ? 1 : 0,
        input.now,
        input.now,
      );

      this.touchRoomActivityStmt.run(input.now, input.now, input.roomCode);

      const player: PlayerRecord = {
        roomCode: input.roomCode,
        seat: assignedSeat,
        nickname: trimmedNickname,
        tokenHash: input.tokenHash,
        connected,
        joinedAt: input.now,
        lastSeenAt: input.now,
      };

      const updatedRoom: RoomRecord = {
        ...room,
        updatedAt: input.now,
        lastActivityAt: input.now,
      };

      return { ok: true, player, room: updatedRoom };
    });
  }

  async getPlayersByRoom(code: RoomCode): Promise<PlayerRecord[]> {
    return this.selectPlayersByRoomStmt.all(code).map(toPlayerRecord);
  }

  async getPlayerByTokenHash(tokenHash: string): Promise<PlayerRecord | null> {
    const row = this.selectPlayerByTokenStmt.get(tokenHash);
    return row ? toPlayerRecord(row) : null;
  }

  async updatePlayerByTokenHash(
    tokenHash: string,
    patch: UpdatePlayerPatch,
  ): Promise<PlayerRecord | null> {
    return this.runInTransaction(() => {
      const existingRow = this.selectPlayerByTokenStmt.get(tokenHash);
      if (!existingRow) {
        return null;
      }

      const existing = toPlayerRecord(existingRow);
      const nextSeat = patch.seat ?? existing.seat;
      const nextNickname = patch.nickname !== undefined ? patch.nickname.trim() : existing.nickname;
      const nextConnected = patch.connected ?? existing.connected;
      const nextLastSeenAt = patch.lastSeenAt ?? existing.lastSeenAt;

      this.updatePlayerStmt.run(
        nextSeat,
        nextNickname,
        nextConnected ? 1 : 0,
        nextLastSeenAt,
        tokenHash,
      );

      return {
        roomCode: existing.roomCode,
        seat: nextSeat,
        nickname: nextNickname,
        tokenHash: existing.tokenHash,
        connected: nextConnected,
        joinedAt: existing.joinedAt,
        lastSeenAt: nextLastSeenAt,
      };
    });
  }

  async removePlayerByTokenHash(tokenHash: string): Promise<boolean> {
    const result = this.deletePlayerByTokenStmt.run(tokenHash);
    return Number(result.changes) > 0;
  }

  async saveGameSnapshot(
    roomCode: RoomCode,
    state: StoredGameState,
    updatedAt: number,
  ): Promise<void> {
    this.upsertSnapshotStmt.run(roomCode, JSON.stringify(state), updatedAt);
  }

  async getGameSnapshot(roomCode: RoomCode): Promise<GameSnapshotRecord | null> {
    const row = this.selectSnapshotStmt.get(roomCode);
    return row ? toGameSnapshotRecord(row) : null;
  }

  async deleteGameSnapshot(roomCode: RoomCode): Promise<boolean> {
    const result = this.deleteSnapshotStmt.run(roomCode);
    return Number(result.changes) > 0;
  }

  async saveChatMessage(message: ChatMessageRecord): Promise<void> {
    this.insertChatStmt.run(
      message.id,
      message.roomCode,
      message.seat,
      message.nickname,
      message.text,
      message.ts,
    );
  }

  async getChatMessages(roomCode: RoomCode): Promise<ChatMessageRecord[]> {
    return this.selectChatsByRoomStmt.all(roomCode).map(toChatMessageRecord);
  }

  async deleteChatMessages(roomCode: RoomCode): Promise<void> {
    this.deleteChatsByRoomStmt.run(roomCode);
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
    `);

    const appliedRows = this.db.prepare(`SELECT version FROM schema_migrations`).all();
    const applied = new Set<number>(appliedRows.map((row) => Number(row.version)));
    const insertMigration = this.db.prepare(
      `INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
    );

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) {
        continue;
      }
      this.runInTransaction(() => {
        this.db.exec(migration.sql);
        if (migration.version === 2) {
          this.backfillLegacyRoomsInTx();
        }
        insertMigration.run(migration.version, Date.now());
      });
    }
  }

  private ensureLegacyRoomsBackfilled(): void {
    const pending = this.db
      .prepare(`SELECT 1 FROM rooms WHERE mode_id IS NULL LIMIT 1`)
      .get();
    if (!pending) {
      return;
    }
    this.runInTransaction(() => {
      this.backfillLegacyRoomsInTx();
    });
  }

  private backfillLegacyRoomsInTx(): void {
    const legacyRows = this.db
      .prepare(`SELECT code, config_json FROM rooms WHERE mode_id IS NULL`)
      .all();
    if (legacyRows.length === 0) {
      return;
    }

    const updateStmt = this.db.prepare(
      `UPDATE rooms SET mode_id = ?, mode_version = ?, options_json = ? WHERE code = ? AND mode_id IS NULL`,
    );

    for (const row of legacyRows) {
      let parsedConfig: unknown = null;
      try {
        parsedConfig = JSON.parse(String(row.config_json));
      } catch {
        parsedConfig = null;
      }
      const legacy = deriveLegacyRoomMode(parsedConfig);
      updateStmt.run(
        legacy.modeId,
        legacy.modeVersion,
        JSON.stringify(legacy.options),
        String(row.code),
      );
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
