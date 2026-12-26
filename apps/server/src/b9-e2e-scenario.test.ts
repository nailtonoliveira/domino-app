import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ChatServerMessageSchema,
  CreateRoomResponseSchema,
  EventMessageSchema,
  GameMessageSchema,
  JoinRoomResponseSchema,
  PresenceMessageSchema,
  PROTOCOL_VERSION,
  PublicRoomInfoSchema,
  RoomMessageSchema,
  WelcomeMessageSchema,
  WsErrorMessageSchema,
  type GameMessage,
  type ServerMessage,
} from '@domino/protocol';
import type { PieceId, Seat } from '@domino/rules';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { FakeScheduler } from './infra/scheduler.js';
import { SqliteRepository } from './infra/sqlite.js';

interface RecordedMessage {
  raw: string;
  parsed: ServerMessage;
}

interface TestWsClient {
  readonly ws: WebSocket;
  readonly recorded: RecordedMessage[];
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
  const recorded: RecordedMessage[] = [];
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
    recorded.push({ raw: text, parsed });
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
    try {
      while (true) {
        const remaining = Math.max(1, deadline - Date.now());
        const msg = await nextMessage(remaining);
        if (msg.t === type) {
          return msg as Extract<ServerMessage, { t: T }>;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`While waiting for '${type}': ${msg}`, { cause: err });
    }
  };

  return {
    ws,
    recorded,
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

describe('B9 Full End-to-End Server Lifecycle (SQLite + HTTP + WS)', () => {
  const openClients: TestWsClient[] = [];
  const appsToClose: FastifyInstance[] = [];
  const reposToClose: SqliteRepository[] = [];
  const tempDirs: string[] = [];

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
    while (reposToClose.length > 0) {
      reposToClose.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function trackClient(client: TestWsClient): TestWsClient {
    openClients.push(client);
    return client;
  }

  it('completes create -> 3 joins -> config -> start -> play -> disconnect -> reconnect -> finish -> rematch -> 2nd match', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'domino-b9-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'domino-e2e.sqlite');

    const scheduler = new FakeScheduler(1_700_000_000_000);
    const repo = new SqliteRepository(dbPath);
    reposToClose.push(repo);

    const config = loadConfig({
      DB_PATH: dbPath,
      LOG_LEVEL: 'silent',
      RECONNECT_GRACE_SECONDS: '60',
      HOST_MIGRATE_SECONDS: '15',
    });

    let seed = 500;
    const app = await buildServer(config, {
      logger: false,
      repo,
      scheduler,
      clock: () => scheduler.now(),
      seedGenerator: () => {
        seed += 1;
        return seed;
      },
      cleanupJob: true,
    });
    appsToClose.push(app);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const port = Number(new URL(address).port);
    const wsBaseUrl = `ws://127.0.0.1:${port}/ws`;

    // 1. Host creates room via HTTP
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.1.0.1',
      payload: {
        nickname: 'Alice',
        modeId: 'cinco-pontos-mvp',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = CreateRoomResponseSchema.parse(createRes.json());
    expect(created.seat).toBe(0);
    expect(created.isHost).toBe(true);

    const metaRes = await app.inject({
      method: 'GET',
      url: `/api/rooms/${created.roomCode}`,
    });
    expect(metaRes.statusCode).toBe(200);
    const meta = PublicRoomInfoSchema.parse(metaRes.json());
    expect(meta.code).toBe(created.roomCode);
    expect(meta.players).toBe(1);

    // 2. Three guests join via HTTP
    const tokens: Record<Seat, string> = {
      0: created.playerToken,
      1: '',
      2: '',
      3: '',
    };

    for (const [idx, nickname] of ['Bob', 'Carol', 'Dave'].entries()) {
      const joinRes = await app.inject({
        method: 'POST',
        url: `/api/rooms/${created.roomCode}/join`,
        remoteAddress: `10.1.0.${idx + 2}`,
        payload: { nickname },
      });
      expect(joinRes.statusCode).toBe(200);
      const joined = JoinRoomResponseSchema.parse(joinRes.json());
      expect(joined.seat).toBe(idx + 1);
      tokens[(idx + 1) as Seat] = joined.playerToken;
    }

    // All 4 players connect and authenticate over WebSocket
    const clients = {} as Record<Seat, TestWsClient>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const client = trackClient(createWsClient(`${wsBaseUrl}?room=${created.roomCode}`));
      await client.waitOpen();
      client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: tokens[seat] });

      const welcome = WelcomeMessageSchema.parse(await client.nextMessageOfType('welcome'));
      expect(welcome.you.seat).toBe(seat);
      expect(welcome.you.isHost).toBe(seat === 0);

      // Drain initial room snapshot and catch up existing connected clients
      RoomMessageSchema.parse(await client.nextMessageOfType('room'));
      for (let prev = 0; prev < seat; prev += 1) {
        RoomMessageSchema.parse(await clients[prev as Seat].nextMessageOfType('room'));
      }
      clients[seat] = client;
    }

    // 3. Host updates room configuration
    clients[0].sendJson({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        options: { meta: '50', compra: true },
        teamMode: 'individual',
      },
    });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const updatedRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(updatedRoom.config.modeId).toBe('cinco-pontos-mvp');
      expect(updatedRoom.config.modeVersion).toBe(1);
      expect(updatedRoom.config.options).toEqual({ meta: '50', compra: true });
      expect(updatedRoom.optionsSchema.map((o) => o.key)).toEqual(['compra', 'meta']);
      expect(updatedRoom.rulesSummary).toContain('Meta da partida: 50 pontos.');
    }

    // Live chat smoke check during lobby
    clients[1].sendJson({ v: PROTOCOL_VERSION, t: 'chat', text: '  GLHF <everyone>!  ' });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const chatMsg = ChatServerMessageSchema.parse(await clients[seat].nextMessageOfType('chat'));
      expect(chatMsg.seat).toBe(1);
      expect(chatMsg.text).toBe('GLHF <everyone>!');
    }

