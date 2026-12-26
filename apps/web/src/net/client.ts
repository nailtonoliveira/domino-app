import {
  CreateRoomRequestSchema,
  CreateRoomResponseSchema,
  HealthResponseSchema,
  HttpErrorResponseSchema,
  JoinRoomRequestSchema,
  JoinRoomResponseSchema,
  ListModesResponseSchema,
  ModeDetailSchema,
  ModeIdSchema,
  PROTOCOL_VERSION,
  PublicRoomInfoSchema,
  RoomCodeSchema,
  parseServerMessage,
  type ClientMessage,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type HealthResponse,
  type JoinRoomRequest,
  type JoinRoomResponse,
  type ModeCard,
  type ModeDetail,
  type PublicRoomInfo,
  type RoomCode,
  type ServerMessage,
} from '@domino/protocol';
import type { z } from 'zod';
import { MockServer } from './mock/MockServer';
import {
  type ConnectionState,
  type GameClient,
  GameClientError,
  type TimerDriver,
  WS_READY_STATE,
  type WebSocketFactory,
  type WebSocketLike,
} from './types';

export const PING_INTERVAL_MS = 20_000;
export const RECONNECT_BACKOFF_MS = [500, 1_000, 2_000, 4_000, 5_000] as const;

const DEFAULT_TIMERS: TimerDriver = {
  setTimeout: (fn, delayMs) => globalThis.setTimeout(fn, delayMs),
  clearTimeout: (id) => globalThis.clearTimeout(id),
  setInterval: (fn, intervalMs) => globalThis.setInterval(fn, intervalMs),
  clearInterval: (id) => globalThis.clearInterval(id),
  now: () => Date.now(),
};

function createDefaultWebSocket(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}

export interface RealGameClientOptions {
  baseUrl?: string;
  wsBaseUrl?: string;
  fetchFn?: typeof fetch;
  webSocketFactory?: WebSocketFactory;
  timers?: TimerDriver;
}

/**
 * Production HTTP + WebSocket client using `@domino/protocol` validation,
 * 20s ping heartbeat, stale-seq filtering, and capped exponential reconnect backoff.
 */
export class RealGameClient implements GameClient {
  private readonly baseUrl: string;
  private readonly wsBaseUrl?: string;
  private readonly fetchFn: typeof fetch;
  private readonly webSocketFactory: WebSocketFactory;
  private readonly timers: TimerDriver;

  private connectionState: ConnectionState = 'disconnected';
  private messageListeners = new Set<(msg: ServerMessage) => void>();
  private connectionListeners = new Set<(state: ConnectionState) => void>();

  private socket: WebSocketLike | null = null;
  private activeRoomCode: RoomCode | null = null;
  private activeToken: string | null = null;
  private intentionalClose = false;
  private reconnectBlocked = false;
  private reconnectAttempt = 0;
  private reconnectTimerId: ReturnType<typeof setTimeout> | null = null;
  private pingTimerId: ReturnType<typeof setInterval> | null = null;

  private lastGameSeq = -1;
  private lastEventSeq = -1;

  private readonly handleOpen = (): void => {
    this.reconnectAttempt = 0;
    this.setConnectionState('connected');
    if (this.activeToken) {
      this.sendRaw({
        v: PROTOCOL_VERSION,
        t: 'hello',
        token: this.activeToken,
      });
    }
    this.startPing();
  };

  private readonly handleMessage = (event: { data: unknown }): void => {
    const parsed = parseServerMessage(event.data);
    if (!parsed.ok) {
      return;
    }

    const msg = parsed.data;

    if (msg.t === 'room' && msg.status === 'lobby') {
      this.lastGameSeq = -1;
      this.lastEventSeq = -1;
    }

    if (msg.t === 'game') {
      if (msg.seq <= this.lastGameSeq) {
        return;
      }
      this.lastGameSeq = msg.seq;
    }

    if (msg.t === 'event') {
      if (msg.seq <= this.lastEventSeq) {
        return;
      }
      this.lastEventSeq = msg.seq;
    }

    if (msg.t === 'error' && msg.code === 'UNAUTHORIZED') {
      this.reconnectBlocked = true;
    }

    for (const cb of this.messageListeners) {
      cb(msg);
    }
  };

