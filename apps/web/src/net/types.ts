import type {
  ClientMessage,
  CreateRoomRequest,
  CreateRoomResponse,
  ErrorCode,
  HealthResponse,
  JoinRoomRequest,
  JoinRoomResponse,
  ModeCard,
  ModeDetail,
  PublicRoomInfo,
  RoomCode,
  RoomMessage,
  ServerMessage,
} from '@domino/protocol';

/** WebSocket connection lifecycle state exposed to the UI and store. */
export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

/** Lobby/room snapshot derived from the WebSocket `room` message. */
export type RoomSnapshot = Omit<RoomMessage, 'v' | 't'>;

/** WebSocket readyState numeric constants matching the WHATWG WebSocket spec. */
export const WS_READY_STATE = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

export type ClientErrorCode = ErrorCode | 'NETWORK_ERROR' | 'UNKNOWN';

/** Structured error thrown by `GameClient` HTTP operations. */
export class GameClientError extends Error {
  readonly code: ClientErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;

  constructor(
    code: ClientErrorCode,
    message: string,
    options?: { status?: number; retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = 'GameClientError';
    this.code = code;
    this.status = options?.status;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export interface WebSocketMessageEventLike {
  data: unknown;
}

export interface WebSocketCloseEventLike {
  code?: number;
  reason?: string;
}

/** Minimal WebSocket interface allowing deterministic fake sockets in unit tests. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: WebSocketMessageEventLike) => void): void;
  addEventListener(type: 'close', listener: (event: WebSocketCloseEventLike) => void): void;
  addEventListener(type: 'error', listener: () => void): void;
  removeEventListener(type: 'open', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: WebSocketMessageEventLike) => void): void;
  removeEventListener(type: 'close', listener: (event: WebSocketCloseEventLike) => void): void;
  removeEventListener(type: 'error', listener: () => void): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

/** Injectable timer driver for deterministic unit testing of heartbeat and backoff. */
export interface TimerDriver {
  setTimeout(fn: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
  setInterval(fn: () => void, intervalMs: number): ReturnType<typeof setInterval>;
  clearInterval(id: ReturnType<typeof setInterval>): void;
  now(): number;
}

/** Unified HTTP + WebSocket client contract implemented by `RealGameClient` and `MockServer`. */
export interface GameClient {
  getHealth(): Promise<HealthResponse>;
  listModes(): Promise<ModeCard[]>;
  getModeDetail(modeId: string): Promise<ModeDetail>;
  createRoom(req: CreateRoomRequest): Promise<CreateRoomResponse>;
  getRoom(code: RoomCode): Promise<PublicRoomInfo>;
  joinRoom(code: RoomCode, req: JoinRoomRequest): Promise<JoinRoomResponse>;
  connect(roomCode: RoomCode, token: string): void;
  disconnect(sendLeave?: boolean): void;
  send(msg: ClientMessage): void;
  onMessage(cb: (msg: ServerMessage) => void): () => void;
  onConnectionChange(cb: (state: ConnectionState) => void): () => void;
  getConnectionState(): ConnectionState;
}
