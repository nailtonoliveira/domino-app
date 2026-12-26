import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type ServerMessage,
} from '@domino/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PING_INTERVAL_MS,
  RECONNECT_BACKOFF_MS,
  RealGameClient,
  createGameClient,
} from './client';
import { MockServer } from './mock/MockServer';
import { createMidGameViewFixture } from './mock/fixtures';
import {
  GameClientError,
  type TimerDriver,
  WS_READY_STATE,
  type WebSocketCloseEventLike,
  type WebSocketLike,
  type WebSocketMessageEventLike,
} from './types';

class FakeWebSocket implements WebSocketLike {
  readyState: number = WS_READY_STATE.CONNECTING;
  readonly url: string;
  readonly sentPayloads: string[] = [];

  private openListeners = new Set<() => void>();
  private messageListeners = new Set<(event: WebSocketMessageEventLike) => void>();
  private closeListeners = new Set<(event: WebSocketCloseEventLike) => void>();
  private errorListeners = new Set<() => void>();

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sentPayloads.push(data);
  }

  close(code?: number, reason?: string): void {
    if (this.readyState === WS_READY_STATE.CLOSED) return;
    this.readyState = WS_READY_STATE.CLOSED;
    for (const cb of this.closeListeners) {
      cb({ code, reason });
    }
  }

  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: WebSocketMessageEventLike) => void): void;
  addEventListener(type: 'close', listener: (event: WebSocketCloseEventLike) => void): void;
  addEventListener(type: 'error', listener: () => void): void;
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener:
      | (() => void)
      | ((event: WebSocketMessageEventLike) => void)
      | ((event: WebSocketCloseEventLike) => void),
  ): void {
    if (type === 'open') this.openListeners.add(listener as () => void);
    else if (type === 'message')
      this.messageListeners.add(listener as (event: WebSocketMessageEventLike) => void);
    else if (type === 'close')
      this.closeListeners.add(listener as (event: WebSocketCloseEventLike) => void);
    else this.errorListeners.add(listener as () => void);
  }

  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: WebSocketMessageEventLike) => void): void;
  removeEventListener(type: 'close', listener: (event: WebSocketCloseEventLike) => void): void;
  removeEventListener(type: 'error', listener: () => void): void;
  removeEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener:
      | (() => void)
      | ((event: WebSocketMessageEventLike) => void)
      | ((event: WebSocketCloseEventLike) => void),
  ): void {
    if (type === 'open') this.openListeners.delete(listener as () => void);
    else if (type === 'message')
      this.messageListeners.delete(listener as (event: WebSocketMessageEventLike) => void);
    else if (type === 'close')
      this.closeListeners.delete(listener as (event: WebSocketCloseEventLike) => void);
    else this.errorListeners.delete(listener as () => void);
  }

  triggerOpen(): void {
    this.readyState = WS_READY_STATE.OPEN;
    for (const cb of this.openListeners) {
      cb();
    }
  }

  triggerMessage(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const cb of this.messageListeners) {
      cb({ data });
    }
  }

  triggerUnexpectedClose(code = 1006): void {
    this.readyState = WS_READY_STATE.CLOSED;
    for (const cb of this.closeListeners) {
      cb({ code });
    }
  }
}

class FakeTimerDriver implements TimerDriver {
  private currentTime = 1_000;
  private nextId = 1;
  private tasks = new Map<
    number,
    { fn: () => void; triggerAt: number; intervalMs: number | null }
  >();

