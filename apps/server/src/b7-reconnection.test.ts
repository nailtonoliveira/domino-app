import {
  CreateRoomResponseSchema,
  EventMessageSchema,
  GameMessageSchema,
  JoinRoomResponseSchema,
  PresenceMessageSchema,
  PROTOCOL_VERSION,
  RoomMessageSchema,
  WelcomeMessageSchema,
  WsErrorMessageSchema,
  type GameMessage,
  type ServerMessage,
} from '@domino/protocol';
import type { Seat } from '@domino/rules';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { InMemoryRepository } from './infra/memory.js';
import { FakeScheduler } from './infra/scheduler.js';
import { ConnectionRegistry } from './ws/connection-registry.js';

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

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe('B7 Reconnection, Pause, Grace Window, and Host Migration', () => {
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

  async function setupStarted4PlayerGame(envOverrides: Record<string, string> = {}) {
    const scheduler = new FakeScheduler(1_700_000_000_000);
    const repo = new InMemoryRepository();
    const connections = new ConnectionRegistry();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: 'silent',
      RECONNECT_GRACE_SECONDS: '60',
      HOST_MIGRATE_SECONDS: '15',
      ...envOverrides,
    });

    let seed = 42;
    const app = await buildServer(config, {
      logger: false,
      repo,
      scheduler,
      clock: () => scheduler.now(),
      connections,
      seedGenerator: () => {
        seed += 1;
        return seed;
      },
    });
    appsToClose.push(app);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const port = Number(new URL(address).port);
    const wsBaseUrl = `ws://127.0.0.1:${port}/ws`;

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: {
        nickname: 'Alice',
        modeId: 'cinco-pontos-mvp',
        options: { meta: '100', compra: true },
      },
    });
    const host = CreateRoomResponseSchema.parse(createRes.json());

    const guests = [];
    for (const [idx, name] of ['Bob', 'Carol', 'Dave'].entries()) {
      const joinRes = await app.inject({
        method: 'POST',
        url: `/api/rooms/${host.roomCode}/join`,
        remoteAddress: `10.0.0.${idx + 2}`,
        payload: { nickname: name },
      });
      guests.push(JoinRoomResponseSchema.parse(joinRes.json()));
    }

    const tokens: Record<Seat, string> = {
      0: host.playerToken,
      1: guests[0]!.playerToken,
      2: guests[1]!.playerToken,
      3: guests[2]!.playerToken,
    };

    const clients = {} as Record<Seat, TestWsClient>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const client = trackClient(createWsClient(`${wsBaseUrl}?room=${host.roomCode}`));
      await client.waitOpen();
      client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: tokens[seat] });
      WelcomeMessageSchema.parse(await client.nextMessageOfType('welcome'));
      RoomMessageSchema.parse(await client.nextMessageOfType('room'));
      clients[seat] = client;
    }

    for (const seat of [0, 1, 2] as Seat[]) {
      for (let i = seat; i < 3; i += 1) {
        await clients[seat].nextMessageOfType('room');
      }
    }

    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    const views = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      await clients[seat].nextMessageOfType('room');
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      await clients[seat].nextMessageOfType('event');
    }

    return { app, repo, scheduler, connections, wsBaseUrl, roomCode: host.roomCode, tokens, clients, views };
  }

  it('pauses on disconnect, rejects actions while paused, and resumes when player reconnects within 60s', async () => {
    const { repo, scheduler, wsBaseUrl, roomCode, tokens, clients, views } =
      await setupStarted4PlayerGame();

    const disconnectTime = scheduler.now();
    // Seat 1 drops connection
    clients[1].close(1001, 'network drop');
    await clients[1].waitClose();

    for (const seat of [0, 2, 3] as Seat[]) {
      const presence = PresenceMessageSchema.parse(
        await clients[seat].nextMessageOfType('presence'),
      );
      expect(presence).toEqual({
        v: PROTOCOL_VERSION,
        t: 'presence',
        seat: 1,
        connected: false,
        graceEndsAt: disconnectTime + 60_000,
      });
    }

    // Active turn player cannot play while game is paused
    const turnSeat = views[0].turnSeat!;
    const responderSeat = turnSeat === 1 ? 0 : turnSeat;
    const playPiece = views[responderSeat].myHand[0]!;
    clients[responderSeat].sendJson({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: playPiece,
      arm: 'left',
    });
    const pausedErr = WsErrorMessageSchema.parse(
      await clients[responderSeat].nextMessageOfType('error'),
    );
    expect(pausedErr.code).toBe('WRONG_PHASE');

    // Advance 59s (within 60s grace window) -> still playing, not abandoned
    scheduler.advanceBy(59_000);
    await flushMicrotasks();
    expect((await repo.getRoom(roomCode))?.status).toBe('playing');

    // Seat 1 reconnects with original token
    const reconnectedSeat1 = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await reconnectedSeat1.waitOpen();
    reconnectedSeat1.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: tokens[1] });
    WelcomeMessageSchema.parse(await reconnectedSeat1.nextMessageOfType('welcome'));
    const roomSnap = RoomMessageSchema.parse(await reconnectedSeat1.nextMessageOfType('room'));
    expect(roomSnap.status).toBe('playing');
    const gameSnap = GameMessageSchema.parse(await reconnectedSeat1.nextMessageOfType('game'));
    expect(gameSnap.seq).toBe(1);
    expect(gameSnap.mySeat).toBe(1);
    expect(gameSnap.myHand).toEqual(views[1].myHand);

    for (const seat of [0, 2, 3] as Seat[]) {
      const backPresence = PresenceMessageSchema.parse(
        await clients[seat].nextMessageOfType('presence'),
      );
      expect(backPresence).toEqual({
        v: PROTOCOL_VERSION,
        t: 'presence',
        seat: 1,
        connected: true,
      });
    }
    clients[1] = reconnectedSeat1;

    // Advance past 60s after reconnect -> timer was cancelled, game still playing
    scheduler.advanceBy(60_000);
    await flushMicrotasks();
    expect((await repo.getRoom(roomCode))?.status).toBe('playing');

    // Play proceeds normally
    const move = views[turnSeat].aids.playable![0]!;
    clients[turnSeat].sendJson({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: move.pieceId,
      arm: move.arms[0]!,
    });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const nextGame = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(nextGame.seq).toBe(2);
    }
  });

  it('ends game by abandon when reconnect grace window expires past 60s / 121s', async () => {
    const { repo, scheduler, roomCode, clients } = await setupStarted4PlayerGame();

    clients[2].close(1001, 'dropped');
    await clients[2].waitClose();

    for (const seat of [0, 1, 3] as Seat[]) {
      await clients[seat].nextMessageOfType('presence');
    }

    // Advance simulated clock past 60s (121s total)
    scheduler.advanceBy(121_000);

    for (const seat of [0, 1, 3] as Seat[]) {
      const gameMsg = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(gameMsg.phase).toBe('game-over');
      expect(gameMsg.turnSeat).toBeNull();

      const eventMsg = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
      expect(eventMsg.events).toHaveLength(1);
      expect(eventMsg.events[0]).toMatchObject({
        type: 'game-ended',
        reason: 'abandoned',
      });

      const roomMsg = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(roomMsg.status).toBe('finished');
    }

    const roomRecord = await repo.getRoom(roomCode);
    const snapshot = await repo.getGameSnapshot(roomCode);
    expect(roomRecord?.status).toBe('finished');
    expect(snapshot?.state.phase).toBe('game-over');
    expect(snapshot?.state.endReason).toBe('abandoned');
    expect(snapshot?.state.abandonedBy).toBe(2);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it('expires only the first disconnected player when two disconnect at t=0 and t=20s without double-ending', async () => {
    const { repo, scheduler, roomCode, clients } = await setupStarted4PlayerGame();

    // Seat 1 disconnects at t = 0
    clients[1].close(1001, 'drop 1');
    await clients[1].waitClose();
    for (const seat of [0, 2, 3] as Seat[]) {
      await clients[seat].nextMessageOfType('presence');
    }

    // Advance to t = 20s; seat 2 disconnects
    scheduler.advanceBy(20_000);
    await flushMicrotasks();

    clients[2].close(1001, 'drop 2');
    await clients[2].waitClose();
    for (const seat of [0, 3] as Seat[]) {
      const presence = PresenceMessageSchema.parse(
        await clients[seat].nextMessageOfType('presence'),
      );
      expect(presence.seat).toBe(2);
      expect(presence.connected).toBe(false);
    }

    // Advance to t = 60s -> seat 1's timer expires first
    scheduler.advanceBy(40_000);

    for (const seat of [0, 3] as Seat[]) {
      const gameMsg = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(gameMsg.phase).toBe('game-over');
      expect(gameMsg.seq).toBe(2);
      const eventMsg = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
      expect(eventMsg.seq).toBe(2);
      expect(eventMsg.events[0]).toMatchObject({ type: 'game-ended', reason: 'abandoned' });
      const roomMsg = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(roomMsg.status).toBe('finished');
    }

    // Advance past t = 80s (another 30s) -> must NOT double-end or increment seq again
    scheduler.advanceBy(30_000);
    await flushMicrotasks();

    const snapshot = await repo.getGameSnapshot(roomCode);
    expect(snapshot?.state.seq).toBe(2);
    expect(snapshot?.state.abandonedBy).toBe(1);
    expect(scheduler.pendingCount()).toBe(0);
  });

  it('migrates host to lowest connected seat after 15s when host disconnects during playing', async () => {
    const { repo, scheduler, wsBaseUrl, roomCode, tokens, clients, views } =
      await setupStarted4PlayerGame();

    // Host (seat 0) disconnects at t = 0
    clients[0].close(1001, 'host dropped');
    await clients[0].waitClose();
    for (const seat of [1, 2, 3] as Seat[]) {
      const presence = PresenceMessageSchema.parse(
        await clients[seat].nextMessageOfType('presence'),
      );
      expect(presence.seat).toBe(0);
      expect(presence.connected).toBe(false);
    }

    // At t = 14_999ms host has not migrated yet
    scheduler.advanceBy(14_999);
    await flushMicrotasks();
    expect((await repo.getRoom(roomCode))?.hostSeat).toBe(0);

    // At t = 15_000ms host migrates to seat 1 (lowest connected seat)
    scheduler.advanceBy(1);
    for (const seat of [1, 2, 3] as Seat[]) {
      const roomMsg = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(roomMsg.hostSeat).toBe(1);
      expect(roomMsg.status).toBe('playing');
    }
    expect((await repo.getRoom(roomCode))?.hostSeat).toBe(1);

    // Host reconnects at t = 25s -> game unpauses, seat 1 remains host
    scheduler.advanceBy(10_000);
    const reconnectedHost = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await reconnectedHost.waitOpen();
    reconnectedHost.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: tokens[0] });
    WelcomeMessageSchema.parse(await reconnectedHost.nextMessageOfType('welcome'));
    const roomSnap = RoomMessageSchema.parse(await reconnectedHost.nextMessageOfType('room'));
    expect(roomSnap.hostSeat).toBe(1);
    const gameSnap = GameMessageSchema.parse(await reconnectedHost.nextMessageOfType('game'));
    expect(gameSnap.myHand).toEqual(views[0].myHand);

    for (const seat of [1, 2, 3] as Seat[]) {
      const backPresence = PresenceMessageSchema.parse(
        await clients[seat].nextMessageOfType('presence'),
      );
      expect(backPresence).toEqual({
        v: PROTOCOL_VERSION,
        t: 'presence',
        seat: 0,
        connected: true,
      });
    }
  });

  it('triggers immediate abandonment when a player intentionally leaves during playing', async () => {
    const { repo, roomCode, clients } = await setupStarted4PlayerGame();

    clients[3].sendJson({ v: PROTOCOL_VERSION, t: 'leave' });
    const closeInfo = await clients[3].waitClose();
    expect(closeInfo.code).toBe(1000);

    for (const seat of [0, 1, 2] as Seat[]) {
      const gameMsg = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(gameMsg.phase).toBe('game-over');
      const eventMsg = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
      expect(eventMsg.events[0]).toMatchObject({ type: 'game-ended', reason: 'abandoned' });
      const roomMsg = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(roomMsg.status).toBe('finished');
      expect(roomMsg.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    }

    const snapshot = await repo.getGameSnapshot(roomCode);
    expect(snapshot?.state.endReason).toBe('abandoned');
    expect(snapshot?.state.abandonedBy).toBe(3);

    // Host can rematch back to lobby with the 3 remaining players
    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'rematch' });
    for (const seat of [0, 1, 2] as Seat[]) {
      const lobbyRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(lobbyRoom.status).toBe('lobby');
      expect(lobbyRoom.players).toHaveLength(3);
    }
  });
});
