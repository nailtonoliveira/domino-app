import {
  CreateRoomResponseSchema,
  JoinRoomResponseSchema,
  PROTOCOL_VERSION,
  RoomMessageSchema,
  WelcomeMessageSchema,
  WsErrorMessageSchema,
  type ModeId,
  type RoomMessage,
  type RoomOptionValues,
  type ServerMessage,
  type SimulationReport,
  type TeamMode,
} from '@domino/protocol';
import { getPresetRuleSet } from '@domino/rules';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { buildServer, type BuildServerOptions } from './app.js';
import { loadConfig } from './config.js';
import { InMemoryRepository } from './infra/memory.js';
import { InMemoryModeRepository } from './infra/mode-memory.js';
import { computeRuleSetHash, type ModeRepository } from './infra/mode-repository.js';
import { FakeScheduler } from './infra/scheduler.js';
import { ConnectionRegistry } from './ws/connection-registry.js';
import { WS_CLOSE_CODES } from './ws/gateway.js';

const FORBIDDEN_SNAPSHOT_KEYS = [
  'ruleSet',
  'ruleset',
  'binds',
  'spinner',
  'bonuses',
  'playScoring',
  'opening',
  'blocked',
  'passwordHash',
  'tokenHash',
] as const;

function collectAllKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectAllKeys(item, keys);
    }
    return keys;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      keys.add(key);
      collectAllKeys(entry, keys);
    }
  }
  return keys;
}