  setTimeout(fn: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    const id = this.nextId++;
    this.tasks.set(id, {
      fn,
      triggerAt: this.currentTime + delayMs,
      intervalMs: null,
    });
    return id as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimeout(id: ReturnType<typeof setTimeout>): void {
    this.tasks.delete(id as unknown as number);
  }

  setInterval(fn: () => void, intervalMs: number): ReturnType<typeof setInterval> {
    const id = this.nextId++;
    this.tasks.set(id, {
      fn,
      triggerAt: this.currentTime + intervalMs,
      intervalMs,
    });
    return id as unknown as ReturnType<typeof setInterval>;
  }

  clearInterval(id: ReturnType<typeof setInterval>): void {
    this.tasks.delete(id as unknown as number);
  }

  now(): number {
    return this.currentTime;
  }

  advanceBy(ms: number): void {
    const target = this.currentTime + ms;
    while (true) {
      let nextEntry:
        | { id: number; fn: () => void; triggerAt: number; intervalMs: number | null }
        | undefined;

      for (const [id, task] of this.tasks.entries()) {
        if (task.triggerAt <= target && (!nextEntry || task.triggerAt < nextEntry.triggerAt)) {
          nextEntry = { id, ...task };
        }
      }

      if (!nextEntry) {
        break;
      }

      this.currentTime = nextEntry.triggerAt;
      if (nextEntry.intervalMs !== null) {
        const existing = this.tasks.get(nextEntry.id);
        if (existing) {
          existing.triggerAt = this.currentTime + nextEntry.intervalMs;
        }
      } else {
        this.tasks.delete(nextEntry.id);
      }
      nextEntry.fn();
    }
    this.currentTime = target;
  }
}

describe('RealGameClient', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('sends hello on open and periodic ping every 20s', () => {
    const sockets: FakeWebSocket[] = [];
    const timers = new FakeTimerDriver();
    const client = new RealGameClient({
      wsBaseUrl: 'ws://example.test',
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      timers,
    });

    const states: string[] = [];
    client.onConnectionChange((s) => states.push(s));

    client.connect('ABC234', 'secret-token');
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('ws://example.test/ws?room=ABC234');
    expect(states).toEqual(['connecting']);

    sockets[0]?.triggerOpen();
    expect(states).toEqual(['connecting', 'connected']);
    expect(JSON.parse(sockets[0]?.sentPayloads[0] ?? '')).toEqual({
      v: PROTOCOL_VERSION,
      t: 'hello',
      token: 'secret-token',
    });

    timers.advanceBy(PING_INTERVAL_MS);
    expect(sockets[0]?.sentPayloads).toHaveLength(2);
    expect(JSON.parse(sockets[0]?.sentPayloads[1] ?? '')).toEqual({
      v: PROTOCOL_VERSION,
      t: 'ping',
      ts: 21_000,
    });

    client.disconnect();
    expect(client.getConnectionState()).toBe('disconnected');
  });

  it('reconnects with capped exponential backoff (500 -> 1000 -> 2000 -> 4000 -> 5000)', () => {
    const sockets: FakeWebSocket[] = [];
    const timers = new FakeTimerDriver();
    const client = new RealGameClient({
      wsBaseUrl: 'ws://example.test',
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      timers,
    });

    client.connect('ABC234', 'secret-token');
    sockets[0]?.triggerOpen();

    const expectedDelays = [...RECONNECT_BACKOFF_MS, 5_000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
      const currentSocket = sockets[sockets.length - 1];
      currentSocket?.triggerUnexpectedClose();
      expect(client.getConnectionState()).toBe('reconnecting');

      const delay = expectedDelays[i] ?? 5_000;
      const countBefore = sockets.length;
      timers.advanceBy(delay - 1);
      expect(sockets.length).toBe(countBefore);

      timers.advanceBy(1);
      expect(sockets.length).toBe(countBefore + 1);
    }

    // Successful open resets backoff
    sockets[sockets.length - 1]?.triggerOpen();
    expect(client.getConnectionState()).toBe('connected');
    sockets[sockets.length - 1]?.triggerUnexpectedClose();
    const countAfterReset = sockets.length;
    timers.advanceBy(500);
    expect(sockets.length).toBe(countAfterReset + 1);

    client.disconnect();
  });

  it('ignores stale seq, handles error messages cleanly, and ignores invalid JSON', () => {
    const sockets: FakeWebSocket[] = [];
    const timers = new FakeTimerDriver();
    const client = new RealGameClient({
      wsBaseUrl: 'ws://example.test',
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      timers,
    });

    const received: ServerMessage[] = [];
    client.onMessage((msg) => received.push(msg));

    client.connect('ABC234', 'secret-token');
    const ws = sockets[0];
    ws?.triggerOpen();

    // Malformed payload should not throw
    ws?.triggerMessage('{not-valid-json');
    expect(received).toHaveLength(0);

    // Seq 2 accepted, seq 1 and seq 2 ignored
    ws?.triggerMessage({
      v: PROTOCOL_VERSION,
      t: 'game',
      ...createMidGameViewFixture({ seq: 2 }),
    });
    ws?.triggerMessage({
      v: PROTOCOL_VERSION,
      t: 'game',
      ...createMidGameViewFixture({ seq: 1 }),
    });
    ws?.triggerMessage({
      v: PROTOCOL_VERSION,
      t: 'game',
      ...createMidGameViewFixture({ seq: 2 }),
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.t).toBe('game');

    // Error message emitted cleanly
    ws?.triggerMessage({
      v: PROTOCOL_VERSION,
      t: 'error',
      code: 'NOT_YOUR_TURN',
      message: 'Wait for your turn',
      ref: 'play',
    });
    expect(received).toHaveLength(2);
    expect(received[1]).toMatchObject({
      t: 'error',
      code: 'NOT_YOUR_TURN',
      ref: 'play',
    });

    // UNAUTHORIZED blocks further reconnect attempts
    ws?.triggerMessage({
      v: PROTOCOL_VERSION,
      t: 'error',
      code: 'UNAUTHORIZED',
      message: 'Bad token',
    });
    ws?.triggerUnexpectedClose();
    expect(client.getConnectionState()).toBe('disconnected');
  });

  it('performs typed HTTP calls including listModes/getModeDetail/createRoom and maps errors', async () => {
    const mockMode = {
      id: 'modo-teste',
      name: 'Modo Teste',
      description: 'Descrição dinâmica',
      version: 2,
      players: { min: 2, max: 4, teamModes: ['individual', 'pairs'] as ('individual' | 'pairs')[] },
      highlights: ['Regra A', 'Regra B'],
      options: [],
    };
    const requests: Array<{ url: string; body?: string }> = [];

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });

      if (url.endsWith('/api/modes')) {
        return new Response(JSON.stringify({ modes: [mockMode] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/modes/modo-teste')) {
        return new Response(
          JSON.stringify({
            ...mockMode,
            rulesSummary: ['Regra 1 do servidor', 'Regra 2 do servidor'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/modes/desconhecido')) {
        return new Response(
          JSON.stringify({
            error: { code: 'MODE_NOT_FOUND', message: 'Mode not found' },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/rooms')) {
        return new Response(
          JSON.stringify({
            roomCode: 'ABC234',
            playerToken: 'tok-host',
            seat: 0,
            isHost: true,
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          error: { code: 'BAD_PASSWORD', message: 'Invalid password' },
        }),
        { status: 403, headers: { 'content-type': 'application/json', 'Retry-After': '30' } },
      );
    };

    const client = new RealGameClient({ fetchFn: fetchMock });

    const modes = await client.listModes();
    expect(modes).toEqual([mockMode]);

    const detail = await client.getModeDetail('modo-teste');
    expect(detail.rulesSummary).toEqual(['Regra 1 do servidor', 'Regra 2 do servidor']);

    await expect(client.getModeDetail('desconhecido')).rejects.toEqual(
      expect.objectContaining<Partial<GameClientError>>({
        code: 'MODE_NOT_FOUND',
        status: 404,
      }),
    );

    const created = await client.createRoom({
      nickname: 'Ana',
      modeId: 'cinco-pontos-familia',
      options: { targetPoints: 150, bucho: true },
    });
    expect(created).toEqual({
      roomCode: 'ABC234',
      playerToken: 'tok-host',
      seat: 0,
      isHost: true,
    });
    const createPayload = JSON.parse(
      requests.find((r) => r.url.endsWith('/api/rooms'))?.body ?? '{}',
    );
    expect(createPayload).toEqual({
      nickname: 'Ana',
      modeId: 'cinco-pontos-familia',
      options: { targetPoints: 150, bucho: true },
    });

    await expect(client.joinRoom('ABC234', { nickname: 'Bia', password: 'wrong' })).rejects.toEqual(
      expect.objectContaining<Partial<GameClientError>>({
        code: 'BAD_PASSWORD',
        status: 403,
        retryAfterSeconds: 30,
      }),
    );
  });

  it('createGameClient returns MockServer when ?mock=1 and RealGameClient otherwise', () => {
    window.history.replaceState({}, '', '/?mock=1');
    expect(createGameClient()).toBeInstanceOf(MockServer);

    window.history.replaceState({}, '', '/');
    expect(createGameClient()).toBeInstanceOf(RealGameClient);
  });
});

describe('MockServer', () => {
  it('supports listModes, getModeDetail, and createRoom -> connect -> lobby -> start -> play -> chat -> drop/reconnect -> end states', async () => {
    const mock = new MockServer();
    const modes = await mock.listModes();
    expect(modes.length).toBeGreaterThanOrEqual(2);
    expect(modes[0]?.id).toBe('cinco-pontos-familia');

    const detail = await mock.getModeDetail('cinco-pontos-mvp');
    expect(detail.rulesSummary.length).toBeGreaterThan(0);

    await expect(mock.getModeDetail('nao-existe')).rejects.toEqual(
      expect.objectContaining<Partial<GameClientError>>({
        code: 'MODE_NOT_FOUND',
        status: 404,
      }),
    );

    const messages: ServerMessage[] = [];
    const connectionStates: string[] = [];

    mock.onMessage((m) => messages.push(m));
    mock.onConnectionChange((s) => connectionStates.push(s));

    const created = await mock.createRoom({
      nickname: 'João',
      modeId: 'cinco-pontos-familia',
    });
    expect(created.isHost).toBe(true);
    expect(created.seat).toBe(0);

    const info = await mock.getRoom(created.roomCode);
    expect(info.exists).toBe(true);
    expect(info.status).toBe('lobby');

    mock.connect(created.roomCode, created.playerToken);
    expect(connectionStates).toEqual(['connecting', 'connected']);
    expect(messages.map((m) => m.t)).toEqual(['welcome', 'room']);

    const send = (msg: ClientMessage): void => mock.send(msg);

    // Start game
    send({ v: PROTOCOL_VERSION, t: 'start' });
    const gameMessages = messages.filter(
      (m): m is Extract<ServerMessage, { t: 'game' }> => m.t === 'game',
    );
    expect(gameMessages).toHaveLength(1);
    const initialView = gameMessages[0];
    expect(initialView?.phase).toBe('playing');
    expect(initialView?.turnSeat).toBe(0);

    // Play a legal piece from initial fixture hand ('0-3' on left arm)
    send({ v: PROTOCOL_VERSION, t: 'play', pieceId: '0-3', arm: 'left' });
    const latestGame = messages
      .filter((m): m is Extract<ServerMessage, { t: 'game' }> => m.t === 'game')
      .at(-1);
    expect(latestGame?.seq).toBe(2);
    expect(latestGame?.myHand).not.toContain('0-3');

    // Chat
    send({ v: PROTOCOL_VERSION, t: 'chat', text: 'Boa jogada!' });
    const chatMsg = messages.find(
      (m): m is Extract<ServerMessage, { t: 'chat' }> => m.t === 'chat',
    );
    expect(chatMsg?.text).toBe('Boa jogada!');
    expect(chatMsg?.nickname).toBe('João');

    // Drop & reconnect
    mock.simulateDrop();
    expect(mock.getConnectionState()).toBe('reconnecting');
    mock.simulateReconnect();
    expect(mock.getConnectionState()).toBe('connected');

    // Round end & game end
    mock.simulateRoundEnd('blocked');
    const roundOverView = messages
      .filter((m): m is Extract<ServerMessage, { t: 'game' }> => m.t === 'game')
      .at(-1);
    expect(roundOverView?.phase).toBe('round-over');
    expect(roundOverView?.lastResult?.kind).toBe('blocked');
    expect(roundOverView?.finalHands).toBeDefined();

    mock.simulateGameEnd('target');
    const gameOverView = messages
      .filter((m): m is Extract<ServerMessage, { t: 'game' }> => m.t === 'game')
      .at(-1);
    expect(gameOverView?.phase).toBe('game-over');
  });
});
