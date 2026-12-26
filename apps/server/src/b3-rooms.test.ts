import {
  CreateRoomResponseSchema,
  HttpErrorResponseSchema,
  JoinRoomResponseSchema,
  PublicRoomInfoSchema,
  RoomCodeSchema,
  type SimulationReport,
} from '@domino/protocol';
import { getPresetRuleSet } from '@domino/rules';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { hashToken, verifyPassword } from './infra/crypto.js';
import { InMemoryRepository } from './infra/memory.js';
import { InMemoryModeRepository } from './infra/mode-memory.js';
import type { ModeRepository } from './infra/mode-repository.js';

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

function makeSimReport(games = 50): SimulationReport {
  return {
    games,
    completed: games,
    endedByTarget: games,
    stuck: 0,
    invariantViolations: [],
    avgRounds: 4,
    avgSteps: 25,
    bonusCounts: {},
    errors: [],
  };
}

async function publishNewModeVersion(
  modeRepository: ModeRepository,
  modeId: string,
  ruleSet: ReturnType<typeof getPresetRuleSet>,
  rulesSummary: string[],
  changelog: string,
  now: number,
) {
  const draft = await modeRepository.saveDraft({
    modeId,
    ruleSet,
    rulesSummary,
    now,
  });
  await modeRepository.recordSimulation({
    modeId,
    simHash: draft.rulesetHash,
    ok: true,
    report: makeSimReport(),
    now: now + 10,
  });
  return modeRepository.publishDraft({
    modeId,
    changelog,
    now: now + 20,
  });
}

