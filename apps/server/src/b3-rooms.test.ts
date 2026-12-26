import {
  CreateRoomResponseSchema,
  HttpErrorResponseSchema,
  JoinRoomResponseSchema,
  PublicRoomInfoSchema,
  RoomCodeSchema,
} from '@domino/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { hashToken, verifyPassword } from './infra/crypto.js';
import { InMemoryRepository } from './infra/memory.js';

function createClock(initialMs = 1_700_000_000_000): {
  clock: () => number;
  advance: (ms: number) => void;
} {
  let now = initialMs;
  return {
    clock: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('B3 RoomService and HTTP room routes', () => {
  const appsToClose: { close: () => Promise<void> }[] = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      const app = appsToClose.pop();
      if (app) {
        await app.close();
      }
    }
  });

  async function setupServer(initialMs = 1_700_000_000_000) {
    const repo = new InMemoryRepository();
    const { clock, advance } = createClock(initialMs);
    const config = loadConfig({ DB_PATH: '', LOG_LEVEL: 'silent' });
    const app = await buildServer(config, { logger: false, repo, clock });
    appsToClose.push(app);
    return { app, repo, clock, advance };
  }

  it('creates rooms with/without password, returns metadata, joins, and hashes secrets', async () => {
    const { app, repo } = await setupServer();

    // Create room without password + custom partial config
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: {
        nickname: '  HostPlayer  ',
        config: {
          targetPoints: 150,
          drawEnabled: true,
        },
      },
    });

    expect(createRes.statusCode).toBe(201);
    const created = CreateRoomResponseSchema.parse(createRes.json());
    expect(created.seat).toBe(0);
    expect(created.isHost).toBe(true);
    expect(RoomCodeSchema.safeParse(created.roomCode).success).toBe(true);
    expect(created.playerToken.length).toBeGreaterThanOrEqual(20);
    expect(createRes.body).not.toContain('passwordHash');
    expect(createRes.body).not.toContain('tokenHash');

    // Verify stored room and hashed token (never plaintext token)
    const storedRoom = await repo.getRoom(created.roomCode);
    expect(storedRoom?.passwordHash).toBeNull();
    expect(storedRoom?.config.targetPoints).toBe(150);
    expect(storedRoom?.config.drawEnabled).toBe(true);
    expect(storedRoom?.config.handSize).toBe(5);

    const hostRecord = await repo.getPlayerByTokenHash(hashToken(created.playerToken));
    expect(hostRecord?.nickname).toBe('HostPlayer');
    expect(hostRecord?.seat).toBe(0);
    expect(await repo.getPlayerByTokenHash(created.playerToken)).toBeNull();

    // GET room metadata (case-insensitive code works)
    const metaRes = await app.inject({
      method: 'GET',
      url: `/api/rooms/${created.roomCode.toLowerCase()}`,
    });
    expect(metaRes.statusCode).toBe(200);
    const meta = PublicRoomInfoSchema.parse(metaRes.json());
    expect(meta).toEqual({
      code: created.roomCode,
      exists: true,
      hasPassword: false,
      players: 1,
      maxPlayers: 4,
      status: 'lobby',
    });

    // Create password-protected room
    const secretPassword = 'super-secret-password';
    const protectedRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.2',
      payload: {
        nickname: 'LockHost',
        password: secretPassword,
      },
    });
    expect(protectedRes.statusCode).toBe(201);
    expect(protectedRes.body).not.toContain(secretPassword);
    expect(protectedRes.body).not.toContain('passwordHash');
    expect(protectedRes.body).not.toContain('tokenHash');

    const protectedBody = CreateRoomResponseSchema.parse(protectedRes.json());
    const storedProtected = await repo.getRoom(protectedBody.roomCode);
    expect(storedProtected?.passwordHash).toMatch(/^scrypt\$/);
    expect(storedProtected?.passwordHash).not.toContain(secretPassword);
    expect(await verifyPassword(secretPassword, storedProtected!.passwordHash!)).toBe(true);

    const protectedMetaRes = await app.inject({
      method: 'GET',
      url: `/api/rooms/${protectedBody.roomCode}`,
    });
    expect(protectedMetaRes.statusCode).toBe(200);
    expect(PublicRoomInfoSchema.parse(protectedMetaRes.json())).toMatchObject({
      code: protectedBody.roomCode,
      hasPassword: true,
      players: 1,
    });
    expect(protectedMetaRes.body).not.toContain(secretPassword);
    expect(protectedMetaRes.body).not.toContain('passwordHash');

    // Join protected room with valid password
    const joinRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${protectedBody.roomCode}/join`,
      remoteAddress: '10.0.0.3',
      payload: {
        nickname: 'Guest1',
        password: secretPassword,
      },
    });
    expect(joinRes.statusCode).toBe(200);
    const joined = JoinRoomResponseSchema.parse(joinRes.json());
    expect(joined.roomCode).toBe(protectedBody.roomCode);
    expect(joined.seat).toBe(1);
    expect(joined.isHost).toBe(false);
    expect(joinRes.body).not.toContain(secretPassword);
    expect(joinRes.body).not.toContain('passwordHash');
    expect(joinRes.body).not.toContain('tokenHash');
  });

  it('rejects 5th player with ROOM_FULL and handles concurrent race for the 4th seat', async () => {
    const { app, repo } = await setupServer();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.1.1',
      payload: {
        nickname: 'Player0',
        password: 'room-password',
      },
    });
    const { roomCode } = CreateRoomResponseSchema.parse(createRes.json());

    // Players 1 and 2 join normally
    for (const [idx, ip] of [
      [1, '10.0.1.2'],
      [2, '10.0.1.3'],
    ] as const) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/rooms/${roomCode}/join`,
        remoteAddress: ip,
        payload: { nickname: `Player${idx}`, password: 'room-password' },
      });
      expect(res.statusCode).toBe(200);
      expect(JoinRoomResponseSchema.parse(res.json()).seat).toBe(idx);
    }

    // Concurrent race for the 4th (last) seat across async scrypt password verification
    const [race1, race2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/rooms/${roomCode}/join`,
        remoteAddress: '10.0.1.4',
        payload: { nickname: 'RacerA', password: 'room-password' },
      }),
      app.inject({
        method: 'POST',
        url: `/api/rooms/${roomCode}/join`,
        remoteAddress: '10.0.1.5',
        payload: { nickname: 'RacerB', password: 'room-password' },
      }),
    ]);

    const outcomes = [race1, race2];
    const winners = outcomes.filter((r) => r.statusCode === 200);
    const losers = outcomes.filter((r) => r.statusCode === 409);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(JoinRoomResponseSchema.parse(winners[0]!.json()).seat).toBe(3);
    expect(HttpErrorResponseSchema.parse(losers[0]!.json()).error.code).toBe('ROOM_FULL');

    // 5th player also gets ROOM_FULL
    const fifthRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.1.6',
      payload: { nickname: 'Player5', password: 'room-password' },
    });
    expect(fifthRes.statusCode).toBe(409);
    expect(HttpErrorResponseSchema.parse(fifthRes.json()).error.code).toBe('ROOM_FULL');

    expect(await repo.getPlayersByRoom(roomCode)).toHaveLength(4);
  });

  it('rate-limits wrong passwords after 5 failures and recovers after 10 minutes', async () => {
    const { app, advance } = await setupServer();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.2.1',
      payload: { nickname: 'Host', password: 'correct-password' },
    });
    const { roomCode } = CreateRoomResponseSchema.parse(createRes.json());

    // 5 wrong password attempts from the same IP -> 403 BAD_PASSWORD
    for (let i = 0; i < 5; i += 1) {
      const badRes = await app.inject({
        method: 'POST',
        url: `/api/rooms/${roomCode}/join`,
        remoteAddress: '10.0.2.99',
        payload: { nickname: 'Attacker', password: `wrong-${i}` },
      });
      expect(badRes.statusCode).toBe(403);
      expect(HttpErrorResponseSchema.parse(badRes.json()).error.code).toBe('BAD_PASSWORD');
    }

    // Next attempt (even with the right password) is blocked with 429 RATE_LIMITED
    const blockedRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.2.99',
      payload: { nickname: 'Attacker', password: 'correct-password' },
    });
    expect(blockedRes.statusCode).toBe(429);
    expect(HttpErrorResponseSchema.parse(blockedRes.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(blockedRes.headers['retry-after'])).toBeGreaterThan(0);

    // Different IP is not locked out
    const otherIpRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.2.100',
      payload: { nickname: 'OtherUser', password: 'correct-password' },
    });
    expect(otherIpRes.statusCode).toBe(200);

    // Advance past 10 minutes -> previous IP can now succeed with valid password
    advance(10 * 60_000 + 1);
    const recoveredRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.2.99',
      payload: { nickname: 'RecoveredUser', password: 'correct-password' },
    });
    expect(recoveredRes.statusCode).toBe(200);
  });

  it('rejects duplicate nicknames (case-insensitive) and joins after game starts', async () => {
    const { app, repo } = await setupServer();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.3.1',
      payload: { nickname: 'Alice' },
    });
    const { roomCode } = CreateRoomResponseSchema.parse(createRes.json());

    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.3.2',
      payload: { nickname: '  aLiCe  ' },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(HttpErrorResponseSchema.parse(dupRes.json()).error.code).toBe('NICKNAME_TAKEN');

    await repo.updateRoom(roomCode, { status: 'playing', updatedAt: Date.now() });

    const startedRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.3.3',
      payload: { nickname: 'Bob' },
    });
    expect(startedRes.statusCode).toBe(409);
    expect(HttpErrorResponseSchema.parse(startedRes.json()).error.code).toBe(
      'GAME_ALREADY_STARTED',
    );
  });

  it('returns ROOM_NOT_FOUND for invalid/missing codes and INVALID_INPUT for bad payloads', async () => {
    const { app } = await setupServer();

    for (const badCode of ['ABC', '000000', 'IIIIII', 'ZZZZZZ']) {
      const getRes = await app.inject({ method: 'GET', url: `/api/rooms/${badCode}` });
      expect(getRes.statusCode).toBe(404);
      expect(HttpErrorResponseSchema.parse(getRes.json()).error.code).toBe('ROOM_NOT_FOUND');

      const joinRes = await app.inject({
        method: 'POST',
        url: `/api/rooms/${badCode}/join`,
        payload: { nickname: 'Bob' },
      });
      expect(joinRes.statusCode).toBe(404);
      expect(HttpErrorResponseSchema.parse(joinRes.json()).error.code).toBe('ROOM_NOT_FOUND');
    }

    const badCreate = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: { nickname: '   ', extraField: true },
    });
    expect(badCreate.statusCode).toBe(400);
    expect(HttpErrorResponseSchema.parse(badCreate.json()).error.code).toBe('INVALID_INPUT');

    const badJsonCreate = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      headers: { 'content-type': 'application/json' },
      payload: '{not-valid-json',
    });
    expect(badJsonCreate.statusCode).toBe(400);
    expect(HttpErrorResponseSchema.parse(badJsonCreate.json()).error.code).toBe('INVALID_INPUT');
  });

  it('enforces create (5/min) and join (10/min) IP rate limits with injectable clock', async () => {
    const { app, advance } = await setupServer();

    const roomCodes: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/rooms',
        remoteAddress: '10.0.4.1',
        payload: { nickname: `Host${i}` },
      });
      expect(res.statusCode).toBe(201);
      roomCodes.push(CreateRoomResponseSchema.parse(res.json()).roomCode);
    }

    const createLimited = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.4.1',
      payload: { nickname: 'Host5' },
    });
    expect(createLimited.statusCode).toBe(429);
    expect(HttpErrorResponseSchema.parse(createLimited.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(createLimited.headers['retry-after'])).toBeGreaterThan(0);

    // Advance 60s -> create rate limit resets
    advance(60_000);
    const createAfterWindow = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.4.1',
      payload: { nickname: 'HostAfter' },
    });
    expect(createAfterWindow.statusCode).toBe(201);
    roomCodes.push(CreateRoomResponseSchema.parse(createAfterWindow.json()).roomCode);

    // Join rate limit: 10/min from one IP across multiple rooms
    for (let i = 0; i < 10; i += 1) {
      const targetCode = roomCodes[Math.floor(i / 2)]!;
      const joinRes = await app.inject({
        method: 'POST',
        url: `/api/rooms/${targetCode}/join`,
        remoteAddress: '10.0.4.50',
        payload: { nickname: `Joiner${i}` },
      });
      expect(joinRes.statusCode).toBe(200);
    }

    const joinLimited = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCodes[5]!}/join`,
      remoteAddress: '10.0.4.50',
      payload: { nickname: 'Joiner10' },
    });
    expect(joinLimited.statusCode).toBe(429);
    expect(HttpErrorResponseSchema.parse(joinLimited.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(joinLimited.headers['retry-after'])).toBeGreaterThan(0);

    advance(60_000);
    const joinAfterWindow = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCodes[5]!}/join`,
      remoteAddress: '10.0.4.50',
      payload: { nickname: 'JoinerAfter' },
    });
    expect(joinAfterWindow.statusCode).toBe(200);
  });
});
