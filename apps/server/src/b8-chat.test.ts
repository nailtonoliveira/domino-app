import {
  ChatServerMessageSchema,
  CreateRoomResponseSchema,
  JoinRoomResponseSchema,
  PROTOCOL_VERSION,
  RoomMessageSchema,
  WelcomeMessageSchema,
  WsErrorMessageSchema,
  type ServerMessage,
} from '@domino/protocol';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildServer, type BuildServerOptions } from './app.js';
import { loadConfig } from './config.js';
import { ChatService } from './domain/chat-service.js';
import { InMemoryRepository } from './infra/memory.js';
import { FakeScheduler } from './infra/scheduler.js';
import { ConnectionRegistry } from './ws/connection-registry.js';
import type { AuthenticatedContext } from './ws/gateway.js';

interface TestWsClient {
  readonly ws: WebSocket;
  waitOpen(): Promise<void>;
  nextMessage(timeoutMs?: number): Promise<ServerMessage>;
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

describe('B8 ChatService', () => {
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

  async function startChatServer(serverOptions: BuildServerOptions = {}) {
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
      clock: scheduler.clock,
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

  async function connectPlayer(wsBaseUrl: string, roomCode: string, token: string) {
    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${roomCode}`));
    await client.waitOpen();
    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token });
    WelcomeMessageSchema.parse(await client.nextMessage());
    RoomMessageSchema.parse(await client.nextMessage());
    return client;
  }

  async function setupTwoPlayers(app: FastifyInstance) {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: { nickname: 'Alice', modeId: 'cinco-pontos-mvp' },
    });
    const host = CreateRoomResponseSchema.parse(createRes.json());

    const joinRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${host.roomCode}/join`,
      remoteAddress: '10.0.0.2',
      payload: { nickname: 'Bob' },
    });
    const guest = JoinRoomResponseSchema.parse(joinRes.json());

    return { roomCode: host.roomCode, host, guest };
  }

  it('broadcasts valid chat messages to all connected players with sender seat and nickname', async () => {
    const { app, scheduler, wsBaseUrl } = await startChatServer();
    const { roomCode, host, guest } = await setupTwoPlayers(app);

    const aliceClient = await connectPlayer(wsBaseUrl, roomCode, host.playerToken);
    const bobClient = await connectPlayer(wsBaseUrl, roomCode, guest.playerToken);
    RoomMessageSchema.parse(await aliceClient.nextMessage());

    bobClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'chat',
      text: '  Boa jogada!  ',
    });

    const msgForAlice = ChatServerMessageSchema.parse(await aliceClient.nextMessage());
    const msgForBob = ChatServerMessageSchema.parse(await bobClient.nextMessage());

    for (const msg of [msgForAlice, msgForBob]) {
      expect(msg.seat).toBe(1);
      expect(msg.nickname).toBe('Bob');
      expect(msg.text).toBe('Boa jogada!');
      expect(msg.ts).toBe(scheduler.now());
      expect(msg.id.length).toBeGreaterThan(0);
    }
  });

  it('rejects 281-char, empty, and control-only chat messages with INVALID_MESSAGE', async () => {
    const { app, repo, connections, scheduler, wsBaseUrl } = await startChatServer();
    const { roomCode, host } = await setupTwoPlayers(app);
    const aliceClient = await connectPlayer(wsBaseUrl, roomCode, host.playerToken);

    // 281 characters rejected at gateway schema / service validation
    aliceClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'chat',
      text: 'a'.repeat(281),
    });
    const longErr = WsErrorMessageSchema.parse(await aliceClient.nextMessage());
    expect(longErr.code).toBe('INVALID_MESSAGE');

    // Control-characters-only payload passes whitespace trim in schema, must be rejected after stripping
    aliceClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'chat',
      text: '\u0000\u0007\u001b\u007f',
    });
    const ctrlErr = WsErrorMessageSchema.parse(await aliceClient.nextMessage());
    expect(ctrlErr.code).toBe('INVALID_MESSAGE');
    expect(ctrlErr.ref).toBe('chat');

    // Direct unit check on ChatService for 281-char and empty strings
    const chatService = new ChatService({ repo, connections, clock: scheduler.clock });
    const fakeCtx = {
      roomCode,
      seat: 0 as const,
      nickname: 'Alice',
      tokenHash: 'unused',
      connection: connections.getConnection(roomCode, 0)!,
      send: () => true,
      sendError: () => true,
    } satisfies AuthenticatedContext;

    await expect(
      chatService.handleChat(fakeCtx, { v: PROTOCOL_VERSION, t: 'chat', text: 'b'.repeat(281) }),
    ).rejects.toMatchObject({ code: 'INVALID_MESSAGE' });
    await expect(
      chatService.handleChat(fakeCtx, {
        v: PROTOCOL_VERSION,
        t: 'chat',
        text: '   \u0001\u0002   ',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_MESSAGE' });
  });

  it('strips control characters and preserves <script> and HTML literally as plain text', async () => {
    const { app, wsBaseUrl } = await startChatServer();
    const { roomCode, host } = await setupTwoPlayers(app);
    const aliceClient = await connectPlayer(wsBaseUrl, roomCode, host.playerToken);

    aliceClient.sendJson({
      v: PROTOCOL_VERSION,
      t: 'chat',
      text: ' \u0000<script>alert(1)</script>\u0007 & <b>ok</b>\u007f ',
    });

    const chatMsg = ChatServerMessageSchema.parse(await aliceClient.nextMessage());
    expect(chatMsg.text).toBe('<script>alert(1)</script> & <b>ok</b>');
  });

  it('enforces 1 msg/sec with burst of 3 rate limit and recovers after 1 second via FakeScheduler', async () => {
    const { app, scheduler, wsBaseUrl } = await startChatServer();
    const { roomCode, host, guest } = await setupTwoPlayers(app);

    const aliceClient = await connectPlayer(wsBaseUrl, roomCode, host.playerToken);
    const bobClient = await connectPlayer(wsBaseUrl, roomCode, guest.playerToken);
    await aliceClient.nextMessage(); // bob joined room snapshot

    // Burst of 3 allowed immediately at t = now
    for (let i = 1; i <= 3; i += 1) {
      aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'chat', text: `msg-${i}` });
    }
    for (let i = 1; i <= 3; i += 1) {
      const aMsg = ChatServerMessageSchema.parse(await aliceClient.nextMessage());
      const bMsg = ChatServerMessageSchema.parse(await bobClient.nextMessage());
      expect(aMsg.text).toBe(`msg-${i}`);
      expect(bMsg.text).toBe(`msg-${i}`);
    }

    // 4th message within 1s is rejected with RATE_LIMITED without disconnecting
    aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'chat', text: 'msg-4' });
    const rateErr = WsErrorMessageSchema.parse(await aliceClient.nextMessage());
    expect(rateErr.code).toBe('RATE_LIMITED');
    expect(rateErr.ref).toBe('chat');

    // Bob has an independent per-(roomCode, seat) bucket and can still send immediately
    bobClient.sendJson({ v: PROTOCOL_VERSION, t: 'chat', text: 'bob-ok' });
    expect(ChatServerMessageSchema.parse(await bobClient.nextMessage()).text).toBe('bob-ok');
    expect(ChatServerMessageSchema.parse(await aliceClient.nextMessage()).text).toBe('bob-ok');

    // Advance 1000ms -> 1 token recovered -> Alice can send 1 more message, 2nd is limited
    scheduler.advanceBy(1_000);
    aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'chat', text: 'msg-after-1s' });
    expect(ChatServerMessageSchema.parse(await aliceClient.nextMessage()).text).toBe(
      'msg-after-1s',
    );
    expect(ChatServerMessageSchema.parse(await bobClient.nextMessage()).text).toBe(
      'msg-after-1s',
    );

    aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'chat', text: 'msg-too-soon' });
    const rateErr2 = WsErrorMessageSchema.parse(await aliceClient.nextMessage());
    expect(rateErr2.code).toBe('RATE_LIMITED');
  });

  it('stores no chat history and never replays past messages to newly joining players', async () => {
    const { app, repo, wsBaseUrl } = await startChatServer();
    const { roomCode, host } = await setupTwoPlayers(app);

    const aliceClient = await connectPlayer(wsBaseUrl, roomCode, host.playerToken);
    aliceClient.sendJson({ v: PROTOCOL_VERSION, t: 'chat', text: 'Secret before Carol joins' });
    ChatServerMessageSchema.parse(await aliceClient.nextMessage());

    expect(await repo.getChatMessages(roomCode)).toEqual([]);

    // Carol joins and connects AFTER Alice sent the chat message
    const joinRes = await app.inject({
      method: 'POST',
      url: `/api/rooms/${roomCode}/join`,
      remoteAddress: '10.0.0.3',
      payload: { nickname: 'Carol' },
    });
    const carol = JoinRoomResponseSchema.parse(joinRes.json());
    const carolClient = await connectPlayer(wsBaseUrl, roomCode, carol.playerToken);

    // Send a ping to confirm no queued chat messages arrive before pong
    carolClient.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 42 });
    const nextMsg = await carolClient.nextMessage();
    expect(nextMsg.t).toBe('pong');
  });
});
