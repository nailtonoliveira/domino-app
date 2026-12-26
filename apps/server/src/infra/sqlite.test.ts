import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RoomCode } from '@domino/protocol';
import { DEFAULT_GAME_CONFIG, type GameState } from '@domino/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '../app.js';
import { loadConfig } from '../config.js';
import { RoomCleanupJob } from './cleanup.js';
import { RoomCodeExistsError } from './memory.js';
import { runRepositoryContractTests } from './repository.contract.js';
import { FakeScheduler } from './scheduler.js';
import { SqliteRepository } from './sqlite.js';

runRepositoryContractTests(
  'SqliteRepository',
  () => new SqliteRepository(':memory:'),
  (repo) => {
    (repo as SqliteRepository).close();
  },
);

function makeTestGameState(seq = 1): GameState {
  return {
    schemaVersion: 1,
    seq,
    phase: 'playing',
    round: 1,
    config: structuredClone(DEFAULT_GAME_CONFIG),
    seatsPresent: [0, 1],
    starterSeat: 0,
    turnSeat: 0,
    hands: {
      0: ['6-6', '5-5'],
      1: ['4-4', '3-3'],
      2: [],
      3: [],
    },
    boneyard: ['0-0'],
    board: { chain: [], ends: null },
    scores: [
      { key: '0', label: 'P1', seats: [0], points: 0 },
      { key: '1', label: 'P2', seats: [1], points: 0 },
    ],
    consecutivePasses: 0,
  };
}

