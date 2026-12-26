import {
  CreateRoomResponseSchema,
  JoinRoomResponseSchema,
  PongMessageSchema,
  PROTOCOL_VERSION,
  WelcomeMessageSchema,
  WsErrorMessageSchema,
  type ServerMessage,
} from '@domino/protocol';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { buildServer, type BuildServerOptions } from './app.js';
import { loadConfig } from './config.js';
import { InMemoryRepository } from './infra/memory.js';
import { FakeScheduler } from './infra/scheduler.js';
import { ConnectionRegistry, type WebSocketLike } from './ws/connection-registry.js';
import { WS_CLOSE_CODES, WsActionError } from './ws/gateway.js';

interface TestWsClient {
  readonly ws: WebSocket;
  waitOpen(): Promise<void>;
  nextMessage(timeoutMs?: number): Promise<ServerMessage>;
  waitClose(timeoutMs?: number): Promise<{ code: number; reason: string }>;
  sendJson(payload: unknown): void;
  sendRaw(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
}

function createWsClient(url: string, headers?: Record<string, string>): TestWsClient {
  const ws = new WebSocket(url, { headers });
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
      const waiter = messageWaiters.shift();
      waiter?.reject(err);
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

  return {
    ws,
    waitOpen: () => openPromise,
    nextMessage: (timeoutMs = 2000) => {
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
    },
    waitClose: (timeoutMs = 2000) => {
      return Promise.race([
        closePromise,
        new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(new Error(`Timed out waiting for WS close after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    },
    sendJson: (payload: unknown) => {
      ws.send(JSON.stringify(payload));
    },
    sendRaw: (data: string | Buffer) => {
      ws.send(data);
    },
    close: (code?: number, reason?: string) => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(code, reason);
      }
    },
  };
}

describe('B4 WebSocket Gateway, Scheduler, and ConnectionRegistry', () => {
  const openClients: TestWsClient[] = [];
  const appsToClose: FastifyInstance[] = [];

  afterEach(async () => {
    while (openClients.length > 0) {
      const client = openClients.pop();
      client?.close();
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

  async function startTestServer(
    envOverrides: Record<string, string | undefined> = {},
    serverOptions: BuildServerOptions = {},
  ) {
    const repo = serverOptions.repo ?? new InMemoryRepository();
    const scheduler = new FakeScheduler();
    const connections = serverOptions.connections ?? new ConnectionRegistry();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: 'silent',
      ...envOverrides,
    });

    const app = await buildServer(config, {
      logger: false,
      repo,
      scheduler,
      clock: () => scheduler.now(),
      connections,
      onWsConnect: () => {},
      onWsDisconnect: () => {},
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
      port,
      wsBaseUrl: `ws://127.0.0.1:${port}/ws`,
    };
  }

  async function createRoomAndJoin(app: FastifyInstance) {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: { nickname: 'Alice', modeId: 'cinco-pontos-mvp' },
    });
    expect(createRes.statusCode).toBe(201);
    const host = CreateRoomResponseSchema.parse(createRes.json());

    const joinRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${host.roomCode}/join`,
      remoteAddress: '10.0.0.2',
      payload: { nickname: 'Bob' },
    });
    expect(joinRes.statusCode).toBe(200);
    const guest = JoinRoomResponseSchema.parse(joinRes.json());

    return { roomCode: host.roomCode, host, guest };
  }

  describe('FakeScheduler', () => {
    it('fires timers in chronological order, supports clearTimeout, and handles nested timers', () => {
      const scheduler = new FakeScheduler(1000);
      const fired: string[] = [];

      const cancelledHandle = scheduler.setTimeout(() => fired.push('cancelled'), 50);
      scheduler.setTimeout(() => {
        fired.push(`t1@${scheduler.now()}`);
        scheduler.setTimeout(() => {
          fired.push(`nested@${scheduler.now()}`);
        }, 25);
      }, 100);
      scheduler.setTimeout(() => fired.push(`t2@${scheduler.now()}`), 150);

      scheduler.clearTimeout(cancelledHandle);
      expect(scheduler.pendingCount()).toBe(2);

      scheduler.advanceBy(120);
      expect(fired).toEqual(['t1@1100']);
      expect(scheduler.now()).toBe(1120);

      scheduler.advanceBy(30);
      expect(fired).toEqual(['t1@1100', 'nested@1125', 't2@1150']);
      expect(scheduler.pendingCount()).toBe(0);
    });
  });

  describe('ConnectionRegistry', () => {
    it('replaces old socket cleanly and prevents stale close from removing replacement', () => {
      const registry = new ConnectionRegistry();
      const close1 = vi.fn();
      const send1 = vi.fn();
      const send2 = vi.fn();

      const socket1: WebSocketLike = { readyState: 1, send: send1, close: close1 };
      const socket2: WebSocketLike = { readyState: 1, send: send2, close: vi.fn() };

      const conn1 = {
        roomCode: 'ABCDEF',
        seat: 0 as const,
        tokenHash: 'hash1',
        nickname: 'Alice',
        socket: socket1,
        connectedAt: 1000,
      };
      const conn2 = {
        roomCode: 'ABCDEF',
        seat: 0 as const,
        tokenHash: 'hash1',
        nickname: 'Alice',
        socket: socket2,
        connectedAt: 2000,
      };

      registry.register('ABCDEF', 0, conn1);
      expect(registry.getConnectionCount()).toBe(1);
      expect(registry.getRoomSeats('ABCDEF')).toEqual([0]);

      registry.register('ABCDEF', 0, conn2);
      expect(close1).toHaveBeenCalledWith(4001, 'REPLACED');
      expect(registry.getConnectionCount()).toBe(1);

      // Stale close of conn1 must not remove conn2
      expect(registry.unregister('ABCDEF', 0, conn1)).toBe(false);
      expect(registry.getConnection('ABCDEF', 0)).toBe(conn2);

      const pong: ServerMessage = { v: PROTOCOL_VERSION, t: 'pong', ts: 42 };
      expect(registry.sendTo('ABCDEF', 0, pong)).toBe(true);
      expect(send1).not.toHaveBeenCalled();
      expect(send2).toHaveBeenCalledWith(JSON.stringify(pong));
    });
  });

  it('authenticates valid hello, sends welcome, updates /api/health, and replies pong to ping', async () => {
    const onConnect = vi.fn();
    const onDisconnect = vi.fn();
    const { app, repo, scheduler, wsBaseUrl } = await startTestServer(
      {},
      { onWsConnect: onConnect, onWsDisconnect: onDisconnect },
    );
    const { roomCode, host } = await createRoomAndJoin(app);

    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();

    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    const rawWelcome = await client.nextMessage();
    const welcome = WelcomeMessageSchema.parse(rawWelcome);
    expect(welcome.you).toEqual({
      seat: 0,
      nickname: 'Alice',
      isHost: true,
    });
    expect(welcome.serverTime).toBe(scheduler.now());
    expect(scheduler.pendingCount()).toBe(0);
    expect(onConnect).toHaveBeenCalledTimes(1);

    const healthConnected = await app.inject({ method: 'GET', url: '/api/health' });
    expect(healthConnected.statusCode).toBe(200);
    expect(healthConnected.json()).toMatchObject({
      ok: true,
      rooms: 1,
      connections: 1,
    });

    client.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 123456 });
    const rawPong = await client.nextMessage();
    const pong = PongMessageSchema.parse(rawPong);
    expect(pong.ts).toBe(123456);

    client.close(1000, 'bye');
    await client.waitClose();

    // Allow async close handler to update repo and invoke onDisconnect
    await vi.waitFor(async () => {
      const players = await repo.getPlayersByRoom(roomCode);
      const alice = players.find((p) => p.seat === 0);
      expect(alice?.connected).toBe(false);
      expect(onDisconnect).toHaveBeenCalledTimes(1);
    });

    const healthAfterClose = await app.inject({ method: 'GET', url: '/api/health' });
    expect(healthAfterClose.json()).toMatchObject({
      rooms: 1,
      connections: 0,
    });
  });

  it('rejects invalid token or mismatched room with UNAUTHORIZED and closes socket', async () => {
    const { app, wsBaseUrl } = await startTestServer();
    const { roomCode, host } = await createRoomAndJoin(app);

    // Invalid token
    const badTokenClient = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await badTokenClient.waitOpen();
    badTokenClient.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: 'definitely-not-a-valid-token' });

    const errMsg = WsErrorMessageSchema.parse(await badTokenClient.nextMessage());
    expect(errMsg.code).toBe('UNAUTHORIZED');
    expect(errMsg.ref).toBe('hello');
    const closeInfo = await badTokenClient.waitClose();
    expect(closeInfo.code).toBe(WS_CLOSE_CODES.UNAUTHORIZED);

    // Valid token for wrong room query
    const wrongRoomClient = trackClient(createWsClient(`${wsBaseUrl}?room=ZZZZZZ`));
    await wrongRoomClient.waitOpen();
    wrongRoomClient.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });

    const wrongRoomErr = WsErrorMessageSchema.parse(await wrongRoomClient.nextMessage());
    expect(wrongRoomErr.code).toBe('UNAUTHORIZED');
    const wrongRoomClose = await wrongRoomClient.waitClose();
    expect(wrongRoomClose.code).toBe(WS_CLOSE_CODES.UNAUTHORIZED);
  });

  it('closes unauthenticated connection after 5s hello timeout using FakeScheduler', async () => {
    const { app, scheduler, wsBaseUrl } = await startTestServer();
    const { roomCode } = await createRoomAndJoin(app);

    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();

    // Advance just short of 5s: still alive
    scheduler.advanceBy(4999);
    expect(scheduler.pendingCount()).toBe(1);

    // Advance past 5s: timeout fires immediately without sleeping
    scheduler.advanceBy(1);
    const errMsg = WsErrorMessageSchema.parse(await client.nextMessage());
    expect(errMsg.code).toBe('UNAUTHORIZED');

    const closeInfo = await client.waitClose();
    expect(closeInfo.code).toBe(WS_CLOSE_CODES.AUTH_TIMEOUT);
    expect(closeInfo.reason).toBe('AUTH_TIMEOUT');
  });

  it('returns INVALID_MESSAGE on malformed JSON or strict schema errors without dropping connection', async () => {
    const { app, wsBaseUrl } = await startTestServer();
    const { roomCode, host } = await createRoomAndJoin(app);

    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();
    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    WelcomeMessageSchema.parse(await client.nextMessage());

    // Malformed JSON
    client.sendRaw('{not-json');
    const jsonErr = WsErrorMessageSchema.parse(await client.nextMessage());
    expect(jsonErr.code).toBe('INVALID_MESSAGE');

    // Unknown extra field rejected by .strict()
    client.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 1, extraField: 'nope' });
    const strictErr = WsErrorMessageSchema.parse(await client.nextMessage());
    expect(strictErr.code).toBe('INVALID_MESSAGE');

    // Connection remains alive and responds to valid ping
    client.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 999 });
    const pong = PongMessageSchema.parse(await client.nextMessage());
    expect(pong.ts).toBe(999);
  });

  it('rejects v: 1 messages with UNSUPPORTED_VERSION without closing socket while accepting v: 2', async () => {
    const { app, wsBaseUrl } = await startTestServer();
    const { roomCode, host } = await createRoomAndJoin(app);

    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();

    client.sendJson({ v: 1, t: 'hello', token: host.playerToken });
    const helloV1Err = WsErrorMessageSchema.parse(await client.nextMessage());
    expect(helloV1Err.v).toBe(PROTOCOL_VERSION);
    expect(helloV1Err.code).toBe('UNSUPPORTED_VERSION');
    expect(helloV1Err.ref).toBe('hello');

    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    WelcomeMessageSchema.parse(await client.nextMessage());

    client.sendJson({ v: 1, t: 'ping', ts: 123 });
    const pingV1Err = WsErrorMessageSchema.parse(await client.nextMessage());
    expect(pingV1Err.v).toBe(PROTOCOL_VERSION);
    expect(pingV1Err.code).toBe('UNSUPPORTED_VERSION');
    expect(pingV1Err.ref).toBe('ping');

    client.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 456 });
    const pong = PongMessageSchema.parse(await client.nextMessage());
    expect(pong.ts).toBe(456);
  });

  it('rate-limits >10 actions/sec without dropping, and closes with 1008 on >30 msgs/sec flood', async () => {
    const startHandler = vi.fn();
    const { app, scheduler, wsBaseUrl } = await startTestServer(
      {},
      { wsHandlers: { start: startHandler } },
    );
    const { roomCode, host } = await createRoomAndJoin(app);

    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();
    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    WelcomeMessageSchema.parse(await client.nextMessage());

    // Action #1..10 succeed, #11..15 hit action rate limit (>10/sec) without closing
    for (let i = 0; i < 15; i += 1) {
      client.sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    }

    const rateErrors: ServerMessage[] = [];
    for (let i = 0; i < 5; i += 1) {
      rateErrors.push(await client.nextMessage());
    }
    expect(startHandler).toHaveBeenCalledTimes(10);
    for (const msg of rateErrors) {
      const parsed = WsErrorMessageSchema.parse(msg);
      expect(parsed.code).toBe('RATE_LIMITED');
      expect(parsed.ref).toBe('start');
    }

    // Connection is still open; ping still works
    client.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 777 });
    const pong = PongMessageSchema.parse(await client.nextMessage());
    expect(pong.ts).toBe(777);

    // Advance clock past 1s window and flood >30 messages within 1s
    scheduler.advanceBy(1100);
    for (let i = 0; i < 31; i += 1) {
      client.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: i });
    }

    const closeInfo = await client.waitClose();
    expect(closeInfo.code).toBe(WS_CLOSE_CODES.POLICY_VIOLATION);
    expect(closeInfo.reason).toBe('RATE_LIMITED');
  });

  it('replaces an existing connection with the same token and closes the old socket cleanly', async () => {
    const onDisconnect = vi.fn();
    const { app, repo, wsBaseUrl } = await startTestServer(
      {},
      { onWsDisconnect: onDisconnect },
    );
    const { roomCode, host } = await createRoomAndJoin(app);

    const first = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await first.waitOpen();
    first.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    WelcomeMessageSchema.parse(await first.nextMessage());

    const second = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await second.waitOpen();
    second.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    WelcomeMessageSchema.parse(await second.nextMessage());

    const firstClose = await first.waitClose();
    expect(firstClose.code).toBe(WS_CLOSE_CODES.REPLACED);
    expect(firstClose.reason).toBe('REPLACED');

    // Replacement socket works and health still reports 1 connection
    second.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 555 });
    expect(PongMessageSchema.parse(await second.nextMessage()).ts).toBe(555);

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.json()).toMatchObject({ connections: 1 });

    // Stale close of first socket must not mark player disconnected or trigger onDisconnect
    const players = await repo.getPlayersByRoom(roomCode);
    expect(players.find((p) => p.seat === 0)?.connected).toBe(true);
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it('rejects disallowed Origin headers with 1008 and allows configured/same-origin', async () => {
    const { app, port, wsBaseUrl } = await startTestServer({
      ALLOWED_ORIGINS: 'https://allowed.example.com',
    });
    const { roomCode, host } = await createRoomAndJoin(app);

    const disallowed = trackClient(
      createWsClient(`${wsBaseUrl}?room=${roomCode}`, {
        Origin: 'https://evil.example.com',
      }),
    );
    const disallowedClose = await disallowed.waitClose();
    expect(disallowedClose.code).toBe(WS_CLOSE_CODES.POLICY_VIOLATION);

    const allowedByConfig = trackClient(
      createWsClient(`${wsBaseUrl}?room=${roomCode}`, {
        Origin: 'https://allowed.example.com',
      }),
    );
    await allowedByConfig.waitOpen();
    allowedByConfig.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    expect(WelcomeMessageSchema.parse(await allowedByConfig.nextMessage()).you.seat).toBe(0);

    const sameOrigin = trackClient(
      createWsClient(`${wsBaseUrl}?room=${roomCode}`, {
        Origin: `http://127.0.0.1:${port}`,
      }),
    );
    await sameOrigin.waitOpen();
    sameOrigin.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    expect(WelcomeMessageSchema.parse(await sameOrigin.nextMessage()).you.seat).toBe(0);
  });

  it('closes connections sending messages larger than 2 KB (2048 bytes)', async () => {
    const { app, wsBaseUrl } = await startTestServer();
    const { roomCode, host } = await createRoomAndJoin(app);

    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();
    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });
    WelcomeMessageSchema.parse(await client.nextMessage());

    const oversizedPayload = JSON.stringify({
      v: PROTOCOL_VERSION,
      t: 'chat',
      text: 'x'.repeat(2100),
    });
    expect(Buffer.byteLength(oversizedPayload, 'utf8')).toBeGreaterThan(2048);

    client.sendRaw(oversizedPayload);
    const closeInfo = await client.waitClose();
    expect(closeInfo.code).toBe(WS_CLOSE_CODES.MESSAGE_TOO_BIG);
  });

  it('dispatches authenticated messages with seat derived strictly from token and surfaces WsActionError', async () => {
    const received: Array<{ seat: number; nickname: string; pieceId: string; arm: string }> = [];
    const { app, wsBaseUrl } = await startTestServer(
      {},
      {
        wsHandlers: {
          play: (ctx, msg) => {
            received.push({
              seat: ctx.seat,
              nickname: ctx.nickname,
              pieceId: msg.pieceId,
              arm: msg.arm,
            });
            ctx.send({
              v: PROTOCOL_VERSION,
              t: 'event',
              seq: 1,
              events: [{ type: 'played', seat: ctx.seat, pieceId: msg.pieceId, arm: msg.arm }],
            });
          },
          draw: () => {
            throw new WsActionError('CANNOT_DRAW', 'Drawing is disabled');
          },
          pass: undefined,
        },
      },
    );
    const { roomCode, guest } = await createRoomAndJoin(app);

    const guestClient = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await guestClient.waitOpen();

    // Action before hello is rejected as UNAUTHORIZED
    guestClient.sendJson({ v: PROTOCOL_VERSION, t: 'play', pieceId: '6-6', arm: 'left' });
    const unauthErr = WsErrorMessageSchema.parse(await guestClient.nextMessage());
    expect(unauthErr.code).toBe('UNAUTHORIZED');

    // Authenticate as guest (seat 1)
    guestClient.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: guest.playerToken });
    const welcome = WelcomeMessageSchema.parse(await guestClient.nextMessage());
    expect(welcome.you).toEqual({ seat: 1, nickname: 'Bob', isHost: false });

    // Valid play dispatches with seat=1 from token
    guestClient.sendJson({ v: PROTOCOL_VERSION, t: 'play', pieceId: '6-6', arm: 'left' });
    const eventMsg = await guestClient.nextMessage();
    expect(eventMsg.t).toBe('event');
    expect(received).toEqual([
      { seat: 1, nickname: 'Bob', pieceId: '6-6', arm: 'left' },
    ]);

    // Handler throwing WsActionError sends typed WS error without closing socket
    guestClient.sendJson({ v: PROTOCOL_VERSION, t: 'draw' });
    const drawErr = WsErrorMessageSchema.parse(await guestClient.nextMessage());
    expect(drawErr.code).toBe('CANNOT_DRAW');
    expect(drawErr.ref).toBe('draw');

    // Unhandled action returns clean error without crashing
    guestClient.sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
    const passErr = WsErrorMessageSchema.parse(await guestClient.nextMessage());
    expect(passErr.code).toBe('INVALID_MESSAGE');
    expect(passErr.ref).toBe('pass');
  });
});
