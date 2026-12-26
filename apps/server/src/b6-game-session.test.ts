import {
  CreateRoomResponseSchema,
  EventMessageSchema,
  GameMessageSchema,
  JoinRoomResponseSchema,
  PROTOCOL_VERSION,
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
import { buildServer, type BuildServerOptions } from './app.js';
import { loadConfig } from './config.js';
import { GameSessionService } from './domain/game-session.js';
import { InMemoryRepository } from './infra/memory.js';
import { InMemoryModeRepository } from './infra/mode-memory.js';
import { FakeScheduler } from './infra/scheduler.js';
import { ConnectionRegistry } from './ws/connection-registry.js';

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

describe('B6 GameSessionService', () => {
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

  async function startGameServer(
    serverOptions: Partial<BuildServerOptions> = {},
  ) {
    const fakeScheduler = new FakeScheduler();
    const scheduler = serverOptions.scheduler ?? fakeScheduler;
    const repo = serverOptions.repo ?? new InMemoryRepository();
    const connections = serverOptions.connections ?? new ConnectionRegistry();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: 'silent',
    });

    let seedCounter = 100;
    const app = await buildServer(config, {
      logger: false,
      repo,
      scheduler,
      clock: () => scheduler.now(),
      connections,
      seedGenerator: () => {
        seedCounter += 1;
        return seedCounter;
      },
      ...serverOptions,
    });
    appsToClose.push(app);

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const port = Number(new URL(address).port);
    return {
      app,
      config,
      repo,
      scheduler: fakeScheduler,
      connections,
      wsBaseUrl: `ws://127.0.0.1:${port}/ws`,
    };
  }

  async function create4PlayerGame(
    app: FastifyInstance,
    wsBaseUrl: string,
    options: Record<string, unknown> = { meta: '50', compra: true },
    modeId = 'cinco-pontos-mvp',
  ) {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: {
        nickname: 'Alice',
        modeId,
        options,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const host = CreateRoomResponseSchema.parse(createRes.json());

    const guests = [];
    for (const [idx, name] of ['Bob', 'Carol', 'Dave'].entries()) {
      const joinRes = await app.inject({
        method: 'POST',
        url: `/api/rooms/${host.roomCode}/join`,
        remoteAddress: `10.0.0.${idx + 2}`,
        payload: { nickname: name },
      });
      expect(joinRes.statusCode).toBe(200);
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

    // Drain initial room updates from subsequent joins
    for (const seat of [0, 1, 2] as Seat[]) {
      for (let i = seat; i < 3; i += 1) {
        await clients[seat].nextMessageOfType('room');
      }
    }

    return { roomCode: host.roomCode, tokens, clients };
  }

  it('plays a complete 4-player match to game_over without ever leaking hidden tiles, with strictly increasing seq and rematch', async () => {
    const { app, repo, scheduler, wsBaseUrl } = await startGameServer();
    const { roomCode, clients } = await create4PlayerGame(app, wsBaseUrl, {
      meta: '50',
      compra: true,
    });

    // Track actual hands & boneyard by seq from authoritative snapshots for leak verification
    const snapshotsBySeq = new Map<
      number,
      { hands: Record<Seat, PieceId[]>; boneyard: PieceId[]; boardPieces: Set<PieceId> }
    >();

    const recordSnapshot = async () => {
      const snap = await repo.getGameSnapshot(roomCode);
      expect(snap).not.toBeNull();
      if (snap && snap.state.schemaVersion === 2) {
        const boardPieces = new Set<PieceId>();
        if (snap.state.board.center) {
          boardPieces.add(snap.state.board.center.pieceId);
        }
        for (const arm of ['left', 'right', 'up', 'down'] as const) {
          for (const placed of snap.state.board.arms[arm]) {
            boardPieces.add(placed.pieceId);
          }
        }
        snapshotsBySeq.set(snap.state.seq, {
          hands: {
            0: [...snap.state.hands[0]],
            1: [...snap.state.hands[1]],
            2: [...snap.state.hands[2]],
            3: [...snap.state.hands[3]],
          },
          boneyard: [...snap.state.boneyard],
          boardPieces,
        });
      }
    };

    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });

    const views = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const roomMsg = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(roomMsg.status).toBe('playing');
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(views[seat].seq).toBe(1);
      expect(views[seat].mySeat).toBe(seat);
      expect(views[seat].myHand).toHaveLength(5);
      expect(views[seat].finalHands).toBeUndefined();
      const eventMsg = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
      expect(eventMsg.seq).toBe(1);
      expect(eventMsg.events[0]?.type).toBe('round-started');
    }
    await recordSnapshot();

    let lastSeq = 1;
    let steps = 0;
    let sawNextRound = false;
    let sawDrawOrPass = false;

    while (views[0].phase !== 'game-over') {
      steps += 1;
      expect(steps).toBeLessThan(300);
      scheduler.advanceBy(1_500);

      if (views[0].phase === 'round-over') {
        for (const seat of [0, 1, 2, 3] as Seat[]) {
          expect(views[seat].finalHands).toBeDefined();
        }
        sawNextRound = true;
        // Any connected player (e.g. non-host seat 2) can trigger nextRound
        clients[2].sendJson({ v: PROTOCOL_VERSION, t: 'nextRound' });
      } else {
        const turnSeat = views[0].turnSeat;
        expect(turnSeat).not.toBeNull();
        const activeSeat = turnSeat!;
        const activeView = views[activeSeat];
        const playable = activeView.aids.playable ?? [];

        if (playable.length > 0) {
          const move = playable[0]!;
          clients[activeSeat].sendJson({
            v: PROTOCOL_VERSION,
            t: 'play',
            pieceId: move.pieceId,
            arm: move.arms[0]!,
          });
        } else if (activeView.canDraw) {
          sawDrawOrPass = true;
          clients[activeSeat].sendJson({ v: PROTOCOL_VERSION, t: 'draw' });
        } else {
          expect(activeView.canPass).toBe(true);
          sawDrawOrPass = true;
          clients[activeSeat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
        }
      }

      for (const seat of [0, 1, 2, 3] as Seat[]) {
        const nextView = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
        expect(nextView.seq).toBe(lastSeq + 1);
        expect(nextView.mySeat).toBe(seat);
        views[seat] = nextView;
        const ev = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
        expect(ev.seq).toBe(lastSeq + 1);
      }

      lastSeq += 1;
      await recordSnapshot();
    }

    expect(views[0].phase).toBe('game-over');
    expect(views[0].turnSeat).toBeNull();
    expect(sawNextRound || sawDrawOrPass || lastSeq > 5).toBe(true);

    // Room transitioned to finished
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const finishedRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(finishedRoom.status).toBe('finished');
    }

    // Leak scan: inspect EVERY raw WS message recorded for EVERY seat
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      for (const entry of clients[seat].recorded) {
        if (entry.parsed.t === 'game') {
          const msg = entry.parsed;
          if (msg.phase === 'playing') {
            const snap = snapshotsBySeq.get(msg.seq);
            expect(snap).toBeDefined();
            if (snap) {
              const forbiddenPieces = new Set<PieceId>();
              for (const otherSeat of [0, 1, 2, 3] as Seat[]) {
                if (otherSeat !== seat) {
                  for (const piece of snap.hands[otherSeat]) {
                    forbiddenPieces.add(piece);
                  }
                }
              }
              for (const piece of snap.boneyard) {
                forbiddenPieces.add(piece);
              }
              // Remove any piece that is legitimately in seat's hand or on board
              for (const piece of snap.hands[seat]) {
                forbiddenPieces.delete(piece);
              }
              for (const piece of snap.boardPieces) {
                forbiddenPieces.delete(piece);
              }

              // Also inspect structured fields (excluding remainingByNumber numeric array)
              const checkablePayload = JSON.stringify({
                myHand: msg.myHand,
                board: msg.board,
                aids: {
                  playable: msg.aids.playable,
                  scoringMoves: msg.aids.scoringMoves,
                  suggested: msg.aids.suggested,
                },
                finalHands: msg.finalHands,
              });
              for (const secretPiece of forbiddenPieces) {
                expect(checkablePayload).not.toContain(`"${secretPiece}"`);
              }
            }
          }
        } else if (entry.parsed.t === 'event') {
          for (const ev of entry.parsed.events) {
            if (ev.type === 'drew') {
              // 'drew' event must NEVER contain pieceId
              expect(Object.keys(ev)).toEqual(['type', 'seat']);
            }
          }
        }
      }
    }

    // Non-host cannot trigger rematch
    clients[1].sendJson({ v: PROTOCOL_VERSION, t: 'rematch' });
    const notHostErr = WsErrorMessageSchema.parse(await clients[1].nextMessageOfType('error'));
    expect(notHostErr.code).toBe('NOT_HOST');

    // Host triggers rematch -> returns room to lobby, then host can start a fresh match
    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'rematch' });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const lobbyRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(lobbyRoom.status).toBe('lobby');
      expect(lobbyRoom.players).toHaveLength(4);
    }
    expect(await repo.getGameSnapshot(roomCode)).toBeNull();

    // Fresh match starts cleanly at seq=1, round=1
    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const freshRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(freshRoom.status).toBe('playing');
      const freshGame = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(freshGame.seq).toBe(1);
      expect(freshGame.round).toBe(1);
      expect(freshGame.phase).toBe('playing');
    }
  });

  it('rejects out-of-turn play with NOT_YOUR_TURN and invalid rule actions without crashing', async () => {
    const { app, wsBaseUrl } = await startGameServer();
    const { clients } = await create4PlayerGame(app, wsBaseUrl);

    // Wrong phase before start
    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'draw' });
    const wrongPhaseErr = WsErrorMessageSchema.parse(await clients[0].nextMessageOfType('error'));
    expect(wrongPhaseErr.code).toBe('WRONG_PHASE');

    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    const views = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      await clients[seat].nextMessageOfType('room');
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      await clients[seat].nextMessageOfType('event');
    }

    const turnSeat = views[0].turnSeat!;
    const otherSeat = (((turnSeat + 1) % 4) as Seat);

    // Out-of-turn play -> NOT_YOUR_TURN
    clients[otherSeat].sendJson({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: views[otherSeat].myHand[0]!,
      arm: 'left',
    });
    const turnErr = WsErrorMessageSchema.parse(
      await clients[otherSeat].nextMessageOfType('error'),
    );
    expect(turnErr.code).toBe('NOT_YOUR_TURN');
    expect(turnErr.ref).toBe('play');

    // Active player plays a piece not in hand -> PIECE_NOT_IN_HAND
    const notOwnedPiece = (['0-0', '0-1', '6-6', '5-5', '4-4', '3-3'] as PieceId[]).find(
      (p) => !views[turnSeat].myHand.includes(p),
    )!;
    clients[turnSeat].sendJson({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: notOwnedPiece,
      arm: 'left',
    });
    const notInHandErr = WsErrorMessageSchema.parse(
      await clients[turnSeat].nextMessageOfType('error'),
    );
    expect(notInHandErr.code).toBe('PIECE_NOT_IN_HAND');

    // Active player still has valid turn and can make their legal opening play
    const legal = views[turnSeat].aids.playable![0]!;
    clients[turnSeat].sendJson({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: legal.pieceId,
      arm: legal.arms[0]!,
    });
    const updated = GameMessageSchema.parse(await clients[turnSeat].nextMessageOfType('game'));
    expect(updated.seq).toBe(2);
    expect(updated.board.center).not.toBeNull();
  });

  it('restores active sessions across server restart from shared repository and resumes exact state and seq', async () => {
    const sharedRepo = new InMemoryRepository();
    const sharedModeRepo = new InMemoryModeRepository();
    const { app: app1, wsBaseUrl: wsUrl1 } = await startGameServer({
      repo: sharedRepo,
      modeRepository: sharedModeRepo,
    });
    const { roomCode, tokens, clients: clients1 } = await create4PlayerGame(app1, wsUrl1, {
      meta: '100',
      compra: true,
    });

    clients1[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    let latestView!: GameMessage;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      await clients1[seat].nextMessageOfType('room');
      const g = GameMessageSchema.parse(await clients1[seat].nextMessageOfType('game'));
      await clients1[seat].nextMessageOfType('event');
      if (seat === 0) {
        latestView = g;
      }
    }

    // Play 3 moves before server restart (seq becomes 4)
    const views = { 0: latestView } as Record<Seat, GameMessage>;
    for (const seat of [1, 2, 3] as Seat[]) {
      const snap = await sharedRepo.getGameSnapshot(roomCode);
      expect(snap).not.toBeNull();
      views[seat] = {
        ...latestView,
        mySeat: seat,
        myHand: [...snap!.state.hands[seat]],
      };
    }

    for (let step = 0; step < 3; step += 1) {
      const turnSeat = views[0].turnSeat!;
      const activeView = views[turnSeat];
      const playable = activeView.aids.playable ?? [];
      if (playable.length > 0) {
        clients1[turnSeat].sendJson({
          v: PROTOCOL_VERSION,
          t: 'play',
          pieceId: playable[0]!.pieceId,
          arm: playable[0]!.arms[0]!,
        });
      } else if (activeView.canDraw) {
        clients1[turnSeat].sendJson({ v: PROTOCOL_VERSION, t: 'draw' });
      } else {
        clients1[turnSeat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
      }
      for (const seat of [0, 1, 2, 3] as Seat[]) {
        views[seat] = GameMessageSchema.parse(await clients1[seat].nextMessageOfType('game'));
        await clients1[seat].nextMessageOfType('event');
      }
    }

    const savedBeforeRestart = await sharedRepo.getGameSnapshot(roomCode);
    expect(savedBeforeRestart?.state.seq).toBe(4);
    expect(savedBeforeRestart?.state.schemaVersion).toBe(2);

    // Close all server-1 clients and shut down server 1 cleanly
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      clients1[seat].close(1000, 'server restart');
      await clients1[seat].waitClose();
    }
    await app1.close();
    appsToClose.pop();

    // Spin up server 2 with the SAME repository and explicit GameSessionService.restoreSessions()
    const scheduler2 = new FakeScheduler();
    const connections2 = new ConnectionRegistry();
    const config2 = loadConfig({ DB_PATH: '', LOG_LEVEL: 'silent' });
    const sessionService2 = new GameSessionService({
      repo: sharedRepo,
      modeRepository: sharedModeRepo,
      connections: connections2,
      scheduler: scheduler2,
      config: config2,
    });
    const restoredCount = await sessionService2.restoreSessions();
    expect(restoredCount).toBe(1);

    const { wsBaseUrl: wsUrl2 } = await startGameServer({
      repo: sharedRepo,
      modeRepository: sharedModeRepo,
      scheduler: scheduler2,
      connections: connections2,
      gameSessionService: sessionService2,
    });

    // Reconnect all 4 players to server 2 with their saved tokens
    const clients2 = {} as Record<Seat, TestWsClient>;
    const restoredViews = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const client = trackClient(createWsClient(`${wsUrl2}?room=${roomCode}`));
      await client.waitOpen();
      client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: tokens[seat] });
      WelcomeMessageSchema.parse(await client.nextMessageOfType('welcome'));
      const r = RoomMessageSchema.parse(await client.nextMessageOfType('room'));
      expect(r.status).toBe('playing');
      restoredViews[seat] = GameMessageSchema.parse(await client.nextMessageOfType('game'));
      expect(restoredViews[seat].seq).toBe(4);
      expect(restoredViews[seat].myHand).toEqual(savedBeforeRestart!.state.hands[seat]);
      if (savedBeforeRestart?.state.schemaVersion === 2) {
        expect(restoredViews[seat].board.center).toEqual(savedBeforeRestart.state.board.center);
        expect(restoredViews[seat].board.arms).toEqual(savedBeforeRestart.state.board.arms);
        expect(restoredViews[seat].board.spinner).toEqual(savedBeforeRestart.state.board.spinner);
      }
      clients2[seat] = client;
    }

    // Play next move on server 2 -> seq increments from 4 to 5
    const nextTurnSeat = restoredViews[0].turnSeat!;
    const nextMove = restoredViews[nextTurnSeat].aids.playable?.[0];
    if (nextMove) {
      clients2[nextTurnSeat].sendJson({
        v: PROTOCOL_VERSION,
        t: 'play',
        pieceId: nextMove.pieceId,
        arm: nextMove.arms[0]!,
      });
    } else if (restoredViews[nextTurnSeat].canDraw) {
      clients2[nextTurnSeat].sendJson({ v: PROTOCOL_VERSION, t: 'draw' });
    } else {
      clients2[nextTurnSeat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
    }

    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const g = GameMessageSchema.parse(await clients2[seat].nextMessageOfType('game'));
      expect(g.seq).toBe(5);
      const ev = EventMessageSchema.parse(await clients2[seat].nextMessageOfType('event'));
      expect(ev.seq).toBe(5);
    }
  });
});