describe('B3 RoomService and HTTP room routes (GS3 v2)', () => {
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
    const modeRepository = new InMemoryModeRepository();
    const { clock, advance } = createClock(initialMs);
    const config = loadConfig({ DB_PATH: '', LOG_LEVEL: 'silent' });
    const app = await buildServer(config, { logger: false, repo, modeRepository, clock });
    appsToClose.push(app);
    return { app, repo, modeRepository, clock, advance };
  }

  it('creates rooms with modeId + options, returns modeName in metadata, joins, and hashes secrets', async () => {
    const { app, repo } = await setupServer();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: {
        nickname: '  HostPlayer  ',
        modeId: 'cinco-pontos-familia',
        options: {
          meta: '150',
          compra: true,
        },
        teamMode: 'pairs',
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
    expect(createRes.body).not.toContain('ruleSet');
    expect(createRes.body).not.toContain('binds');

    const storedRoom = await repo.getRoom(created.roomCode);
    expect(storedRoom?.passwordHash).toBeNull();
    expect(storedRoom?.modeId).toBe('cinco-pontos-familia');
    expect(storedRoom?.modeVersion).toBe(1);
    expect(storedRoom?.options).toEqual({
      bucho: true,
      compra: true,
      meta: '150',
    });
    expect(storedRoom?.config.teamMode).toBe('pairs');
    expect(storedRoom?.config.targetPoints).toBe(150);
    expect(storedRoom?.config.drawEnabled).toBe(true);
    expect(storedRoom?.config.handSize).toBe(5);

    const hostRecord = await repo.getPlayerByTokenHash(hashToken(created.playerToken));
    expect(hostRecord?.nickname).toBe('HostPlayer');
    expect(hostRecord?.seat).toBe(0);
    expect(await repo.getPlayerByTokenHash(created.playerToken)).toBeNull();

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
      modeName: 'Cinco Pontos (Família)',
    });
    expect(metaRes.body).not.toContain('ruleSet');
    expect(metaRes.body).not.toContain('binds');

    const secretPassword = 'super-secret-password';
    const protectedRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.2',
      payload: {
        nickname: 'LockHost',
        modeId: 'cinco-pontos-mvp',
        password: secretPassword,
      },
    });
    expect(protectedRes.statusCode).toBe(201);
    expect(protectedRes.body).not.toContain(secretPassword);
    expect(protectedRes.body).not.toContain('passwordHash');
    expect(protectedRes.body).not.toContain('tokenHash');

    const protectedBody = CreateRoomResponseSchema.parse(protectedRes.json());
    const storedProtected = await repo.getRoom(protectedBody.roomCode);
    expect(storedProtected?.modeId).toBe('cinco-pontos-mvp');
    expect(storedProtected?.modeVersion).toBe(1);
    expect(storedProtected?.options).toEqual({ compra: false, meta: '100' });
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
      modeName: 'Cinco Pontos (Clássico)',
    });
    expect(protectedMetaRes.body).not.toContain(secretPassword);
    expect(protectedMetaRes.body).not.toContain('passwordHash');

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

  it('returns 404 MODE_NOT_FOUND for nonexistent, archived, or draft-only modes', async () => {
    const { app, modeRepository } = await setupServer();

    const nonexistentRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.5.1',
      payload: {
        nickname: 'Host',
        modeId: 'modo-inexistente',
      },
    });
    expect(nonexistentRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(nonexistentRes.json()).error.code).toBe(
      'MODE_NOT_FOUND',
    );

    await modeRepository.setModeStatus('cinco-pontos-mvp', 'archived', 1_700_000_001_000);
    const archivedRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.5.2',
      payload: {
        nickname: 'Host',
        modeId: 'cinco-pontos-mvp',
      },
    });
    expect(archivedRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(archivedRes.json()).error.code).toBe('MODE_NOT_FOUND');

    await modeRepository.createMode({
      id: 'draft-only-mode',
      name: 'Rascunho',
      description: 'Sem publicação',
      ruleSet: getPresetRuleSet('cinco-pontos-mvp'),
      rulesSummary: ['Rascunho'],
      initialState: 'draft',
      now: 1_700_000_002_000,
    });
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.5.3',
      payload: {
        nickname: 'Host',
        modeId: 'draft-only-mode',
      },
    });
    expect(draftRes.statusCode).toBe(404);
    expect(HttpErrorResponseSchema.parse(draftRes.json()).error.code).toBe('MODE_NOT_FOUND');
  });

  it('returns 422 INVALID_OPTIONS with details for invalid options, unknown keys, or unsupported teamMode', async () => {
    const { app, modeRepository } = await setupServer();

    const badChoiceRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.6.1',
      payload: {
        nickname: 'Host',
        modeId: 'cinco-pontos-familia',
        options: { meta: '999' },
      },
    });
    expect(badChoiceRes.statusCode).toBe(422);
    const badChoiceBody = HttpErrorResponseSchema.parse(badChoiceRes.json());
    expect(badChoiceBody.error.code).toBe('INVALID_OPTIONS');
    expect(badChoiceBody.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'meta' })]),
    );

    const unknownKeyRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.6.2',
      payload: {
        nickname: 'Host',
        modeId: 'cinco-pontos-familia',
        options: { nonexistentOption: true },
      },
    });
    expect(unknownKeyRes.statusCode).toBe(422);
    const unknownKeyBody = HttpErrorResponseSchema.parse(unknownKeyRes.json());
    expect(unknownKeyBody.error.code).toBe('INVALID_OPTIONS');
    expect(unknownKeyBody.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'nonexistentOption' })]),
    );

    const wrongTypeRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.6.3',
      payload: {
        nickname: 'Host',
        modeId: 'cinco-pontos-familia',
        options: { bucho: 'sim' },
      },
    });
    expect(wrongTypeRes.statusCode).toBe(422);
    const wrongTypeBody = HttpErrorResponseSchema.parse(wrongTypeRes.json());
    expect(wrongTypeBody.error.code).toBe('INVALID_OPTIONS');
    expect(wrongTypeBody.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'bucho' })]),
    );

    const individualOnly = getPresetRuleSet('cinco-pontos-mvp');
    individualOnly.players.teamModes = ['individual'];
    await modeRepository.createMode({
      id: 'solo-only-mode',
      name: 'Só Individual',
      description: 'Não aceita duplas',
      ruleSet: individualOnly,
      rulesSummary: ['Apenas individual'],
      initialState: 'published',
      changelog: 'v1',
      now: 1_700_000_003_000,
    });

    const badTeamRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.6.4',
      payload: {
        nickname: 'Host',
        modeId: 'solo-only-mode',
        teamMode: 'pairs',
      },
    });
    expect(badTeamRes.statusCode).toBe(422);
    const badTeamBody = HttpErrorResponseSchema.parse(badTeamRes.json());
    expect(badTeamBody.error.code).toBe('INVALID_OPTIONS');
    expect(badTeamBody.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'teamMode' })]),
    );
  });

  it('pins existing rooms to (modeId, modeVersion) when newer mode versions are published', async () => {
    const { app, repo, modeRepository } = await setupServer();

    const roomARes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.7.1',
      payload: {
        nickname: 'HostA',
        modeId: 'cinco-pontos-familia',
        options: { meta: '100' },
      },
    });
    expect(roomARes.statusCode).toBe(201);
    const roomA = CreateRoomResponseSchema.parse(roomARes.json());

    const v2RuleSet = getPresetRuleSet('cinco-pontos-familia');
    v2RuleSet.match.targetPoints = 150;
    const metaOpt = v2RuleSet.roomOptions.find((opt) => opt.key === 'meta');
    if (metaOpt && metaOpt.type === 'enum') {
      metaOpt.default = '150';
    }
    await publishNewModeVersion(
      modeRepository,
      'cinco-pontos-familia',
      v2RuleSet,
      ['Nova v2 com meta padrão 150'],
      'Meta padrão 150',
      1_700_000_010_000,
    );

    const roomBRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.7.2',
      payload: {
        nickname: 'HostB',
        modeId: 'cinco-pontos-familia',
      },
    });
    expect(roomBRes.statusCode).toBe(201);
    const roomB = CreateRoomResponseSchema.parse(roomBRes.json());

    const storedA = await repo.getRoom(roomA.roomCode);
    const storedB = await repo.getRoom(roomB.roomCode);
    expect(storedA?.modeId).toBe('cinco-pontos-familia');
    expect(storedA?.modeVersion).toBe(1);
    expect(storedA?.options).toEqual({ bucho: true, compra: false, meta: '100' });

    expect(storedB?.modeId).toBe('cinco-pontos-familia');
    expect(storedB?.modeVersion).toBe(2);
    expect(storedB?.options).toEqual({ bucho: true, compra: false, meta: '150' });
  });

  it('rejects 5th player with ROOM_FULL and handles concurrent race for the 4th seat', async () => {
    const { app, repo } = await setupServer();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.1.1',
      payload: {
        nickname: 'Player0',
        modeId: 'cinco-pontos-familia',
        password: 'room-password',
      },
    });
    const { roomCode } = CreateRoomResponseSchema.parse(createRes.json());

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
      payload: {
        nickname: 'Host',
        modeId: 'cinco-pontos-familia',
        password: 'correct-password',
      },
    });
    const { roomCode } = CreateRoomResponseSchema.parse(createRes.json());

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

    const blockedRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.2.99',
      payload: { nickname: 'Attacker', password: 'correct-password' },
    });
    expect(blockedRes.statusCode).toBe(429);
    expect(HttpErrorResponseSchema.parse(blockedRes.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(blockedRes.headers['retry-after'])).toBeGreaterThan(0);

    const otherIpRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.2.100',
      payload: { nickname: 'OtherUser', password: 'correct-password' },
    });
    expect(otherIpRes.statusCode).toBe(200);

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
      payload: { nickname: 'Alice', modeId: 'cinco-pontos-familia' },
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

  it('returns ROOM_NOT_FOUND for invalid/missing codes and INVALID_INPUT for missing modeId or bad payloads', async () => {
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

    const missingModeRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: { nickname: 'Alice' },
    });
    expect(missingModeRes.statusCode).toBe(400);
    expect(HttpErrorResponseSchema.parse(missingModeRes.json()).error.code).toBe('INVALID_INPUT');

    const badCreate = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: { nickname: '   ', modeId: 'cinco-pontos-familia', extraField: true },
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
        payload: { nickname: `Host${i}`, modeId: 'cinco-pontos-familia' },
      });
      expect(res.statusCode).toBe(201);
      roomCodes.push(CreateRoomResponseSchema.parse(res.json()).roomCode);
    }

    const createLimited = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.4.1',
      payload: { nickname: 'Host5', modeId: 'cinco-pontos-familia' },
    });
    expect(createLimited.statusCode).toBe(429);
    expect(HttpErrorResponseSchema.parse(createLimited.json()).error.code).toBe('RATE_LIMITED');
    expect(Number(createLimited.headers['retry-after'])).toBeGreaterThan(0);

    advance(60_000);
    const createAfterWindow = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.4.1',
      payload: { nickname: 'HostAfter', modeId: 'cinco-pontos-familia' },
    });
    expect(createAfterWindow.statusCode).toBe(201);
    roomCodes.push(CreateRoomResponseSchema.parse(createAfterWindow.json()).roomCode);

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