describe('SqliteRepository disk persistence & migrations', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function makeTempDbPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'domino-sqlite-'));
    tempDirs.push(dir);
    return path.join(dir, 'nested', 'domino.sqlite');
  }

  it('creates parent directories, applies v2 migrations, and persists data across close + reopen', async () => {
    const dbPath = makeTempDbPath();
    const code = 'DISK22' as RoomCode;

    const repo1 = new SqliteRepository(dbPath);
    try {
      expect(fs.existsSync(dbPath)).toBe(true);
      expect(repo1.getSchemaVersion()).toBe(2);

      await repo1.createRoom({
        code,
        status: 'playing',
        hostSeat: 0,
        passwordHash: 'scrypt$salt$hash',
        modeId: 'cinco-pontos-familia',
        modeVersion: 1,
        options: { bucho: false, compra: true, meta: '150' },
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: 1000,
      });

      await expect(
        repo1.createRoom({
          code,
          status: 'lobby',
          hostSeat: 0,
          passwordHash: null,
          config: structuredClone(DEFAULT_GAME_CONFIG),
          now: 1001,
        }),
      ).rejects.toBeInstanceOf(RoomCodeExistsError);

      // Temporarily switch back to lobby to add players, then update to playing
      await repo1.updateRoom(code, { status: 'lobby', updatedAt: 1002 });
      const p0 = await repo1.addPlayerAtomic({
        roomCode: code,
        nickname: 'Alice',
        tokenHash: 'tok-alice',
        preferredSeat: 0,
        connected: true,
        now: 1003,
      });
      const p1 = await repo1.addPlayerAtomic({
        roomCode: code,
        nickname: 'Bob',
        tokenHash: 'tok-bob',
        connected: false,
        now: 1004,
      });
      expect(p0.ok && p1.ok).toBe(true);

      // Sequential seat swap must succeed without intermediate unique constraint failure
      await repo1.updatePlayerByTokenHash('tok-alice', { seat: 1 });
      await repo1.updatePlayerByTokenHash('tok-bob', { seat: 0 });
      await repo1.updateRoom(code, { status: 'playing', hostSeat: 1, updatedAt: 1005 });

      await repo1.saveGameSnapshot(code, makeTestGameState(7), 1006);
      await repo1.saveChatMessage({
        id: 'chat-1',
        roomCode: code,
        seat: 1,
        nickname: 'Alice',
        text: 'persist me',
        ts: 1007,
      });
    } finally {
      repo1.close();
    }

    // Reopen from disk and verify full state survived
    const repo2 = new SqliteRepository(dbPath);
    try {
      expect(repo2.getSchemaVersion()).toBe(2);

      const room = await repo2.getRoom(code);
      expect(room).not.toBeNull();
      expect(room?.status).toBe('playing');
      expect(room?.hostSeat).toBe(1);
      expect(room?.passwordHash).toBe('scrypt$salt$hash');
      expect(room?.modeId).toBe('cinco-pontos-familia');
      expect(room?.modeVersion).toBe(1);
      expect(room?.options).toEqual({ bucho: false, compra: true, meta: '150' });

      const players = await repo2.getPlayersByRoom(code);
      expect(players.map((p) => ({ seat: p.seat, nickname: p.nickname, connected: p.connected }))).toEqual([
        { seat: 0, nickname: 'Bob', connected: false },
        { seat: 1, nickname: 'Alice', connected: true },
      ]);

      const snapshot = await repo2.getGameSnapshot(code);
      expect(snapshot?.state.seq).toBe(7);
      expect(snapshot?.updatedAt).toBe(1006);

      const messages = await repo2.getChatMessages(code);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.text).toBe('persist me');
    } finally {
      repo2.close();
    }
  });

  it('upgrades a v1 database to v2 preserving existing rooms with nullable mode columns', async () => {
    const dbPath = makeTempDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    const legacyDb = new DatabaseSync(dbPath);
    try {
      legacyDb.exec(`
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
        INSERT INTO schema_migrations (version, applied_at) VALUES (1, 500);
        CREATE TABLE rooms (
          code TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          host_seat INTEGER NOT NULL,
          password_hash TEXT,
          config_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_activity_at INTEGER NOT NULL
        );
        CREATE TABLE players (
          token_hash TEXT PRIMARY KEY,
          room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
          seat INTEGER NOT NULL,
          nickname TEXT NOT NULL,
          connected INTEGER NOT NULL,
          joined_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL
        );
        CREATE TABLE game_snapshots (
          room_code TEXT PRIMARY KEY REFERENCES rooms(code) ON DELETE CASCADE,
          state_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE chat_messages (
          id TEXT PRIMARY KEY,
          room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
          seat INTEGER NOT NULL,
          nickname TEXT NOT NULL,
          text TEXT NOT NULL,
          ts INTEGER NOT NULL
        );
      `);
      legacyDb
        .prepare(
          `INSERT INTO rooms (code, status, host_seat, password_hash, config_json, created_at, updated_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('LEGC22', 'lobby', 0, null, JSON.stringify(DEFAULT_GAME_CONFIG), 500, 500, 500);
    } finally {
      legacyDb.close();
    }

    const upgraded = new SqliteRepository(dbPath);
    try {
      expect(upgraded.getSchemaVersion()).toBe(2);
      const room = await upgraded.getRoom('LEGC22' as RoomCode);
      expect(room).not.toBeNull();
      expect(room?.code).toBe('LEGC22');
      expect(room?.config).toEqual(DEFAULT_GAME_CONFIG);

      const rawRoom = upgraded
        .getDatabase()
        .prepare(`SELECT mode_id, mode_version, options_json FROM rooms WHERE code = ?`)
        .get('LEGC22');
      expect(rawRoom).toEqual({ mode_id: null, mode_version: null, options_json: null });
    } finally {
      upgraded.close();
    }
  });
});

describe('RoomCleanupJob', () => {
  it('deletes empty lobbies after 10 min and any room past ROOM_RETENTION_HOURS with cascades', async () => {
    const t0 = 1_700_000_000_000;
    const scheduler = new FakeScheduler(t0);
    const repo = new SqliteRepository(':memory:');
    const deletedCodes: RoomCode[] = [];

    const cleanup = new RoomCleanupJob({
      repo,
      scheduler,
      config: { roomRetentionHours: 24 },
      onRoomDeleted: (code) => {
        deletedCodes.push(code);
      },
    });

    try {
      // 1. Empty lobby (unconnected player) -> deleted after 10 min
      const emptyLobby = 'EMPT22' as RoomCode;
      await repo.createRoom({
        code: emptyLobby,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: null,
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: t0,
      });
      await repo.addPlayerAtomic({
        roomCode: emptyLobby,
        nickname: 'Ghost',
        tokenHash: 'tok-empty',
        connected: false,
        now: t0,
      });
      await repo.saveChatMessage({
        id: 'c-empty',
        roomCode: emptyLobby,
        seat: 0,
        nickname: 'Ghost',
        text: 'bye',
        ts: t0,
      });

      // 2. Active lobby with a connected player -> preserved past 10 min, deleted at 24h
      const activeLobby = 'ACTV22' as RoomCode;
      await repo.createRoom({
        code: activeLobby,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: null,
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: t0,
      });
      await repo.addPlayerAtomic({
        roomCode: activeLobby,
        nickname: 'Alice',
        tokenHash: 'tok-active',
        connected: true,
        now: t0,
      });

      // 3. Playing room with snapshot -> preserved past 10 min, deleted at 24h
      const playingRoom = 'PLAY22' as RoomCode;
      await repo.createRoom({
        code: playingRoom,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: null,
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: t0,
      });
      await repo.addPlayerAtomic({
        roomCode: playingRoom,
        nickname: 'Bob',
        tokenHash: 'tok-playing',
        connected: false,
        now: t0,
      });
      await repo.updateRoom(playingRoom, { status: 'playing', updatedAt: t0, lastActivityAt: t0 });
      await repo.saveGameSnapshot(playingRoom, makeTestGameState(3), t0);

      cleanup.start();
      expect(scheduler.pendingCount()).toBe(1);

      // 9m 59s -> nothing deleted yet
      scheduler.advanceBy(9 * 60_000 + 59_000);
      await cleanup.flush();
      expect(await repo.countRooms()).toBe(3);
      expect(deletedCodes).toEqual([]);

      // +1s (10 min total) -> empty lobby deleted and cascaded; others remain
      scheduler.advanceBy(1_000);
      await cleanup.flush();
      expect(deletedCodes).toEqual([emptyLobby]);
      expect(await repo.getRoom(emptyLobby)).toBeNull();
      expect(await repo.getPlayerByTokenHash('tok-empty')).toBeNull();
      expect(await repo.getChatMessages(emptyLobby)).toEqual([]);
      expect(await repo.getRoom(activeLobby)).not.toBeNull();
      expect(await repo.getRoom(playingRoom)).not.toBeNull();

      // Advance to 23h 59m -> activeLobby and playingRoom still alive
      scheduler.advanceBy(23 * 3_600_000 + 49 * 60_000);
      await cleanup.flush();
      expect(await repo.countRooms()).toBe(2);

      // Advance past 24h -> both remaining rooms deleted with snapshots & players cascaded
      scheduler.advanceBy(60_000);
      await cleanup.flush();
      expect(await repo.countRooms()).toBe(0);
      expect(await repo.getPlayerByTokenHash('tok-active')).toBeNull();
      expect(await repo.getPlayerByTokenHash('tok-playing')).toBeNull();
      expect(await repo.getGameSnapshot(playingRoom)).toBeNull();
      expect(deletedCodes).toContain(activeLobby);
      expect(deletedCodes).toContain(playingRoom);

      cleanup.stop();
      expect(scheduler.pendingCount()).toBe(0);
    } finally {
      cleanup.stop();
      repo.close();
    }
  });

  it('stops cleanup timer cleanly when Fastify app closes', async () => {
    const scheduler = new FakeScheduler(1_700_000_000_000);
    const repo = new SqliteRepository(':memory:');
    const config = loadConfig({ DB_PATH: '', LOG_LEVEL: 'silent' });
    const app = await buildServer(config, {
      logger: false,
      repo,
      scheduler,
      clock: () => scheduler.now(),
      cleanupJob: true,
    });

    expect(scheduler.pendingCount()).toBe(1);
    await app.close();
    expect(scheduler.pendingCount()).toBe(0);
    repo.close();
  });
});
