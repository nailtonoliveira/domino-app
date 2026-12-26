import type { RoomCode } from '@domino/protocol';
import { DEFAULT_GAME_CONFIG, type GameState, type Seat } from '@domino/rules';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Repository } from './repository.js';

function makeDummyGameState(): GameState {
  return {
    schemaVersion: 1,
    seq: 1,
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

/**
 * Reusable Vitest contract test suite verifying any `Repository` implementation
 * (in-memory, SQLite, etc.) upholds CRUD, isolation, atomicity, and cascade guarantees.
 */
export function runRepositoryContractTests(
  name: string,
  createRepo: () => Repository | Promise<Repository>,
  cleanupRepo?: (repo: Repository) => void | Promise<void>,
): void {
  describe(`${name} Repository contract`, () => {
    let repo: Repository;

    beforeEach(async () => {
      repo = await createRepo();
    });

    afterEach(async () => {
      if (cleanupRepo) {
        await cleanupRepo(repo);
      }
    });

    it('creates, fetches, updates, lists, counts, and deletes rooms', async () => {
      const code = 'ABCDEF' as RoomCode;
      expect(await repo.getRoom(code)).toBeNull();
      expect(await repo.countRooms()).toBe(0);

      const created = await repo.createRoom({
        code,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: 'scrypt$salt$hash',
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: 1000,
      });

      expect(created.code).toBe(code);
      expect(created.status).toBe('lobby');
      expect(created.hostSeat).toBe(0);
      expect(created.passwordHash).toBe('scrypt$salt$hash');
      expect(await repo.countRooms()).toBe(1);

      const fetched = await repo.getRoom(code);
      expect(fetched).toEqual(created);

      await expect(
        repo.createRoom({
          code,
          status: 'lobby',
          hostSeat: 0,
          passwordHash: null,
          config: structuredClone(DEFAULT_GAME_CONFIG),
          now: 1100,
        }),
      ).rejects.toThrow();

      const updated = await repo.updateRoom(code, {
        status: 'playing',
        hostSeat: 1,
        updatedAt: 2000,
        lastActivityAt: 2500,
      });
      expect(updated?.status).toBe('playing');
      expect(updated?.hostSeat).toBe(1);
      expect(updated?.updatedAt).toBe(2000);
      expect(updated?.lastActivityAt).toBe(2500);

      expect(await repo.updateRoom('ZZZZZZ' as RoomCode, { updatedAt: 3000 })).toBeNull();

      const rooms = await repo.listRooms();
      expect(rooms).toHaveLength(1);
      expect(rooms[0]?.code).toBe(code);

      expect(await repo.deleteRoom(code)).toBe(true);
      expect(await repo.deleteRoom(code)).toBe(false);
      expect(await repo.getRoom(code)).toBeNull();
      expect(await repo.countRooms()).toBe(0);
    });

    it('isolates stored records from caller mutations', async () => {
      const code = 'ABCDEF' as RoomCode;
      const inputConfig = structuredClone(DEFAULT_GAME_CONFIG);
      const room = await repo.createRoom({
        code,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: null,
        config: inputConfig,
        now: 1000,
      });

      inputConfig.targetPoints = 200;
      room.status = 'finished';

      const storedRoom = await repo.getRoom(code);
      expect(storedRoom?.config.targetPoints).toBe(100);
      expect(storedRoom?.status).toBe('lobby');

      const joinRes = await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Alice',
        tokenHash: 'hash-alice',
        preferredSeat: 0,
        now: 1010,
      });
      expect(joinRes.ok).toBe(true);
      if (joinRes.ok) {
        joinRes.player.nickname = 'Mutated';
      }

      const storedPlayer = await repo.getPlayerByTokenHash('hash-alice');
      expect(storedPlayer?.nickname).toBe('Alice');
    });

    it('enforces atomic max-4 capacity, unique nicknames, and lobby-only joins', async () => {
      const code = 'ROOM22' as RoomCode;
      await repo.createRoom({
        code,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: null,
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: 1000,
      });

      const missing = await repo.addPlayerAtomic({
        roomCode: 'NOPE22' as RoomCode,
        nickname: 'Ghost',
        tokenHash: 'hash-ghost',
        now: 1001,
      });
      expect(missing).toEqual({ ok: false, reason: 'ROOM_NOT_FOUND' });

      const p0 = await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Alice',
        tokenHash: 'hash-0',
        preferredSeat: 0,
        now: 1001,
      });
      const p1 = await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Bob',
        tokenHash: 'hash-1',
        now: 1002,
      });
      const p2 = await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Carol',
        tokenHash: 'hash-2',
        now: 1003,
      });

      expect(p0.ok && p0.player.seat).toBe(0);
      expect(p1.ok && p1.player.seat).toBe(1);
      expect(p2.ok && p2.player.seat).toBe(2);

      // Duplicate nickname (case-insensitive & whitespace-trimmed) is rejected
      const dup = await repo.addPlayerAtomic({
        roomCode: code,
        nickname: '  alice ',
        tokenHash: 'hash-dup',
        now: 1004,
      });
      expect(dup).toEqual({ ok: false, reason: 'NICKNAME_TAKEN' });

      // Concurrent race for the 4th (last) seat: exactly 1 succeeds, 1 gets ROOM_FULL
      const [raceA, raceB] = await Promise.all([
        repo.addPlayerAtomic({
          roomCode: code,
          nickname: 'Dave',
          tokenHash: 'hash-3a',
          now: 1005,
        }),
        repo.addPlayerAtomic({
          roomCode: code,
          nickname: 'Eve',
          tokenHash: 'hash-3b',
          now: 1005,
        }),
      ]);

      const successes = [raceA, raceB].filter((r) => r.ok);
      const failures = [raceA, raceB].filter((r) => !r.ok);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(successes[0] && successes[0].ok && successes[0].player.seat).toBe(3);
      expect(failures[0]).toEqual({ ok: false, reason: 'ROOM_FULL' });

      // 5th player fails with ROOM_FULL
      const p5 = await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Frank',
        tokenHash: 'hash-5',
        now: 1006,
      });
      expect(p5).toEqual({ ok: false, reason: 'ROOM_FULL' });

      // Removing a player frees their seat; leaving lobby prevents new joins
      expect(await repo.removePlayerByTokenHash('hash-1')).toBe(true);
      await repo.updateRoom(code, { status: 'playing', updatedAt: 1007 });

      const afterStart = await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Grace',
        tokenHash: 'hash-6',
        now: 1008,
      });
      expect(afterStart).toEqual({ ok: false, reason: 'GAME_ALREADY_STARTED' });
    });

    it('supports player lookup by tokenHash, room player listing, and updates', async () => {
      const code = 'LOOK22' as RoomCode;
      await repo.createRoom({
        code,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: null,
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: 1000,
      });

      await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Host',
        tokenHash: 'tok-host',
        preferredSeat: 0,
        now: 1001,
      });
      await repo.addPlayerAtomic({
        roomCode: code,
        nickname: 'Guest',
        tokenHash: 'tok-guest',
        now: 1002,
      });

      const found = await repo.getPlayerByTokenHash('tok-guest');
      expect(found?.seat).toBe(1);
      expect(found?.nickname).toBe('Guest');
      expect(await repo.getPlayerByTokenHash('non-existent')).toBeNull();

      const updated = await repo.updatePlayerByTokenHash('tok-guest', {
        connected: true,
        seat: 2 as Seat,
        lastSeenAt: 2000,
      });
      expect(updated?.connected).toBe(true);
      expect(updated?.seat).toBe(2);
      expect(updated?.lastSeenAt).toBe(2000);

      const players = await repo.getPlayersByRoom(code);
      expect(players.map((p) => p.seat)).toEqual([0, 2]);
    });

    it('saves, overwrites, loads, and deletes game snapshots', async () => {
      const code = 'GAME22' as RoomCode;
      await repo.createRoom({
        code,
        status: 'playing',
        hostSeat: 0,
        passwordHash: null,
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: 1000,
      });

      expect(await repo.getGameSnapshot(code)).toBeNull();

      const state1 = makeDummyGameState();
      await repo.saveGameSnapshot(code, state1, 1500);
      state1.seq = 999; // Caller mutation must not alter stored snapshot

      const loaded1 = await repo.getGameSnapshot(code);
      expect(loaded1?.state.seq).toBe(1);
      expect(loaded1?.updatedAt).toBe(1500);

      const state2 = makeDummyGameState();
      state2.seq = 2;
      await repo.saveGameSnapshot(code, state2, 1600);

      const loaded2 = await repo.getGameSnapshot(code);
      expect(loaded2?.state.seq).toBe(2);
      expect(loaded2?.updatedAt).toBe(1600);

      expect(await repo.deleteGameSnapshot(code)).toBe(true);
      expect(await repo.deleteGameSnapshot(code)).toBe(false);
      expect(await repo.getGameSnapshot(code)).toBeNull();
    });

    it('cascades room deletion to players, game snapshots, and chat messages', async () => {
      const roomA = 'CASC22' as RoomCode;
      const roomB = 'KEEP22' as RoomCode;

      for (const code of [roomA, roomB]) {
        await repo.createRoom({
          code,
          status: 'lobby',
          hostSeat: 0,
          passwordHash: null,
          config: structuredClone(DEFAULT_GAME_CONFIG),
          now: 1000,
        });
        await repo.addPlayerAtomic({
          roomCode: code,
          nickname: `Host-${code}`,
          tokenHash: `tok-${code}`,
          preferredSeat: 0,
          now: 1001,
        });
        await repo.saveGameSnapshot(code, makeDummyGameState(), 1002);
        await repo.saveChatMessage({
          id: `msg-${code}`,
          roomCode: code,
          seat: 0,
          nickname: `Host-${code}`,
          text: 'hello',
          ts: 1003,
        });
      }

      expect(await repo.getChatMessages(roomA)).toHaveLength(1);
      expect(await repo.deleteRoom(roomA)).toBe(true);

      // Room A and all dependent records are removed
      expect(await repo.getRoom(roomA)).toBeNull();
      expect(await repo.getPlayersByRoom(roomA)).toEqual([]);
      expect(await repo.getPlayerByTokenHash(`tok-${roomA}`)).toBeNull();
      expect(await repo.getGameSnapshot(roomA)).toBeNull();
      expect(await repo.getChatMessages(roomA)).toEqual([]);

      // Room B remains untouched
      expect(await repo.getRoom(roomB)).not.toBeNull();
      expect(await repo.getPlayersByRoom(roomB)).toHaveLength(1);
      expect(await repo.getPlayerByTokenHash(`tok-${roomB}`)).not.toBeNull();
      expect(await repo.getGameSnapshot(roomB)).not.toBeNull();
      expect(await repo.getChatMessages(roomB)).toHaveLength(1);
    });

    it('persists modeId, modeVersion, and options with isolation on create and update', async () => {
      const code = 'MODE22' as RoomCode;
      const initialOptions = { bucho: true, compra: false, meta: '150' };

      const created = await repo.createRoom({
        code,
        status: 'lobby',
        hostSeat: 0,
        passwordHash: null,
        modeId: 'cinco-pontos-familia',
        modeVersion: 1,
        options: initialOptions,
        config: structuredClone(DEFAULT_GAME_CONFIG),
        now: 1000,
      });

      initialOptions.meta = '999';
      expect(created.modeId).toBe('cinco-pontos-familia');
      expect(created.modeVersion).toBe(1);
      expect(created.options).toEqual({ bucho: true, compra: false, meta: '150' });

      const fetched = await repo.getRoom(code);
      expect(fetched?.modeId).toBe('cinco-pontos-familia');
      expect(fetched?.modeVersion).toBe(1);
      expect(fetched?.options).toEqual({ bucho: true, compra: false, meta: '150' });

      // Patching unrelated fields preserves modeId, modeVersion, options
      const touched = await repo.updateRoom(code, {
        updatedAt: 1500,
        lastActivityAt: 1500,
      });
      expect(touched?.modeId).toBe('cinco-pontos-familia');
      expect(touched?.modeVersion).toBe(1);
      expect(touched?.options).toEqual({ bucho: true, compra: false, meta: '150' });

      const nextOptions = { compra: true, meta: '200' };
      const updated = await repo.updateRoom(code, {
        modeId: 'cinco-pontos-mvp',
        modeVersion: 2,
        options: nextOptions,
        updatedAt: 2000,
      });
      nextOptions.meta = '50';

      expect(updated?.modeId).toBe('cinco-pontos-mvp');
      expect(updated?.modeVersion).toBe(2);
      expect(updated?.options).toEqual({ compra: true, meta: '200' });

      const reloaded = await repo.getRoom(code);
      expect(reloaded?.modeId).toBe('cinco-pontos-mvp');
      expect(reloaded?.modeVersion).toBe(2);
      expect(reloaded?.options).toEqual({ compra: true, meta: '200' });
    });
  });
}