  private readonly handleClose = (): void => {
    this.stopPing();
    this.detachSocketListeners(this.socket);
    this.socket = null;

    if (this.intentionalClose || this.reconnectBlocked || !this.activeRoomCode || !this.activeToken) {
      this.setConnectionState('disconnected');
      return;
    }

    this.scheduleReconnect();
  };

  private readonly handleError = (): void => {
    // WebSocket close handler drives reconnection deterministically.
  };

  constructor(options?: RealGameClientOptions) {
    this.baseUrl = options?.baseUrl ?? '';
    this.wsBaseUrl = options?.wsBaseUrl;
    this.fetchFn = options?.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.webSocketFactory = options?.webSocketFactory ?? createDefaultWebSocket;
    this.timers = options?.timers ?? DEFAULT_TIMERS;
  }

  async getHealth(): Promise<HealthResponse> {
    return this.requestJson('/api/health', { method: 'GET' }, HealthResponseSchema);
  }

  async listModes(): Promise<ModeCard[]> {
    const data = await this.requestJson('/api/modes', { method: 'GET' }, ListModesResponseSchema);
    return data.modes;
  }

  async getModeDetail(modeId: string): Promise<ModeDetail> {
    const validId = ModeIdSchema.parse(modeId);
    return this.requestJson(
      `/api/modes/${encodeURIComponent(validId)}`,
      { method: 'GET' },
      ModeDetailSchema,
    );
  }

  async createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse> {
    const body = CreateRoomRequestSchema.parse(req);
    return this.requestJson(
      '/api/rooms',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      CreateRoomResponseSchema,
    );
  }

  async getRoom(code: RoomCode): Promise<PublicRoomInfo> {
    const validCode = RoomCodeSchema.parse(code);
    return this.requestJson(
      `/api/rooms/${encodeURIComponent(validCode)}`,
      { method: 'GET' },
      PublicRoomInfoSchema,
    );
  }

  async joinRoom(code: RoomCode, req: JoinRoomRequest): Promise<JoinRoomResponse> {
    const validCode = RoomCodeSchema.parse(code);
    const body = JoinRoomRequestSchema.parse(req);
    return this.requestJson(
      `/api/rooms/${encodeURIComponent(validCode)}/join`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      JoinRoomResponseSchema,
    );
  }

  connect(roomCode: RoomCode, token: string): void {
    const normalizedCode = roomCode.trim().toUpperCase();
    const isNewRoom = this.activeRoomCode !== normalizedCode;

    this.clearReconnectTimer();
    this.stopPing();
    this.closeCurrentSocketSilently();

    if (isNewRoom) {
      this.lastGameSeq = -1;
      this.lastEventSeq = -1;
    }

    this.activeRoomCode = normalizedCode;
    this.activeToken = token;
    this.intentionalClose = false;
    this.reconnectBlocked = false;
    this.reconnectAttempt = 0;

    this.openSocket('connecting');
  }

  disconnect(sendLeave = false): void {
    this.intentionalClose = true;
    this.clearReconnectTimer();
    this.stopPing();

    if (sendLeave && this.socket && this.socket.readyState === WS_READY_STATE.OPEN) {
      this.sendRaw({ v: PROTOCOL_VERSION, t: 'leave' });
    }

    this.closeCurrentSocketSilently();
    this.activeRoomCode = null;
    this.activeToken = null;
    this.lastGameSeq = -1;
    this.lastEventSeq = -1;
    this.setConnectionState('disconnected');
  }

