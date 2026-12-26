import {
  BonusEventSchema,
  CreateRoomResponseSchema,
  EventMessageSchema,
  GameMessageSchema,
  JoinRoomResponseSchema,
  PROTOCOL_VERSION,
  RoomMessageSchema,
  ServerMessageSchema,
  WelcomeMessageSchema,
  WsErrorMessageSchema,
  type GameMessage,
  type ServerMessage,
} from '@domino/protocol';
import {
  describeRuleSet,
  getPresetRuleSet,
  type Arm,
  type GameState,
  type PieceId,
  type Seat,
  DEFAULT_GAME_CONFIG,
} from '@domino/rules';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildServer, type BuildServerOptions } from './app.js';
import { loadConfig } from './config.js';
import { GameSessionService } from './domain/game-session.js';
import { InMemoryRepository } from './infra/memory.js';
import { InMemoryModeRepository } from './infra/mode-memory.js';
import { computeRuleSetHash, extractPublicOptions } from './infra/mode-repository.js';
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

const FORBIDDEN_KEYS_ALWAYS = new Set([
  'ruleSet',
  'ruleset',
  'binds',
  'cancelOnBlock',
  'sideArmsUnlock',
]);

function assertNoLeakyKeys(
  value: unknown,
  path: string[] = [],
  allowBooleanBoardSpinner = false,
): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoLeakyKeys(value[i], [...path, String(i)], allowBooleanBoardSpinner);
    }
    return;
  }
  if (typeof value !== 'object' || value === null) {
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    const nextPath = [...path, key];
    expect(FORBIDDEN_KEYS_ALWAYS.has(key), `Forbidden key at ${nextPath.join('.')}`).toBe(false);
    if (key === 'spinner') {
      const isAllowedBoardSpinner =
        allowBooleanBoardSpinner &&
        path.length === 1 &&
        path[0] === 'board' &&
        typeof entry === 'boolean';
      expect(isAllowedBoardSpinner, `Unexpected spinner field at ${nextPath.join('.')}`).toBe(
        true,
      );
    }
    assertNoLeakyKeys(entry, nextPath, allowBooleanBoardSpinner);
  }
}

