import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RoomCode, ServerMessage } from '@domino/protocol';
import { DEFAULT_GAME_CONFIG, type GameConfig, type GameState } from '@domino/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { GameSessionService } from '../domain/game-session.js';
import { InMemoryModeRepository } from './mode-memory.js';
import { FakeScheduler } from './scheduler.js';
import { seedDefaultModes } from './seed-modes.js';
import { SqliteRepository } from './sqlite.js';
import {
  ConnectionRegistry,
  WS_READY_STATE_OPEN,
  type ClientConnection,
} from '../ws/connection-registry.js';
import type { AuthenticatedContext } from '../ws/gateway.js';

const V1_SCHEMA_SQL = `
  CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
  );
  INSERT INTO schema_migrations (version, applied_at) VALUES (1, 1000);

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
`;

describe('Legacy v1 SQLite migration & fallback handling', () => {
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'domino-legacy-mig-'));
    tempDirs.push(dir);
    return path.join(dir, 'domino.sqlite');
  }

  it('migrates a v1 database to v2 and backfills legacy rooms to cinco-pontos-mvp v1 preserving teamMode and aids', async () => {
    const dbPath = makeTempDbPath();
    const legacyConfig: GameConfig = {
      ...DEFAULT_GAME_CONFIG,
      teamMode: 'pairs',
      targetPoints: 150,
      handSize: 5,
      drawEnabled: true,
      aids: {
        ...DEFAULT_GAME_CONFIG.aids,
        highlightPlayable: false,
        scoringHint: true,
      },
    };

    const legacyDb = new DatabaseSync(dbPath);
    try {
      legacyDb.exec(V1_SCHEMA_SQL);
      legacyDb
        .prepare(
          `INSERT INTO rooms (code, status, host_seat, password_hash, config_json, created_at, updated_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('LGCY11', 'lobby', 0, null, JSON.stringify(legacyConfig), 1000, 1000, 1000);
    } finally {
      legacyDb.close();
    }

    const repo = new SqliteRepository(dbPath);
    try {
      expect(repo.getSchemaVersion()).toBe(2);

      const room = await repo.getRoom('LGCY11' as RoomCode);
      expect(room).not.toBeNull();
      expect(room?.modeId).toBe('cinco-pontos-mvp');
      expect(room?.modeVersion).toBe(1);
      expect(room?.options).toEqual({ compra: true, meta: '150' });
      expect(room?.config.teamMode).toBe('pairs');
      expect(room?.config.aids).toEqual(legacyConfig.aids);

      const rawRow = repo
        .getDatabase()
        .prepare(`SELECT mode_id, mode_version, options_json FROM rooms WHERE code = ?`)
        .get('LGCY11');
      expect(rawRow).toEqual({
        mode_id: 'cinco-pontos-mvp',
        mode_version: 1,
        options_json: JSON.stringify({ compra: true, meta: '150' }),
      });
    } finally {
      repo.close();
    }
  });

  it('falls back gracefully when loading a room row with NULL mode_id and v1 config_json', async () => {
    const repo = new SqliteRepository(':memory:');
    try {
      const legacyConfig: GameConfig = {
        ...DEFAULT_GAME_CONFIG,
        teamMode: 'individual',
        targetPoints: 200,
        drawEnabled: false,
      };

      repo
        .getDatabase()
        .prepare(
          `INSERT INTO rooms (code, status, host_seat, password_hash, mode_id, mode_version, options_json, config_json, created_at, updated_at, last_activity_at)
           VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)`,
        )
        .run('RAWV11', 'lobby', 0, null, JSON.stringify(legacyConfig), 2000, 2000, 2000);

      const room = await repo.getRoom('RAWV11' as RoomCode);
      expect(room).not.toBeNull();
      expect(room?.modeId).toBe('cinco-pontos-mvp');
      expect(room?.modeVersion).toBe(1);
      expect(room?.options).toEqual({ compra: false, meta: '200' });
      expect(room?.config.teamMode).toBe('individual');
      expect(room?.config.aids).toEqual(DEFAULT_GAME_CONFIG.aids);
    } finally {
      repo.close();
    }
  });

  it('handles legacy v1 game snapshots (schemaVersion 1) with LEGACY_GAME_UNSUPPORTED', async () => {
    const dbPath = makeTempDbPath();
    const legacyConfig: GameConfig = {
      ...DEFAULT_GAME_CONFIG,
      teamMode: 'individual',
      targetPoints: 100,
      drawEnabled: false,
    };

    const legacySnapshot: GameState = {
      schemaVersion: 1,
      seq: 4,
      phase: 'playing',
      round: 1,
      config: structuredClone(legacyConfig),
      seatsPresent: [0, 1],
      starterSeat: 0,
      turnSeat: 0,
      hands: {
        0: ['6-6', '5-5'],
        1: ['4-4', '3-3'],
        2: [],
        3: [],
      },
      boneyard: [],
      board: { chain: [{ pieceId: '6-6', flipped: false, side: 'left' }], ends: [6, 6] },
      scores: [
        { key: '0', label: 'P1', seats: [0], points: 0 },
        { key: '1', label: 'P2', seats: [1], points: 0 },
      ],
      consecutivePasses: 0,
    };

    const legacyDb = new DatabaseSync(dbPath);
    try {
      legacyDb.exec(V1_SCHEMA_SQL);
      legacyDb
        .prepare(
          `INSERT INTO rooms (code, status, host_seat, password_hash, config_json, created_at, updated_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('SNAP11', 'playing', 0, null, JSON.stringify(legacyConfig), 1000, 1000, 1000);
      legacyDb
        .prepare(
          `INSERT INTO players (token_hash, room_code, seat, nickname, connected, joined_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('tok-alice', 'SNAP11', 0, 'Alice', 1, 1000, 1000);
      legacyDb
        .prepare(
          `INSERT INTO players (token_hash, room_code, seat, nickname, connected, joined_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('tok-bob', 'SNAP11', 1, 'Bob', 1, 1000, 1000);
      legacyDb
        .prepare(`INSERT INTO game_snapshots (room_code, state_json, updated_at) VALUES (?, ?, ?)`)
        .run('SNAP11', JSON.stringify(legacySnapshot), 1000);
    } finally {
      legacyDb.close();
    }

    const repo = new SqliteRepository(dbPath);
    const modeRepository = new InMemoryModeRepository();
    await seedDefaultModes(modeRepository);
    const scheduler = new FakeScheduler(2000);
    const connections = new ConnectionRegistry();
    const config = loadConfig({ DB_PATH: dbPath, LOG_LEVEL: 'silent' });
    const sessionService = new GameSessionService({
      repo,
      modeRepository,
      connections,
      scheduler,
      config,
    });

    try {
      expect(await sessionService.restoreSessions()).toBe(0);

      const sentMessages: ServerMessage[] = [];
      const sentErrors: Array<{ code: string; message: string }> = [];
      const conn: ClientConnection = {
        roomCode: 'SNAP11' as RoomCode,
        seat: 0,
        tokenHash: 'tok-alice',
        nickname: 'Alice',
        connectedAt: 2000,
        socket: {
          readyState: WS_READY_STATE_OPEN,
          send: () => {},
          close: () => {},
        },
      };
      connections.register('SNAP11' as RoomCode, 0, conn);

      const ctx: AuthenticatedContext = {
        roomCode: 'SNAP11' as RoomCode,
        seat: 0,
        tokenHash: 'tok-alice',
        nickname: 'Alice',
        connection: conn,
        send: (msg) => {
          sentMessages.push(msg);
          return true;
        },
        sendError: (code, message) => {
          sentErrors.push({ code, message });
          return true;
        },
      };

      await sessionService.handleConnect(ctx);

      expect(sentMessages.some((msg) => msg.t === 'room')).toBe(true);
      expect(sentErrors).toHaveLength(1);
      expect(sentErrors[0]?.code).toBe('LEGACY_GAME_UNSUPPORTED');

      await expect(
        sessionService.handlePlay(ctx, { v: 2, t: 'play', pieceId: '6-6', arm: 'left' }),
      ).rejects.toMatchObject({ code: 'LEGACY_GAME_UNSUPPORTED' });
    } finally {
      sessionService.dispose();
      repo.close();
    }
  });
});