function assertSnapshotHasNoSecretsOrRules(snapshot: RoomMessage): void {
  const keys = collectAllKeys(snapshot);
  const serialized = JSON.stringify(snapshot);
  for (const forbidden of FORBIDDEN_SNAPSHOT_KEYS) {
    expect(keys.has(forbidden)).toBe(false);
    expect(serialized).not.toContain(`"${forbidden}":`);
  }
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
  modeId: ModeId,
  ruleSet: ReturnType<typeof getPresetRuleSet>,
  rulesSummary: string[],
  changelog: string,
  now: number,
) {
  await modeRepository.saveDraft({
    modeId,
    ruleSet,
    rulesSummary,
    now,
  });
  await modeRepository.recordSimulation({
    modeId,
    simHash: computeRuleSetHash(ruleSet),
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

interface TestWsClient {
  readonly ws: WebSocket;
  waitOpen(): Promise<void>;
  nextMessage(timeoutMs?: number): Promise<ServerMessage>;
  nextMessageOfType<T extends ServerMessage['t']>(
    type: T,
    timeoutMs?: number,
  ): Promise<Extract<ServerMessage, { t: T }>>;
  waitClose(timeoutMs?: number): Promise<{ code: number; reason: string }>;
  sendJson(payload: unknown): void;
  close(code?: number, reason?: string): void;
}

function createWsClient(url: string): TestWsClient {
  const ws = new WebSocket(url);
  const messageQueue: ServerMessage[] = [];
  const messageWaiters: Array<{
    resolve: (msg: ServerMessage) => void;
    reject: (err: Error) => void;
  }> = [];

  let openResolved = false;
  let openReject: ((err: Error) => void) | null = null;
  const openPromise = new Promise<void>((resolve, reject) => {
    openReject = reject;
    ws.once('open', () => {
      openResolved = true;
      resolve();
    });
  });

  const closePromise = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once('close', (code: number, reasonBuf: Buffer) => {
      const reason = Buffer.isBuffer(reasonBuf) ? reasonBuf.toString('utf8') : String(reasonBuf);
      resolve({ code, reason });
    });
  });

  ws.on('error', (err: Error) => {
    if (!openResolved && openReject) {
      openReject(err);
      openReject = null;
    }
    while (messageWaiters.length > 0) {
      messageWaiters.shift()?.reject(err);
    }
  });

  ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
    const text = Buffer.isBuffer(raw)
      ? raw.toString('utf8')
      : Array.isArray(raw)
        ? Buffer.concat(raw).toString('utf8')
        : Buffer.from(raw).toString('utf8');
    const parsed = JSON.parse(text) as ServerMessage;
    const waiter = messageWaiters.shift();
    if (waiter) {
      waiter.resolve(parsed);
    } else {
      messageQueue.push(parsed);
    }
  });

  const nextMessage = (timeoutMs = 2000): Promise<ServerMessage> => {
    const queued = messageQueue.shift();
    if (queued) {
      return Promise.resolve(queued);
    }
    return new Promise<ServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = messageWaiters.findIndex((w) => w.resolve === wrappedResolve);
        if (idx >= 0) {
          messageWaiters.splice(idx, 1);
        }
        reject(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
      }, timeoutMs);

      const wrappedResolve = (msg: ServerMessage) => {
        clearTimeout(timer);
        resolve(msg);
      };
      const wrappedReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
      messageWaiters.push({ resolve: wrappedResolve, reject: wrappedReject });
    });
  };

  const nextMessageOfType = async <T extends ServerMessage['t']>(
    type: T,
    timeoutMs = 2000,
  ): Promise<Extract<ServerMessage, { t: T }>> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = Math.max(1, deadline - Date.now());
      const msg = await nextMessage(remaining);
      if (msg.t === type) {
        return msg as Extract<ServerMessage, { t: T }>;
      }
    }
  };

  return {
    ws,
    waitOpen: () => openPromise,
    nextMessage,
    nextMessageOfType,
    waitClose: (timeoutMs = 2000) =>
      Promise.race([
        closePromise,
        new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(new Error(`Timed out waiting for WS close after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]),
    sendJson: (payload: unknown) => {
      ws.send(JSON.stringify(payload));
    },
    close: (code?: number, reason?: string) => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(code, reason);
      }
    },
  };
}

describe('B5 LobbyService (GS3 v2)', () => {
  const openClients: TestWsClient[] = [];
  const appsToClose: FastifyInstance[] = [];

  afterEach(async () => {
    while (openClients.length > 0) {
      openClients.pop()?.close();
    }
    while (appsToClose.length > 0) {
      const app = appsToClose.pop();
      if (app) {
        await app.close();
      }
    }
  });

  function trackClient(client: TestWsClient): TestWsClient {
    openClients.push(client);
    return client;
  }

  async function startLobbyServer(serverOptions: BuildServerOptions = {}) {
    const repo = serverOptions.repo ?? new InMemoryRepository();
    const modeRepository = serverOptions.modeRepository ?? new InMemoryModeRepository();
    const scheduler = new FakeScheduler();
    const connections = serverOptions.connections ?? new ConnectionRegistry();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: 'silent',
    });

    const app = await buildServer(config, {
      logger: false,
      repo,
      modeRepository,
      scheduler,
      clock: () => scheduler.now(),
      connections,
      ...serverOptions,
    });
    appsToClose.push(app);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const port = Number(new URL(address).port);
    return {
      app,
      repo,
      modeRepository,
      scheduler,
      connections,
      wsBaseUrl: `ws://127.0.0.1:${port}/ws`,
    };
  }

  async function createPlayerClient(
    wsBaseUrl: string,
    roomCode: string,
    token: string,
  ): Promise<{ client: TestWsClient; initialRoom: RoomMessage }> {
    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();
    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token });

    const welcome = WelcomeMessageSchema.parse(await client.nextMessage());
    expect(welcome.t).toBe('welcome');

    const room = RoomMessageSchema.parse(await client.nextMessage());
    expect(room.t).toBe('room');
    assertSnapshotHasNoSecretsOrRules(room);
    return { client, initialRoom: room };
  }

  async function setupRoomWithPlayers(
    app: FastifyInstance,
    nicknames: string[],
    roomInit: {
      modeId?: ModeId;
      options?: RoomOptionValues;
      teamMode?: TeamMode;
    } = {},
  ) {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: {
        nickname: nicknames[0],
        modeId: roomInit.modeId ?? 'cinco-pontos-familia',
        ...(roomInit.options ? { options: roomInit.options } : {}),
        ...(roomInit.teamMode ? { teamMode: roomInit.teamMode } : {}),
      },
    });
    expect(createRes.statusCode).toBe(201);
    const host = CreateRoomResponseSchema.parse(createRes.json());

    const guests = [];
    for (let i = 1; i < nicknames.length; i += 1) {
      const joinRes = await app.inject({
        method: 'POST',
        url: `/api/rooms/${host.roomCode}/join`,
        remoteAddress: `10.0.0.${i + 1}`,
        payload: { nickname: nicknames[i] },
      });
      expect(joinRes.statusCode).toBe(200);
      guests.push(JoinRoomResponseSchema.parse(joinRes.json()));
    }

    return { roomCode: host.roomCode, host, guests };
  }

  it('sends v2 room snapshot with optionsSchema and rulesSummary on WS connect and broadcasts joins', async () => {
    const { app, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob']);

    const { client: hostClient, initialRoom: hostRoom } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );

    expect(hostRoom.v).toBe(2);
    expect(hostRoom.code).toBe(roomCode);
    expect(hostRoom.status).toBe('lobby');
    expect(hostRoom.hostSeat).toBe(0);
    expect(hostRoom.config.modeId).toBe('cinco-pontos-familia');
    expect(hostRoom.config.modeName).toBe('Cinco Pontos (Família)');
    expect(hostRoom.config.modeVersion).toBe(1);
    expect(hostRoom.config.options).toEqual({
      bucho: true,
      compra: false,
      meta: '100',
    });
    expect(hostRoom.optionsSchema.map((o) => o.key)).toEqual(['bucho', 'compra', 'meta']);
    expect(hostRoom.rulesSummary.length).toBeGreaterThan(0);
    expect(hostRoom.players).toEqual([
      { seat: 0, nickname: 'Alice', connected: true, team: null },
      { seat: 1, nickname: 'Bob', connected: false, team: null },
    ]);

    const { initialRoom: guestRoom } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[0]!.playerToken,
    );
    const hostSawGuest = RoomMessageSchema.parse(await hostClient.nextMessage());

    for (const snapshot of [guestRoom, hostSawGuest]) {
      expect(snapshot.players).toEqual([
        { seat: 0, nickname: 'Alice', connected: true, team: null },
        { seat: 1, nickname: 'Bob', connected: true, team: null },
      ]);
      assertSnapshotHasNoSecretsOrRules(snapshot);
    }
  });

  it('rejects setConfig, swapSeats, and start from non-host with NOT_HOST', async () => {
    const { app, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob']);

    await createPlayerClient(wsBaseUrl, roomCode, host.playerToken);
    const { client: guestClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[0]!.playerToken,
    );

    guestClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { options: { meta: '150' } },
    });
    const configErr = WsErrorMessageSchema.parse(await guestClient.nextMessage());
    expect(configErr.code).toBe('NOT_HOST');
    expect(configErr.ref).toBe('setConfig');

    guestClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'swapSeats',
      seatA: 0,
      seatB: 1,
    });
    const swapErr = WsErrorMessageSchema.parse(await guestClient.nextMessage());
    expect(swapErr.code).toBe('NOT_HOST');
    expect(swapErr.ref).toBe('swapSeats');

    guestClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'start',
    });
    const startErr = WsErrorMessageSchema.parse(await guestClient.nextMessage());
    expect(startErr.code).toBe('NOT_HOST');
    expect(startErr.ref).toBe('start');
  });

  it('allows host setConfig to update options, teamMode, aids and updates rulesSummary', async () => {
    const { app, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob', 'Carol']);

    const { client: hostClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );
    const { client: guestClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[0]!.playerToken,
    );
    await hostClient.nextMessageOfType('room');

    hostClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        teamMode: 'pairs',
        options: { meta: '200', compra: true },
        aids: { scoringHint: true },
      },
    });

    const updatedForHost = RoomMessageSchema.parse(await hostClient.nextMessage());
    const updatedForGuest = RoomMessageSchema.parse(await guestClient.nextMessage());

    for (const room of [updatedForHost, updatedForGuest]) {
      assertSnapshotHasNoSecretsOrRules(room);
      expect(room.config.modeId).toBe('cinco-pontos-familia');
      expect(room.config.modeVersion).toBe(1);
      expect(room.config.teamMode).toBe('pairs');
      expect(room.config.options).toEqual({
        bucho: true,
        compra: true,
        meta: '200',
      });
      expect(room.config.aids.scoringHint).toBe(true);
      expect(room.config.aids.highlightPlayable).toBe(true);
      expect(room.rulesSummary).toContain('Meta da partida: 200 pontos.');
      expect(room.rulesSummary).toContain('Compra no monte ativada (5 pedras por mão).');
      expect(room.players).toEqual([
        { seat: 0, nickname: 'Alice', connected: true, team: 0 },
        { seat: 1, nickname: 'Bob', connected: true, team: 1 },
        { seat: 2, nickname: 'Carol', connected: false, team: 0 },
      ]);
    }
  });

  it('resets options to new mode defaults when host switches modeId in setConfig', async () => {
    const { app, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host } = await setupRoomWithPlayers(app, ['Alice', 'Bob'], {
      modeId: 'cinco-pontos-familia',
      options: { bucho: false, compra: true, meta: '200' },
    });

    const { client: hostClient, initialRoom } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );
    expect(initialRoom.config.options).toEqual({
      bucho: false,
      compra: true,
      meta: '200',
    });

    // Switching modeId without options resets to new mode defaults
    hostClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        modeId: 'cinco-pontos-mvp',
      },
    });
    const switchedRoom = RoomMessageSchema.parse(await hostClient.nextMessage());
    assertSnapshotHasNoSecretsOrRules(switchedRoom);
    expect(switchedRoom.config.modeId).toBe('cinco-pontos-mvp');
    expect(switchedRoom.config.modeName).toBe('Cinco Pontos (Clássico)');
    expect(switchedRoom.config.modeVersion).toBe(1);
    expect(switchedRoom.config.options).toEqual({
      compra: false,
      meta: '100',
    });
    expect(switchedRoom.optionsSchema.map((o) => o.key)).toEqual(['compra', 'meta']);
    expect(switchedRoom.rulesSummary).toContain('Meta da partida: 100 pontos.');

    // Switching modeId with explicit options applies them on top of new mode defaults
    hostClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        modeId: 'cinco-pontos-familia',
        options: { meta: '150' },
      },
    });
    const switchedBackRoom = RoomMessageSchema.parse(await hostClient.nextMessage());
    assertSnapshotHasNoSecretsOrRules(switchedBackRoom);
    expect(switchedBackRoom.config.modeId).toBe('cinco-pontos-familia');
    expect(switchedBackRoom.config.options).toEqual({
      bucho: true,
      compra: false,
      meta: '150',
    });
  });

  it('rejects setConfig with INVALID_OPTIONS or MODE_NOT_FOUND without mutating room', async () => {
    const { app, modeRepository, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host } = await setupRoomWithPlayers(app, ['Alice', 'Bob']);

    const { client: hostClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );

    hostClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { options: { meta: '999' } },
    });
    const invalidOptErr = WsErrorMessageSchema.parse(await hostClient.nextMessage());
    expect(invalidOptErr.code).toBe('INVALID_OPTIONS');
    expect(invalidOptErr.ref).toBe('setConfig');

    hostClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { options: { unknownOption: true } },
    });
    const unknownOptErr = WsErrorMessageSchema.parse(await hostClient.nextMessage());
    expect(unknownOptErr.code).toBe('INVALID_OPTIONS');
    expect(unknownOptErr.ref).toBe('setConfig');

    await modeRepository.setModeStatus('cinco-pontos-mvp', 'archived', 1_700_000_005_000);
    hostClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { modeId: 'cinco-pontos-mvp' },
    });
    const missingModeErr = WsErrorMessageSchema.parse(await hostClient.nextMessage());
    expect(missingModeErr.code).toBe('MODE_NOT_FOUND');
    expect(missingModeErr.ref).toBe('setConfig');
  });

  it('keeps two rooms pinned to different versions of the same mode concurrently', async () => {
    const { app, modeRepository, wsBaseUrl } = await startLobbyServer();

    // Room A created on v1 of cinco-pontos-familia
    const roomA = await setupRoomWithPlayers(app, ['HostA', 'GuestA'], {
      modeId: 'cinco-pontos-familia',
    });

    // Publish v2 with an extra choice ('250') in meta and default '150'
    const v2RuleSet = getPresetRuleSet('cinco-pontos-familia');
    v2RuleSet.match.targetPoints = 150;
    const metaOpt = v2RuleSet.roomOptions.find((opt) => opt.key === 'meta');
    if (metaOpt && metaOpt.type === 'enum') {
      metaOpt.default = '150';
      metaOpt.choices.push({ value: '250', label: '250 pontos' });
      metaOpt.binds.byValue['250'] = [{ path: '/match/targetPoints', value: 250 }];
    }
    await publishNewModeVersion(
      modeRepository,
      'cinco-pontos-familia',
      v2RuleSet,
      ['v2 com meta até 250'],
      'Adiciona meta 250',
      1_700_000_020_000,
    );

    // Room B created after v2 is published -> pinned to v2
    const roomB = await setupRoomWithPlayers(app, ['HostB', 'GuestB'], {
      modeId: 'cinco-pontos-familia',
    });

    const { client: clientA, initialRoom: snapA } = await createPlayerClient(
      wsBaseUrl,
      roomA.roomCode,
      roomA.host.playerToken,
    );
    const { client: clientB, initialRoom: snapB } = await createPlayerClient(
      wsBaseUrl,
      roomB.roomCode,
      roomB.host.playerToken,
    );

    expect(snapA.config.modeVersion).toBe(1);
    expect(snapA.config.options.meta).toBe('100');
    expect(snapB.config.modeVersion).toBe(2);
    expect(snapB.config.options.meta).toBe('150');

    // Room A validates setConfig against its pinned v1 (rejects '250')
    clientA.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { options: { meta: '250' } },
    });
    const errA = WsErrorMessageSchema.parse(await clientA.nextMessage());
    expect(errA.code).toBe('INVALID_OPTIONS');

    // Even sending same modeId in setConfig keeps Room A on v1
    clientA.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { modeId: 'cinco-pontos-familia', options: { meta: '200' } },
    });
    const updatedA = RoomMessageSchema.parse(await clientA.nextMessage());
    expect(updatedA.config.modeVersion).toBe(1);
    expect(updatedA.config.options.meta).toBe('200');

    // Room B validates against v2 and accepts '250'
    clientB.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { options: { meta: '250' } },
    });
    const updatedB = RoomMessageSchema.parse(await clientB.nextMessage());
    expect(updatedB.config.modeVersion).toBe(2);
    expect(updatedB.config.options.meta).toBe('250');
  });

  it('validates player count and teamMode rules from effective RuleSet on start', async () => {
    const { app, modeRepository, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob', 'Carol']);

    const { client: hostClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );

    // 1 player -> PLAYERS_OUT_OF_RANGE
    const singleRoom = await setupRoomWithPlayers(app, ['Solo']);
    const { client: soloClient } = await createPlayerClient(
      wsBaseUrl,
      singleRoom.roomCode,
      singleRoom.host.playerToken,
    );
    soloClient.sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    const soloErr = WsErrorMessageSchema.parse(await soloClient.nextMessage());
    expect(soloErr.code).toBe('PLAYERS_OUT_OF_RANGE');
    expect(soloErr.ref).toBe('start');

    // Pairs mode with 3 players -> PAIRS_REQUIRES_4_PLAYERS
    await createPlayerClient(wsBaseUrl, roomCode, guests[0]!.playerToken);
    await hostClient.nextMessageOfType('room');

    hostClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { teamMode: 'pairs' },
    });
    await hostClient.nextMessageOfType('room');

    hostClient.sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    const pairsErr = WsErrorMessageSchema.parse(await hostClient.nextMessage());
    expect(pairsErr.code).toBe('PAIRS_REQUIRES_4_PLAYERS');
    expect(pairsErr.ref).toBe('start');

    // Custom mode requiring min 3 players and individual-only
    const customRuleSet = getPresetRuleSet('cinco-pontos-mvp');
    customRuleSet.players.min = 3;
    customRuleSet.players.max = 4;
    customRuleSet.players.teamModes = ['individual'];
    await modeRepository.createMode({
      id: 'mesa-trio-plus',
      name: 'Mesa 3+ Individual',
      description: 'Exige ao menos 3 jogadores',
      ruleSet: customRuleSet,
      rulesSummary: ['Mínimo 3 jogadores'],
      initialState: 'published',
      changelog: 'v1',
      now: 1_700_000_030_000,
    });

    const trioRoom = await setupRoomWithPlayers(app, ['P1', 'P2'], {
      modeId: 'mesa-trio-plus',
    });
    const { client: trioClient } = await createPlayerClient(
      wsBaseUrl,
      trioRoom.roomCode,
      trioRoom.host.playerToken,
    );

    // Unsupported teamMode rejected in setConfig
    trioClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { teamMode: 'pairs' },
    });
    const unsupportedTeamErr = WsErrorMessageSchema.parse(await trioClient.nextMessage());
    expect(unsupportedTeamErr.code).toBe('INVALID_OPTIONS');

    // 2 players rejected on start because min is 3
    trioClient.sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    const minPlayersErr = WsErrorMessageSchema.parse(await trioClient.nextMessage());
    expect(minPlayersErr.code).toBe('PLAYERS_OUT_OF_RANGE');
    expect(minPlayersErr.ref).toBe('start');
  });

  it('swapSeats swaps players, updates hostSeat, and updates WS seat routing', async () => {
    const { app, connections, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob']);

    const { client: aliceClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );
    const { client: bobClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[0]!.playerToken,
    );
    await aliceClient.nextMessageOfType('room');

    aliceClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'swapSeats',
      seatA: 0,
      seatB: 1,
    });

    const swappedForAlice = RoomMessageSchema.parse(await aliceClient.nextMessage());
    const swappedForBob = RoomMessageSchema.parse(await bobClient.nextMessage());

    for (const room of [swappedForAlice, swappedForBob]) {
      expect(room.hostSeat).toBe(1);
      expect(room.players).toEqual([
        { seat: 0, nickname: 'Bob', connected: true, team: null },
        { seat: 1, nickname: 'Alice', connected: true, team: null },
      ]);
    }

    expect(connections.getConnection(roomCode, 0)?.nickname).toBe('Bob');
    expect(connections.getConnection(roomCode, 1)?.nickname).toBe('Alice');

    bobClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { options: { meta: '150' } },
    });
    const bobErr = WsErrorMessageSchema.parse(await bobClient.nextMessage());
    expect(bobErr.code).toBe('NOT_HOST');

    aliceClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'swapSeats',
      seatA: 1,
      seatB: 2,
    });

    const movedRoom = RoomMessageSchema.parse(await aliceClient.nextMessage());
    expect(movedRoom.hostSeat).toBe(2);
    expect(movedRoom.players).toEqual([
      { seat: 0, nickname: 'Bob', connected: true, team: null },
      { seat: 2, nickname: 'Alice', connected: true, team: null },
    ]);
  });

  it('host leave removes host, closes socket cleanly, and migrates host to lowest connected seat', async () => {
    const { app, repo, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, [
      'Alice',
      'Bob',
      'Carol',
    ]);

    const { client: aliceClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );
    const { client: carolClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[1]!.playerToken,
    );
    await aliceClient.nextMessageOfType('room');

    aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'leave' });

    const closeInfo = await aliceClient.waitClose();
    expect(closeInfo.code).toBe(WS_CLOSE_CODES.NORMAL);
    expect(closeInfo.reason).toBe('LEFT_ROOM');

    const roomAfterLeave = RoomMessageSchema.parse(await carolClient.nextMessage());
    expect(roomAfterLeave.hostSeat).toBe(2);
    expect(roomAfterLeave.players).toEqual([
      { seat: 1, nickname: 'Bob', connected: false, team: null },
      { seat: 2, nickname: 'Carol', connected: true, team: null },
    ]);

    const aliceRecord = await repo.getPlayerByTokenHash('nonexistent');
    expect(aliceRecord).toBeNull();
  });

  it('deletes empty room when last remaining player leaves in lobby', async () => {
    const { app, repo, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host } = await setupRoomWithPlayers(app, ['Alice']);

    const { client: aliceClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );

    aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'leave' });
    await aliceClient.waitClose();

    await vi.waitFor(async () => {
      expect(await repo.getRoom(roomCode)).toBeNull();
      expect(await repo.countRooms()).toBe(0);
    });
  });

  it('migrates host after 15s and removes absent player from lobby after 60s using FakeScheduler', async () => {
    const { app, repo, scheduler, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob', 'Carol']);

    const { client: aliceClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );
    const { client: bobClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[0]!.playerToken,
    );
    const { client: carolClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[1]!.playerToken,
    );
    await bobClient.nextMessageOfType('room');
    await aliceClient.nextMessageOfType('room');
    await aliceClient.nextMessageOfType('room');

    aliceClient.close(1000, 'network drop');
    await aliceClient.waitClose();

    const disconnectRoom = RoomMessageSchema.parse(await bobClient.nextMessage());
    await carolClient.nextMessageOfType('room');
    expect(disconnectRoom.hostSeat).toBe(0);
    expect(disconnectRoom.players[0]?.connected).toBe(false);

    scheduler.advanceBy(14_999);
    expect((await repo.getRoom(roomCode))?.hostSeat).toBe(0);

    scheduler.advanceBy(1);
    const migratedRoom = RoomMessageSchema.parse(await bobClient.nextMessage());
    await carolClient.nextMessageOfType('room');
    expect(migratedRoom.hostSeat).toBe(1);
    expect(migratedRoom.players).toHaveLength(3);

    scheduler.advanceBy(44_999);
    expect(await repo.getPlayersByRoom(roomCode)).toHaveLength(3);

    scheduler.advanceBy(1);
    const evictedRoom = RoomMessageSchema.parse(await bobClient.nextMessage());
    await carolClient.nextMessageOfType('room');
    expect(evictedRoom.players).toEqual([
      { seat: 1, nickname: 'Bob', connected: true, team: null },
      { seat: 2, nickname: 'Carol', connected: true, team: null },
    ]);
  });

  it('cancels 15s host migration and 60s lobby removal if player reconnects in time', async () => {
    const { app, repo, scheduler, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob']);

    const { client: aliceClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );
    const { client: bobClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[0]!.playerToken,
    );
    await aliceClient.nextMessageOfType('room');

    aliceClient.close(1000, 'brief drop');
    await aliceClient.waitClose();
    await bobClient.nextMessageOfType('room');

    scheduler.advanceBy(10_000);
    await createPlayerClient(wsBaseUrl, roomCode, host.playerToken);
    const reconnectedRoom = RoomMessageSchema.parse(await bobClient.nextMessage());
    expect(reconnectedRoom.hostSeat).toBe(0);
    expect(reconnectedRoom.players[0]?.connected).toBe(true);

    scheduler.advanceBy(60_000);
    const roomRecord = await repo.getRoom(roomCode);
    const players = await repo.getPlayersByRoom(roomCode);
    expect(roomRecord?.hostSeat).toBe(0);
    expect(players).toHaveLength(2);
  });

  it('transitions room to playing on valid host start and invokes onStartGame', async () => {
    const onStartGame = vi.fn();
    const { app, repo, scheduler, wsBaseUrl } = await startLobbyServer({ onStartGame });
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob']);

    const { client: aliceClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );
    const { client: bobClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      guests[0]!.playerToken,
    );
    await aliceClient.nextMessageOfType('room');

    aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'start' });

    const startedAlice = RoomMessageSchema.parse(await aliceClient.nextMessage());
    const startedBob = RoomMessageSchema.parse(await bobClient.nextMessage());
    expect(startedAlice.status).toBe('playing');
    expect(startedBob.status).toBe('playing');

    expect(onStartGame).toHaveBeenCalledTimes(1);
    expect(onStartGame.mock.calls[0]?.[0]?.status).toBe('playing');
    expect(onStartGame.mock.calls[0]?.[1]).toHaveLength(2);
    expect((await repo.getRoom(roomCode))?.status).toBe('playing');
    expect(scheduler.pendingCount()).toBe(0);

    aliceClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { options: { meta: '150' } },
    });
    const wrongPhaseErr = WsErrorMessageSchema.parse(await aliceClient.nextMessage());
    expect(wrongPhaseErr.code).toBe('WRONG_PHASE');
    expect(wrongPhaseErr.ref).toBe('setConfig');
  });
});