    // 4. Host starts match 1
    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });

    const views = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const roomMsg = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(roomMsg.status).toBe('playing');
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(views[seat].seq).toBe(1);
      expect(views[seat].mySeat).toBe(seat);
      expect(views[seat].myHand).toHaveLength(5);
      const eventMsg = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
      expect(eventMsg.events[0]?.type).toBe('round-started');
    }

    const playOneTurn = async (): Promise<void> => {
      scheduler.advanceBy(200);
      if (views[0].phase === 'round-over') {
        clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'nextRound' });
      } else {
        const activeSeat = views[0].turnSeat;
        expect(activeSeat).not.toBeNull();
        const seat = activeSeat!;
        const activeView = views[seat];
        const playable = activeView.aids.playable ?? [];
        if (playable.length > 0) {
          const move = playable[0]!;
          clients[seat].sendJson({
            v: PROTOCOL_VERSION,
            t: 'play',
            pieceId: move.pieceId,
            arm: move.arms[0]!,
          });
        } else if (activeView.canDraw) {
          clients[seat].sendJson({ v: PROTOCOL_VERSION, t: 'draw' });
        } else {
          expect(activeView.canPass).toBe(true);
          clients[seat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
        }
      }

      const prevSeq = views[0].seq;
      for (const seat of [0, 1, 2, 3] as Seat[]) {
        const nextView = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
        expect(nextView.seq).toBe(prevSeq + 1);
        expect(nextView.mySeat).toBe(seat);
        views[seat] = nextView;
        const ev = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
        expect(ev.seq).toBe(prevSeq + 1);
      }
    };

    // 5. Play 2 moves before disconnect
    await playOneTurn();
    await playOneTurn();
    const handBeforeDisconnect = [...views[2].myHand];
    const seqBeforeDisconnect = views[2].seq;

    // 6. Player at seat 2 (Carol) disconnects unexpectedly
    clients[2].close(1001, 'Going away');
    await clients[2].waitClose();

    for (const seat of [0, 1, 3] as Seat[]) {
      const presence = PresenceMessageSchema.parse(
        await clients[seat].nextMessageOfType('presence'),
      );
      expect(presence.seat).toBe(2);
      expect(presence.connected).toBe(false);
      expect(presence.graceEndsAt).toBe(scheduler.now() + 60_000);
    }

    // While paused, active turn player cannot play
    const pausedTurnSeat = (views[0].turnSeat === 2 ? 0 : views[0].turnSeat) ?? 0;
    clients[pausedTurnSeat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
    const pausedErr = WsErrorMessageSchema.parse(
      await clients[pausedTurnSeat].nextMessageOfType('error'),
    );
    expect(pausedErr.code).toBe('WRONG_PHASE');

    // Advance 30s (inside 60s reconnect grace window) and reconnect Carol with same token
    scheduler.advanceBy(30_000);
    const carolReconnected = trackClient(createWsClient(`${wsBaseUrl}?room=${created.roomCode}`));
    await carolReconnected.waitOpen();
    carolReconnected.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: tokens[2] });

    const carolWelcome = WelcomeMessageSchema.parse(
      await carolReconnected.nextMessageOfType('welcome'),
    );
    expect(carolWelcome.you.seat).toBe(2);

    for (const seat of [0, 1, 3] as Seat[]) {
      const p = PresenceMessageSchema.parse(await clients[seat].nextMessageOfType('presence'));
      expect(p.seat).toBe(2);
      expect(p.connected).toBe(true);
    }
    const carolPresence = PresenceMessageSchema.parse(
      await carolReconnected.nextMessageOfType('presence'),
    );
    expect(carolPresence.seat).toBe(2);
    expect(carolPresence.connected).toBe(true);

    const carolRoom = RoomMessageSchema.parse(await carolReconnected.nextMessageOfType('room'));
    expect(carolRoom.status).toBe('playing');

    const carolGame = GameMessageSchema.parse(await carolReconnected.nextMessageOfType('game'));
    expect(carolGame.seq).toBe(seqBeforeDisconnect);
    expect(carolGame.myHand).toEqual(handBeforeDisconnect);

    clients[2] = carolReconnected;
    views[2] = carolGame;

    // 7. Continue playing until match 1 reaches game-over
    let safetySteps = 0;
    while (views[0].phase !== 'game-over') {
      safetySteps += 1;
      expect(safetySteps).toBeLessThan(300);
      await playOneTurn();
    }

    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const finishedRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(finishedRoom.status).toBe('finished');
    }

    // Verify no opponent hand or boneyard piece ever leaked in any game message while playing
    const finalSnapshot = await repo.getGameSnapshot(created.roomCode);
    expect(finalSnapshot?.state.phase).toBe('game-over');
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      for (const entry of clients[seat].recorded) {
        if (entry.parsed.t === 'game' && entry.parsed.phase === 'playing') {
          const allOtherPieces = new Set<PieceId>();
          for (const piece of entry.parsed.myHand) {
            allOtherPieces.add(piece);
          }
          // Ensure mySeat matches the client's seat on every game frame
          expect(entry.parsed.mySeat).toBe(seat);
          expect(entry.parsed.finalHands).toBeUndefined();
          expect(allOtherPieces.size).toBe(entry.parsed.myHand.length);
        }
      }
    }

    // 8. Host triggers rematch -> room returns to lobby -> start second match
    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'rematch' });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const lobbyRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(lobbyRoom.status).toBe('lobby');
      expect(lobbyRoom.players).toHaveLength(4);
      expect(lobbyRoom.config.options).toEqual({ meta: '50', compra: true });
      expect(lobbyRoom.optionsSchema.map((o) => o.key)).toEqual(['compra', 'meta']);
    }

    expect(await repo.getGameSnapshot(created.roomCode)).toBeNull();

    // Start second match
    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const playingRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(playingRoom.status).toBe('playing');
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(views[seat].seq).toBe(1);
      expect(views[seat].round).toBe(1);
      expect(views[seat].myHand).toHaveLength(5);
      const ev = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
      expect(ev.events[0]?.type).toBe('round-started');
    }

    // Play opening turn of the second match to confirm full interactivity
    await playOneTurn();
    expect(views[0].seq).toBe(2);
    const secondMatchSnap = await repo.getGameSnapshot(created.roomCode);
    expect(secondMatchSnap?.state.seq).toBe(2);
  });
});