describe('GS4 GameSession v2', () => {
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
    initialSeed = 100,
  ) {
    const fakeScheduler = new FakeScheduler(1_700_000_000_000);
    const scheduler = serverOptions.scheduler ?? fakeScheduler;
    const repo = serverOptions.repo ?? new InMemoryRepository();
    const modeRepository = serverOptions.modeRepository ?? new InMemoryModeRepository();
    const connections = serverOptions.connections ?? new ConnectionRegistry();
    const config = loadConfig({
      DB_PATH: '',
      LOG_LEVEL: 'silent',
    });

    let seedCounter = initialSeed;
    const app = await buildServer(config, {
      logger: false,
      repo,
      modeRepository,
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
      modeRepository,
      scheduler: fakeScheduler,
      connections,
      wsBaseUrl: `ws://127.0.0.1:${port}/ws`,
    };
  }

  async function create4PlayerGame(
    app: FastifyInstance,
    wsBaseUrl: string,
    modeId: string,
    options: Record<string, unknown>,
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
      const roomSnap = RoomMessageSchema.parse(await client.nextMessageOfType('room'));
      expect(roomSnap.optionsSchema.length).toBeGreaterThan(0);
      expect(roomSnap.rulesSummary.length).toBeGreaterThan(0);
      clients[seat] = client;
    }

    for (const seat of [0, 1, 2] as Seat[]) {
      for (let i = seat; i < 3; i += 1) {
        const updateRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
        expect(updateRoom.optionsSchema.length).toBeGreaterThan(0);
        expect(updateRoom.rulesSummary.length).toBeGreaterThan(0);
      }
    }

    return { roomCode: host.roomCode, tokens, clients };
  }

  it('plays a complete 4-client bucho match (cinco-pontos-familia) exercising all 4 arms, bonus events, and zero-leak scan', async () => {
    const { app, repo, scheduler, wsBaseUrl } = await startGameServer({}, 100);
    const { roomCode, clients } = await create4PlayerGame(
      app,
      wsBaseUrl,
      'cinco-pontos-familia',
      {
        bucho: true,
        compra: false,
        meta: '50',
      },
    );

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
      expect(roomMsg.optionsSchema.length).toBeGreaterThan(0);
      expect(roomMsg.rulesSummary.length).toBeGreaterThan(0);

      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      expect(views[seat].seq).toBe(1);
      expect(views[seat].myHand).toHaveLength(7);
      expect(views[seat].boneyardCount).toBe(0);
      expect(views[seat].board.center).toBeNull();

      const eventMsg = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
      expect(eventMsg.events[0]?.type).toBe('round-started');
    }
    await recordSnapshot();

    const armsPlayed = new Set<Arm>();
    const armPreference: Arm[] = ['up', 'down', 'right', 'left'];
    let sawSpinnerBoard = false;
    let sawBonusEvent = false;
    let sawRoundEnded = false;
    let sawGameEnded = false;
    let steps = 0;

    while (views[0].phase !== 'game-over') {
      steps += 1;
      expect(steps).toBeLessThan(400);
      scheduler.advanceBy(1_500);

      if (views[0].phase === 'round-over') {
        clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'nextRound' });
      } else {
        const activeSeat = views[0].turnSeat!;
        const activeView = views[activeSeat];
        const playable = activeView.aids.playable ?? [];

        if (playable.length > 0) {
          // Prefer lateral arms first when unlocked so all 4 arms get exercised
          let chosenMove: { pieceId: PieceId; arm: Arm } | null = null;
          for (const preferredArm of armPreference) {
            const match = playable.find((p) => p.arms.includes(preferredArm));
            if (match) {
              chosenMove = { pieceId: match.pieceId, arm: preferredArm };
              break;
            }
          }
          const finalMove = chosenMove ?? {
            pieceId: playable[0]!.pieceId,
            arm: playable[0]!.arms[0]!,
          };
          armsPlayed.add(finalMove.arm);
          clients[activeSeat].sendJson({
            v: PROTOCOL_VERSION,
            t: 'play',
            pieceId: finalMove.pieceId,
            arm: finalMove.arm,
          });
        } else {
          expect(activeView.canPass).toBe(true);
          clients[activeSeat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
        }
      }

      const prevSeq = views[0].seq;
      for (const seat of [0, 1, 2, 3] as Seat[]) {
        const nextView = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
        expect(nextView.seq).toBe(prevSeq + 1);
        views[seat] = nextView;
        if (nextView.board.spinner) {
          sawSpinnerBoard = true;
        }
        const evMsg = EventMessageSchema.parse(await clients[seat].nextMessageOfType('event'));
        for (const ev of evMsg.events) {
          if (ev.type === 'bonus') {
            BonusEventSchema.parse(ev);
            sawBonusEvent = true;
          } else if (ev.type === 'round-ended') {
            sawRoundEnded = true;
          } else if (ev.type === 'game-ended') {
            sawGameEnded = true;
          }
        }
      }
      await recordSnapshot();
    }

    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const finishedRoom = RoomMessageSchema.parse(await clients[seat].nextMessageOfType('room'));
      expect(finishedRoom.status).toBe('finished');
      expect(finishedRoom.optionsSchema.length).toBeGreaterThan(0);
      expect(finishedRoom.rulesSummary.length).toBeGreaterThan(0);
    }

    expect(sawSpinnerBoard).toBe(true);
    expect(armsPlayed.has('left')).toBe(true);
    expect(armsPlayed.has('right')).toBe(true);
    expect(armsPlayed.has('up')).toBe(true);
    expect(armsPlayed.has('down')).toBe(true);
    expect(sawBonusEvent).toBe(true);
    expect(sawRoundEnded).toBe(true);
    expect(sawGameEnded).toBe(true);

    // Recursive anti-leak scan on EVERY WS message recorded across ALL 4 clients
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      expect(clients[seat].recorded.length).toBeGreaterThan(0);
      for (const entry of clients[seat].recorded) {
        const validated = ServerMessageSchema.parse(entry.parsed);
        expect(validated.v).toBe(PROTOCOL_VERSION);

        assertNoLeakyKeys(validated, [], validated.t === 'game');

        if (validated.t === 'game' && validated.phase === 'playing') {
          const snap = snapshotsBySeq.get(validated.seq);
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
            for (const piece of snap.hands[seat]) {
              forbiddenPieces.delete(piece);
            }
            for (const piece of snap.boardPieces) {
              forbiddenPieces.delete(piece);
            }

            const checkablePayload = JSON.stringify({
              myHand: validated.myHand,
              board: validated.board,
              aids: {
                playable: validated.aids.playable,
                scoringMoves: validated.aids.scoringMoves,
                suggested: validated.aids.suggested,
              },
              finalHands: validated.finalHands,
            });
            for (const secretPiece of forbiddenPieces) {
              expect(checkablePayload).not.toContain(`"${secretPiece}"`);
            }
          }
        } else if (validated.t === 'event') {
          for (const ev of validated.events) {
            if (ev.type === 'drew') {
              expect(Object.keys(ev).sort()).toEqual(['seat', 'type']);
            }
          }
        }
      }
    }
  });

  it('rejects play on locked lateral arms with ARM_LOCKED until both main arms are played', async () => {
    const { app, wsBaseUrl } = await startGameServer({}, 200);
    const { clients } = await create4PlayerGame(
      app,
      wsBaseUrl,
      'cinco-pontos-familia',
      {
        bucho: true,
        compra: false,
        meta: '100',
      },
    );

    clients[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    const views = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      await clients[seat].nextMessageOfType('room');
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      await clients[seat].nextMessageOfType('event');
    }

    // Opening player plays 6-6 on 'left'
    const openerSeat = views[0].turnSeat!;
    expect(views[openerSeat].myHand).toContain('6-6');
    clients[openerSeat].sendJson({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: '6-6',
      arm: 'left',
    });

    for (const seat of [0, 1, 2, 3] as Seat[]) {
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      await clients[seat].nextMessageOfType('event');
    }

    expect(views[0].board.spinner).toBe(true);
    expect(views[0].board.lockedArms).toEqual(['up', 'down']);

    // Advance passes if needed until a player has a legal 6-x play
    let guard = 0;
    while ((views[views[0].turnSeat!].aids.playable ?? []).length === 0) {
      guard += 1;
      expect(guard).toBeLessThan(4);
      const passer = views[0].turnSeat!;
      clients[passer].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
      for (const seat of [0, 1, 2, 3] as Seat[]) {
        views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
        await clients[seat].nextMessageOfType('event');
      }
    }

    const nextSeat = views[0].turnSeat!;
    const playableMove = views[nextSeat].aids.playable![0]!;
    expect(playableMove.arms).not.toContain('up');
    expect(playableMove.arms).not.toContain('down');

    // Attempt locked 'up' and 'down' arms -> must return ARM_LOCKED without crashing
    for (const lockedArm of ['up', 'down'] as const) {
      clients[nextSeat].sendJson({
        v: PROTOCOL_VERSION,
        t: 'play',
        pieceId: playableMove.pieceId,
        arm: lockedArm,
      });
      const err = WsErrorMessageSchema.parse(await clients[nextSeat].nextMessageOfType('error'));
      expect(err.code).toBe('ARM_LOCKED');
      expect(err.ref).toBe('play');
    }

    // Play both main arms ('left' then 'right') -> lockedArms clears to []
    clients[nextSeat].sendJson({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: playableMove.pieceId,
      arm: 'left',
    });
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
      await clients[seat].nextMessageOfType('event');
    }
    expect(views[0].board.lockedArms).toEqual(['up', 'down']);

    // Find next player who can play on 'right'
    while (true) {
      const turnSeat = views[0].turnSeat!;
      const rightMove = (views[turnSeat].aids.playable ?? []).find((p) => p.arms.includes('right'));
      if (rightMove) {
        clients[turnSeat].sendJson({
          v: PROTOCOL_VERSION,
          t: 'play',
          pieceId: rightMove.pieceId,
          arm: 'right',
        });
        for (const seat of [0, 1, 2, 3] as Seat[]) {
          views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
          await clients[seat].nextMessageOfType('event');
        }
        break;
      }
      const fallback = views[turnSeat].aids.playable?.[0];
      if (fallback) {
        clients[turnSeat].sendJson({
          v: PROTOCOL_VERSION,
          t: 'play',
          pieceId: fallback.pieceId,
          arm: fallback.arms[0]!,
        });
      } else {
        clients[turnSeat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
      }
      for (const seat of [0, 1, 2, 3] as Seat[]) {
        views[seat] = GameMessageSchema.parse(await clients[seat].nextMessageOfType('game'));
        await clients[seat].nextMessageOfType('event');
      }
    }

    expect(views[0].board.lockedArms).toEqual([]);
  });

  it('restores v2 snapshot with embedded RuleSet unaffected by newly published mode version', async () => {
    const sharedRepo = new InMemoryRepository();
    const sharedModeRepo = new InMemoryModeRepository();

    const { app: app1, wsBaseUrl: wsUrl1 } = await startGameServer({
      repo: sharedRepo,
      modeRepository: sharedModeRepo,
    });
    const { roomCode, tokens, clients: clients1 } = await create4PlayerGame(
      app1,
      wsUrl1,
      'cinco-pontos-familia',
      {
        bucho: true,
        compra: false,
        meta: '100',
      },
    );

    clients1[0].sendJson({ v: PROTOCOL_VERSION, t: 'start' });
    const views1 = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      await clients1[seat].nextMessageOfType('room');
      views1[seat] = GameMessageSchema.parse(await clients1[seat].nextMessageOfType('game'));
      await clients1[seat].nextMessageOfType('event');
      expect(views1[seat].targetPoints).toBe(100);
    }

    // Play 2 moves before publishing v2 and restarting
    for (let step = 0; step < 2; step += 1) {
      const turnSeat = views1[0].turnSeat!;
      const move = views1[turnSeat].aids.playable?.[0];
      if (move) {
        clients1[turnSeat].sendJson({
          v: PROTOCOL_VERSION,
          t: 'play',
          pieceId: move.pieceId,
          arm: move.arms[0]!,
        });
      } else {
        clients1[turnSeat].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
      }
      for (const seat of [0, 1, 2, 3] as Seat[]) {
        views1[seat] = GameMessageSchema.parse(await clients1[seat].nextMessageOfType('game'));
        await clients1[seat].nextMessageOfType('event');
      }
    }

    // Publish v2 of cinco-pontos-familia with completely different targetPoints (200) and no spinner
    const updatedRuleSet = getPresetRuleSet('cinco-pontos-familia');
    updatedRuleSet.match.targetPoints = 200;
    updatedRuleSet.spinner.enabled = false;
    const now = Date.now();
    await sharedModeRepo.saveDraft({
      modeId: 'cinco-pontos-familia',
      ruleSet: updatedRuleSet,
      optionsSchema: extractPublicOptions(updatedRuleSet),
      rulesSummary: describeRuleSet(updatedRuleSet),
      now,
    });
    const simHash = computeRuleSetHash(updatedRuleSet);
    await sharedModeRepo.recordSimulation({
      modeId: 'cinco-pontos-familia',
      simHash,
      ok: true,
      report: {
        games: 50,
        completed: 50,
        endedByTarget: 50,
        stuck: 0,
        invariantViolations: [],
        avgRounds: 2,
        avgSteps: 20,
        bonusCounts: {},
        errors: [],
      },
      now,
    });
    const published = await sharedModeRepo.publishDraft({
      modeId: 'cinco-pontos-familia',
      changelog: 'v2 test changes',
      now,
    });
    expect(published.version.version).toBe(2);

    // Close server 1 cleanly
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      clients1[seat].close(1000, 'restart');
      await clients1[seat].waitClose();
    }
    await app1.close();
    appsToClose.pop();

    // Start server 2 sharing repo + modeRepository; restoreSessions() uses embedded RuleSet
    const scheduler2 = new FakeScheduler(1_700_000_050_000);
    const connections2 = new ConnectionRegistry();
    const config2 = loadConfig({ DB_PATH: '', LOG_LEVEL: 'silent' });
    const sessionService2 = new GameSessionService({
      repo: sharedRepo,
      modeRepository: sharedModeRepo,
      connections: connections2,
      scheduler: scheduler2,
      config: config2,
    });
    expect(await sessionService2.restoreSessions()).toBe(1);

    const { wsBaseUrl: wsUrl2 } = await startGameServer({
      repo: sharedRepo,
      modeRepository: sharedModeRepo,
      scheduler: scheduler2,
      connections: connections2,
      gameSessionService: sessionService2,
    });

    const clients2 = {} as Record<Seat, TestWsClient>;
    const views2 = {} as Record<Seat, GameMessage>;
    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const client = trackClient(createWsClient(`${wsUrl2}?room=${roomCode}`));
      await client.waitOpen();
      client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: tokens[seat] });
      WelcomeMessageSchema.parse(await client.nextMessageOfType('welcome'));
      const r = RoomMessageSchema.parse(await client.nextMessageOfType('room'));
      expect(r.config.modeVersion).toBe(1);
      expect(r.optionsSchema.length).toBeGreaterThan(0);
      expect(r.rulesSummary.length).toBeGreaterThan(0);

      views2[seat] = GameMessageSchema.parse(await client.nextMessageOfType('game'));
      expect(views2[seat].seq).toBe(3);
      expect(views2[seat].targetPoints).toBe(100);
      expect(views2[seat].board.spinner).toBe(true);
      clients2[seat] = client;
    }

    // Play next move on server 2 -> continues cleanly with embedded v1 RuleSet
    const nextTurn = views2[0].turnSeat!;
    const nextMove = views2[nextTurn].aids.playable?.[0];
    if (nextMove) {
      clients2[nextTurn].sendJson({
        v: PROTOCOL_VERSION,
        t: 'play',
        pieceId: nextMove.pieceId,
        arm: nextMove.arms[0]!,
      });
    } else {
      clients2[nextTurn].sendJson({ v: PROTOCOL_VERSION, t: 'pass' });
    }

    for (const seat of [0, 1, 2, 3] as Seat[]) {
      const g = GameMessageSchema.parse(await clients2[seat].nextMessageOfType('game'));
      expect(g.seq).toBe(4);
      expect(g.targetPoints).toBe(100);
    }
  });

  it('rejects legacy v1 snapshots cleanly with LEGACY_GAME_UNSUPPORTED without crashing', async () => {
    const repo = new InMemoryRepository();
    const modeRepository = new InMemoryModeRepository();
    const scheduler = new FakeScheduler(1_700_000_000_000);
    const connections = new ConnectionRegistry();
    const config = loadConfig({ DB_PATH: '', LOG_LEVEL: 'silent' });

    // Create a room with a legacy v1 snapshot before server startup
    const createRoomApp = await buildServer(config, {
      logger: false,
      repo,
      modeRepository,
      scheduler,
      clock: () => scheduler.now(),
    });
    const createRes = await createRoomApp.inject({
      method: 'POST',
      url: '/api/rooms',
      remoteAddress: '10.0.0.1',
      payload: { nickname: 'Alice', modeId: 'cinco-pontos-mvp' },
    });
    const host = CreateRoomResponseSchema.parse(createRes.json());
    const joinRes = await createRoomApp.inject({
      method: 'POST',
      url: `/api/rooms/${host.roomCode}/join`,
      remoteAddress: '10.0.0.2',
      payload: { nickname: 'Bob' },
    });
    expect(joinRes.statusCode).toBe(200);
    await createRoomApp.close();

    const legacyState: GameState = {
      schemaVersion: 1,
      seq: 3,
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
      board: { chain: [{ pieceId: '6-6', flipped: false, side: 'left' }], ends: [6, 6] },
      scores: [
        { key: '0', label: 'P1', seats: [0], points: 0 },
        { key: '1', label: 'P2', seats: [1], points: 0 },
      ],
      consecutivePasses: 0,
    };
    await repo.updateRoom(host.roomCode, { status: 'playing', updatedAt: scheduler.now() });
    await repo.saveGameSnapshot(host.roomCode, legacyState, scheduler.now());

    // restoreSessions() must not throw and returns 0
    const sessionService = new GameSessionService({
      repo,
      modeRepository,
      connections,
      scheduler,
      config,
    });
    expect(await sessionService.restoreSessions()).toBe(0);

    const { wsBaseUrl } = await startGameServer({
      repo,
      modeRepository,
      scheduler,
      connections,
      gameSessionService: sessionService,
    });

    const client = trackClient(createWsClient(`${wsBaseUrl}?room=${host.roomCode}`));
    await client.waitOpen();
    client.sendJson({ v: PROTOCOL_VERSION, t: 'hello', token: host.playerToken });

    WelcomeMessageSchema.parse(await client.nextMessageOfType('welcome'));
    RoomMessageSchema.parse(await client.nextMessageOfType('room'));
    const connectErr = WsErrorMessageSchema.parse(await client.nextMessageOfType('error'));
    expect(connectErr.code).toBe('LEGACY_GAME_UNSUPPORTED');

    // Sending game actions on the legacy room returns LEGACY_GAME_UNSUPPORTED without crashing
    for (const action of [
      { v: PROTOCOL_VERSION, t: 'play', pieceId: '6-6', arm: 'left' },
      { v: PROTOCOL_VERSION, t: 'draw' },
      { v: PROTOCOL_VERSION, t: 'pass' },
      { v: PROTOCOL_VERSION, t: 'nextRound' },
    ] as const) {
      client.sendJson(action);
      const actionErr = WsErrorMessageSchema.parse(await client.nextMessageOfType('error'));
      expect(actionErr.code).toBe('LEGACY_GAME_UNSUPPORTED');
      expect(actionErr.ref).toBe(action.t);
    }

    // Server remains healthy and responsive
    client.sendJson({ v: PROTOCOL_VERSION, t: 'ping', ts: 99 });
    const pong = await client.nextMessageOfType('pong');
    expect(pong.ts).toBe(99);
  });
});
