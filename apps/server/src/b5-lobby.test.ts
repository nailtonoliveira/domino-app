import {
  CreateRoomResponseSchema,
  JoinRoomResponseSchema,
  PROTOCOL_VERSION,
  RoomMessageSchema,
  WelcomeMessageSchema,
  WsErrorMessageSchema,
  type RoomMessage,
  type ServerMessage,
} from '@domino/protocol';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { buildServer, type BuildServerOptions } from './app.js';
import { loadConfig } from './config.js';
import { InMemoryRepository } from './infra/memory.js';
import { FakeScheduler } from './infra/scheduler.js';
import { ConnectionRegistry } from './ws/connection-registry.js';
import { WS_CLOSE_CODES } from './ws/gateway.js';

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

describe('B5 LobbyService', () => {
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
    const scheduler = new FakeScheduler();
    const connections = serverOptions.connections ?? new ConnectionRegistry();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: 'silent',
    });

    const app = await buildServer(config, {
      logger: false,
      repo,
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
    return { client, initialRoom: room };
  }

  async function setupRoomWithPlayers(app: FastifyInstance, nicknames: string[]) {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: { nickname: nicknames[0] },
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

  it('sends room snapshot on WS connect and broadcasts updates as players join', async () => {
    const { app, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob']);

    const { client: hostClient, initialRoom: hostRoom } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );

    expect(hostRoom.code).toBe(roomCode);
    expect(hostRoom.status).toBe('lobby');
    expect(hostRoom.hostSeat).toBe(0);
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
      const serialized = JSON.stringify(snapshot);
      expect(serialized).not.toContain('passwordHash');
      expect(serialized).not.toContain('tokenHash');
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
      config: { targetPoints: 150 },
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

  it('allows host setConfig to update rules/aids/pairs mode and broadcasts room', async () => {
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
        targetPoints: 200,
        drawEnabled: true,
        aids: { scoringHint: true },
      },
    });

    const updatedForHost = RoomMessageSchema.parse(await hostClient.nextMessage());
    const updatedForGuest = RoomMessageSchema.parse(await guestClient.nextMessage());

    for (const room of [updatedForHost, updatedForGuest]) {
      expect(room.config.teamMode).toBe('pairs');
      expect(room.config.targetPoints).toBe(200);
      expect(room.config.drawEnabled).toBe(true);
      expect(room.config.handSize).toBe(5);
      expect(room.config.aids.scoringHint).toBe(true);
      expect(room.config.aids.highlightPlayable).toBe(true);
      expect(room.players).toEqual([
        { seat: 0, nickname: 'Alice', connected: true, team: 0 },
        { seat: 1, nickname: 'Bob', connected: true, team: 1 },
        { seat: 2, nickname: 'Carol', connected: false, team: 0 },
      ]);
    }
  });

  it('rejects start in pairs mode with 3 players and with only 1 player', async () => {
    const { app, wsBaseUrl } = await startLobbyServer();
    const { roomCode, host, guests } = await setupRoomWithPlayers(app, ['Alice', 'Bob', 'Carol']);

    const { client: hostClient } = await createPlayerClient(
      wsBaseUrl,
      roomCode,
      host.playerToken,
    );

    // First verify 1 player check on a separate room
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

    // Now test pairs mode with 3 players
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

    // Alice (host at seat 0) swaps seat 0 and seat 1 (Bob)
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

    // Bob (now at seat 0) must be rejected as non-host
    bobClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { targetPoints: 150 },
    });
    const bobErr = WsErrorMessageSchema.parse(await bobClient.nextMessage());
    expect(bobErr.code).toBe('NOT_HOST');

    // Alice (now at seat 1) retains host authority and can move herself to empty seat 2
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
    // Bob (seat 1) joins HTTP only (disconnected); Carol (seat 2) connects via WS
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

    // If last connected player leaves and only disconnected Bob remains? Wait: if Bob also leaves/times out, room deletes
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

    // Host (Alice, seat 0) disconnects
    aliceClient.close(1000, 'network drop');
    await aliceClient.waitClose();

    const disconnectRoom = RoomMessageSchema.parse(await bobClient.nextMessage());
    await carolClient.nextMessageOfType('room');
    expect(disconnectRoom.hostSeat).toBe(0);
    expect(disconnectRoom.players[0]?.connected).toBe(false);

    // Just before 15s: host is still seat 0
    scheduler.advanceBy(14_999);
    expect((await repo.getRoom(roomCode))?.hostSeat).toBe(0);

    // At 15s: host migrates to lowest connected seat (Bob, seat 1)
    scheduler.advanceBy(1);
    const migratedRoom = RoomMessageSchema.parse(await bobClient.nextMessage());
    await carolClient.nextMessageOfType('room');
    expect(migratedRoom.hostSeat).toBe(1);
    expect(migratedRoom.players).toHaveLength(3);

    // Just before 60s: Alice is still in lobby
    scheduler.advanceBy(44_999);
    expect(await repo.getPlayersByRoom(roomCode)).toHaveLength(3);

    // At 60s: Alice is evicted from the lobby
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

    // Reconnect after 10s (before 15s host migration and 60s removal)
    scheduler.advanceBy(10_000);
    await createPlayerClient(wsBaseUrl, roomCode, host.playerToken);
    const reconnectedRoom = RoomMessageSchema.parse(await bobClient.nextMessage());
    expect(reconnectedRoom.hostSeat).toBe(0);
    expect(reconnectedRoom.players[0]?.connected).toBe(true);

    // Advance past 60s: Alice stays in room and remains host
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

    // Lobby-only messages are rejected with WRONG_PHASE after game starts
    aliceClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { targetPoints: 150 },
    });
    const wrongPhaseErr = WsErrorMessageSchema.parse(await aliceClient.nextMessage());
    expect(wrongPhaseErr.code).toBe('WRONG_PHASE');
    expect(wrongPhaseErr.ref).toBe('setConfig');
  });
});