  send(msg: ClientMessage): void {
    if (!this.socket || this.socket.readyState !== WS_READY_STATE.OPEN) {
      return;
    }
    this.sendRaw(msg);
  }

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => {
      this.messageListeners.delete(cb);
    };
  }

  onConnectionChange(cb: (state: ConnectionState) => void): () => void {
    this.connectionListeners.add(cb);
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  getConnectionState(): ConnectionState {
    return this.connectionState;
  }

  private openSocket(initialState: ConnectionState): void {
    if (!this.activeRoomCode) return;

    this.setConnectionState(initialState);
    const url = this.buildWsUrl(this.activeRoomCode);
    const ws = this.webSocketFactory(url);
    this.socket = ws;

    ws.addEventListener('open', this.handleOpen);
    ws.addEventListener('message', this.handleMessage);
    ws.addEventListener('close', this.handleClose);
    ws.addEventListener('error', this.handleError);

    if (ws.readyState === WS_READY_STATE.OPEN) {
      this.handleOpen();
    }
  }

  private closeCurrentSocketSilently(): void {
    if (!this.socket) return;
    const oldSocket = this.socket;
    this.socket = null;
    this.detachSocketListeners(oldSocket);
    if (
      oldSocket.readyState === WS_READY_STATE.CONNECTING ||
      oldSocket.readyState === WS_READY_STATE.OPEN
    ) {
      oldSocket.close(1000, 'Client disconnect');
    }
  }

  private detachSocketListeners(ws: WebSocketLike | null): void {
    if (!ws) return;
    ws.removeEventListener('open', this.handleOpen);
    ws.removeEventListener('message', this.handleMessage);
    ws.removeEventListener('close', this.handleClose);
    ws.removeEventListener('error', this.handleError);
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const index = Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1);
    const delayMs = RECONNECT_BACKOFF_MS[index] ?? 5_000;
    this.reconnectAttempt += 1;
    this.setConnectionState('reconnecting');

    this.reconnectTimerId = this.timers.setTimeout(() => {
      this.reconnectTimerId = null;
      if (this.intentionalClose || this.reconnectBlocked || !this.activeRoomCode || !this.activeToken) {
        return;
      }
      this.openSocket('reconnecting');
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimerId !== null) {
      this.timers.clearTimeout(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimerId = this.timers.setInterval(() => {
      if (this.socket && this.socket.readyState === WS_READY_STATE.OPEN) {
        this.sendRaw({
          v: PROTOCOL_VERSION,
          t: 'ping',
          ts: this.timers.now(),
        });
      }
    }, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimerId !== null) {
      this.timers.clearInterval(this.pingTimerId);
      this.pingTimerId = null;
    }
  }

  private sendRaw(msg: ClientMessage): void {
    if (!this.socket) return;
    this.socket.send(JSON.stringify(msg));
  }

  private buildWsUrl(roomCode: string): string {
    const query = `/ws?room=${encodeURIComponent(roomCode)}`;
    if (this.wsBaseUrl) {
      const normalizedBase = this.wsBaseUrl.replace(/\/$/, '');
      return `${normalizedBase}${query}`;
    }
    if (typeof window !== 'undefined' && window.location) {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${window.location.host}${query}`;
    }
    return `ws://localhost${query}`;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    let response: Response;
    try {
      response = await this.fetchFn(url, init);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network error';
      throw new GameClientError('NETWORK_ERROR', message);
    }

    let rawBody: unknown = null;
    try {
      rawBody = (await response.json()) as unknown;
    } catch {
      rawBody = null;
    }

    if (!response.ok) {
      const parsedError = HttpErrorResponseSchema.safeParse(rawBody);
      const retryAfterHeader = response.headers.get('Retry-After');
      const retryAfterParsed = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN;
      const retryAfterSeconds = Number.isFinite(retryAfterParsed) ? retryAfterParsed : undefined;

      if (parsedError.success) {
        throw new GameClientError(parsedError.data.error.code, parsedError.data.error.message, {
          status: response.status,
          retryAfterSeconds,
        });
      }
      throw new GameClientError('UNKNOWN', `HTTP ${response.status}`, {
        status: response.status,
        retryAfterSeconds,
      });
    }

    return schema.parse(rawBody);
  }

  private setConnectionState(next: ConnectionState): void {
    if (this.connectionState === next) return;
    this.connectionState = next;
    for (const cb of this.connectionListeners) {
      cb(next);
    }
  }
}

/**
 * Factory returning `MockServer` when `?mock=1` is present in `window.location.search`,
 * otherwise `RealGameClient`.
 */
export function createGameClient(options?: RealGameClientOptions): GameClient {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mock') === '1') {
      return new MockServer();
    }
  }
  return new RealGameClient(options);
}
