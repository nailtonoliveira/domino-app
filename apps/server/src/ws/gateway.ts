import {
  parseClientMessage,
  PROTOCOL_VERSION,
  RoomCodeSchema,
  WS_ERROR_CODES,
  type ClientMessage,
  type HelloMessage,
  type PongMessage,
  type RoomCode,
  type ServerMessage,
  type WelcomeMessage,
  type WsErrorCode,
  type WsErrorMessage,
} from '@domino/protocol';
import type { Seat } from '@domino/rules';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hashToken } from '../infra/crypto.js';
import { SlidingWindowRateLimiter, type Clock } from '../infra/rate-limiter.js';
import type { Repository } from '../infra/repository.js';
import { RealScheduler, type Scheduler, type TimerHandle } from '../infra/scheduler.js';
import {
  WS_READY_STATE_OPEN,
  type ClientConnection,
  type ConnectionRegistry,
  type WebSocketLike,
} from './connection-registry.js';

export const DEFAULT_HELLO_TIMEOUT_MS = 5_000;
export const DEFAULT_MAX_PAYLOAD_BYTES = 2_048;

export const WS_FLOOD_RATE_LIMIT = { limit: 30, windowMs: 1_000 } as const;
export const WS_ACTION_RATE_LIMIT = { limit: 10, windowMs: 1_000 } as const;

export const WS_CLOSE_CODES = {
  NORMAL: 1000,
  POLICY_VIOLATION: 1008,
  MESSAGE_TOO_BIG: 1009,
  AUTH_TIMEOUT: 4000,
  UNAUTHORIZED: 4001,
  REPLACED: 4001,
} as const;

/** Error thrown by WS message handlers to send a typed protocol error without closing the socket. */
export class WsActionError extends Error {
  readonly code: WsErrorCode;

  constructor(code: WsErrorCode, message: string) {
    super(message);
    this.name = 'WsActionError';
    this.code = code;
  }
}

/** Authenticated sender context passed to WS message handlers and lifecycle hooks. */
export interface AuthenticatedContext {
  readonly roomCode: RoomCode;
  readonly seat: Seat;
  readonly nickname: string;
  readonly tokenHash: string;
  readonly connection: ClientConnection;
  send(msg: ServerMessage): boolean;
  sendError(code: WsErrorCode, message: string, ref?: string): boolean;
}

export type ActionMessageType = Exclude<ClientMessage['t'], 'hello' | 'ping'>;
export type MessageForType<T extends ActionMessageType> = Extract<ClientMessage, { t: T }>;

export type WsMessageHandler<T extends ActionMessageType> = (
  ctx: AuthenticatedContext,
  msg: MessageForType<T>,
) => void | Promise<void>;

/** Map of message-type handlers registered with the WS gateway dispatcher. */
export type WsMessageHandlers = {
  [K in ActionMessageType]?: WsMessageHandler<K>;
};

/** Dependencies and configuration options for `registerWsGateway`. */
export interface WsGatewayOptions {
  repo: Repository;
  connections: ConnectionRegistry;
  allowedOrigins?: readonly string[];
  scheduler?: Scheduler;
  clock?: Clock;
  handlers?: WsMessageHandlers;
  onConnect?: (ctx: AuthenticatedContext) => void | Promise<void>;
  onDisconnect?: (ctx: AuthenticatedContext) => void | Promise<void>;
  helloTimeoutMs?: number;
  maxPayloadBytes?: number;
}

interface WsSocketWithEvents extends WebSocketLike {
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): void;
  on(event: 'close', listener: () => void): void;
}

interface WsRouteQuery {
  room?: string | string[];
}

function sendServerMessage(socket: WebSocketLike, msg: ServerMessage): boolean {
  if (socket.readyState !== WS_READY_STATE_OPEN) {
    return false;
  }
  try {
    socket.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

function sendError(
  socket: WebSocketLike,
  code: WsErrorCode,
  message: string,
  ref?: string,
): boolean {
  const errMsg: WsErrorMessage = {
    v: PROTOCOL_VERSION,
    t: 'error',
    code,
    message,
    ...(ref !== undefined ? { ref } : {}),
  };
  return sendServerMessage(socket, errMsg);
}

function rawDataByteLength(data: unknown): number {
  if (typeof data === 'string') {
    return Buffer.byteLength(data, 'utf8');
  }
  if (Buffer.isBuffer(data)) {
    return data.byteLength;
  }
  if (data instanceof ArrayBuffer) {
    return data.byteLength;
  }
  if (Array.isArray(data)) {
    let total = 0;
    for (const chunk of data) {
      if (Buffer.isBuffer(chunk)) {
        total += chunk.byteLength;
      }
    }
    return total;
  }
  return 0;
}

function rawDataToString(data: unknown): string | null {
  if (typeof data === 'string') {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString('utf8');
  }
  if (Array.isArray(data)) {
    const buffers = data.filter((chunk): chunk is Buffer => Buffer.isBuffer(chunk));
    return Buffer.concat(buffers).toString('utf8');
  }
  return null;
}

/**
 * Validates WebSocket `Origin` header against same-origin (`Host`) and `ALLOWED_ORIGINS`.
 * Missing `Origin` (non-browser clients) is always allowed.
 */
export function isOriginAllowed(
  originHeader: string | string[] | undefined,
  hostHeader: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  if (originHeader === undefined) {
    return true;
  }
  if (Array.isArray(originHeader)) {
    return false;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }

  if (hostHeader && parsedOrigin.host.toLowerCase() === hostHeader.toLowerCase()) {
    return true;
  }

  return allowedOrigins.includes(parsedOrigin.origin);
}

function buildAuthenticatedContext(
  connection: ClientConnection,
): AuthenticatedContext {
  return {
    get roomCode() {
      return connection.roomCode;
    },
    get seat() {
      return connection.seat;
    },
    get nickname() {
      return connection.nickname;
    },
    get tokenHash() {
      return connection.tokenHash;
    },
    connection,
    send: (msg: ServerMessage) => sendServerMessage(connection.socket, msg),
    sendError: (code: WsErrorCode, message: string, ref?: string) =>
      sendError(connection.socket, code, message, ref),
  };
}

/** Registers the Fastify WebSocket gateway at `GET /ws`. */
export function registerWsGateway(app: FastifyInstance, options: WsGatewayOptions): void {
  const {
    repo,
    connections,
    allowedOrigins = [],
    scheduler = new RealScheduler(),
    clock = () => scheduler.now(),
    handlers = {},
    onConnect,
    onDisconnect,
    helloTimeoutMs = DEFAULT_HELLO_TIMEOUT_MS,
    maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES,
  } = options;

  app.get<{ Querystring: WsRouteQuery }>(
    '/ws',
    { websocket: true },
    (rawSocket, request: FastifyRequest<{ Querystring: WsRouteQuery }>) => {
      const socket = rawSocket as unknown as WsSocketWithEvents;

      const hostHeader = typeof request.headers.host === 'string' ? request.headers.host : undefined;
      if (!isOriginAllowed(request.headers.origin, hostHeader, allowedOrigins)) {
        request.log.warn('Rejected WebSocket connection due to disallowed Origin');
        socket.close(WS_CLOSE_CODES.POLICY_VIOLATION, 'ORIGIN_NOT_ALLOWED');
        return;
      }

      const floodLimiter = new SlidingWindowRateLimiter({
        ...WS_FLOOD_RATE_LIMIT,
        clock,
      });
      const actionLimiter = new SlidingWindowRateLimiter({
        ...WS_ACTION_RATE_LIMIT,
        clock,
      });

      const rawRoomQuery = request.query?.room;
      let requestedRoomCode: RoomCode | undefined;
      let requestedRoomInvalid = false;

      if (rawRoomQuery !== undefined) {
        if (typeof rawRoomQuery !== 'string') {
          requestedRoomInvalid = true;
        } else {
          const parsedRoom = RoomCodeSchema.safeParse(rawRoomQuery);
          if (!parsedRoom.success) {
            requestedRoomInvalid = true;
          } else {
            requestedRoomCode = parsedRoom.data;
          }
        }
      }

      let closed = false;
      let activeConnection: ClientConnection | null = null;
      let authContext: AuthenticatedContext | null = null;
      let authTimer: TimerHandle | undefined;
      let processingChain: Promise<void> = Promise.resolve();

      const clearAuthTimer = (): void => {
        if (authTimer !== undefined) {
          scheduler.clearTimeout(authTimer);
          authTimer = undefined;
        }
      };

      const closeSocket = (code: number, reason: string): void => {
        if (closed) {
          return;
        }
        closed = true;
        clearAuthTimer();
        try {
          socket.close(code, reason);
        } catch {
          // Ignore close errors if socket already closing.
        }
      };

      authTimer = scheduler.setTimeout(() => {
        authTimer = undefined;
        if (closed || activeConnection !== null) {
          return;
        }
        sendError(socket, WS_ERROR_CODES.UNAUTHORIZED, 'Authentication timeout');
        closeSocket(WS_CLOSE_CODES.AUTH_TIMEOUT, 'AUTH_TIMEOUT');
      }, helloTimeoutMs);

      const handleHello = async (msg: HelloMessage): Promise<void> => {
        if (activeConnection !== null) {
          sendError(socket, WS_ERROR_CODES.INVALID_MESSAGE, 'Already authenticated', 'hello');
          return;
        }

        if (requestedRoomInvalid) {
          sendError(socket, WS_ERROR_CODES.UNAUTHORIZED, 'Invalid room code', 'hello');
          closeSocket(WS_CLOSE_CODES.UNAUTHORIZED, 'UNAUTHORIZED');
          return;
        }

        const tokenHash = hashToken(msg.token);
        const player = await repo.getPlayerByTokenHash(tokenHash);
        if (closed) {
          return;
        }

        if (!player) {
          sendError(socket, WS_ERROR_CODES.UNAUTHORIZED, 'Invalid player token', 'hello');
          closeSocket(WS_CLOSE_CODES.UNAUTHORIZED, 'UNAUTHORIZED');
          return;
        }

        if (requestedRoomCode !== undefined && player.roomCode !== requestedRoomCode) {
          sendError(socket, WS_ERROR_CODES.UNAUTHORIZED, 'Token does not match room', 'hello');
          closeSocket(WS_CLOSE_CODES.UNAUTHORIZED, 'UNAUTHORIZED');
          return;
        }

        const room = await repo.getRoom(player.roomCode);
        if (closed) {
          return;
        }

        if (!room) {
          sendError(socket, WS_ERROR_CODES.UNAUTHORIZED, 'Room not found', 'hello');
          closeSocket(WS_CLOSE_CODES.UNAUTHORIZED, 'UNAUTHORIZED');
          return;
        }

        clearAuthTimer();

        await repo.updatePlayerByTokenHash(tokenHash, {
          connected: true,
          lastSeenAt: scheduler.now(),
        });
        if (closed) {
          return;
        }

        const conn: ClientConnection = {
          roomCode: room.code,
          seat: player.seat,
          tokenHash,
          nickname: player.nickname,
          socket,
          connectedAt: scheduler.now(),
        };

        activeConnection = conn;
        authContext = buildAuthenticatedContext(conn);
        connections.register(room.code, player.seat, conn);

        const welcome: WelcomeMessage = {
          v: PROTOCOL_VERSION,
          t: 'welcome',
          you: {
            seat: player.seat,
            nickname: player.nickname,
            isHost: player.seat === room.hostSeat,
          },
          serverTime: scheduler.now(),
        };
        sendServerMessage(socket, welcome);

        if (onConnect) {
          try {
            await onConnect(authContext);
          } catch (err) {
            request.log.error(
              { err, roomCode: room.code, seat: player.seat },
              'Error in WebSocket onConnect hook',
            );
          }
        }
      };

      const dispatchAction = async (
        ctx: AuthenticatedContext,
        msg: Exclude<ClientMessage, HelloMessage | { t: 'ping' }>,
      ): Promise<void> => {
        const handler = handlers[msg.t] as
          | ((c: AuthenticatedContext, m: typeof msg) => void | Promise<void>)
          | undefined;

        if (!handler) {
          ctx.sendError(
            WS_ERROR_CODES.INVALID_MESSAGE,
            `Action "${msg.t}" is not supported`,
            msg.t,
          );
          return;
        }

        try {
          await handler(ctx, msg);
        } catch (err) {
          if (err instanceof WsActionError) {
            ctx.sendError(err.code, err.message, msg.t);
            return;
          }
          request.log.error(
            { err, roomCode: ctx.roomCode, seat: ctx.seat, messageType: msg.t },
            'Unhandled error in WebSocket message handler',
          );
          ctx.sendError(WS_ERROR_CODES.INVALID_MESSAGE, 'Failed to process message', msg.t);
        }
      };

      const processMessage = async (rawText: string): Promise<void> => {
        if (closed) {
          return;
        }

        let decoded: unknown;
        try {
          decoded = JSON.parse(rawText) as unknown;
        } catch {
          sendError(socket, WS_ERROR_CODES.INVALID_MESSAGE, 'Invalid JSON payload');
          return;
        }

        if (
          typeof decoded === 'object' &&
          decoded !== null &&
          !Array.isArray(decoded) &&
          Object.prototype.hasOwnProperty.call(decoded, 'v')
        ) {
          const candidate = decoded as { v?: unknown; t?: unknown };
          if (candidate.v !== PROTOCOL_VERSION) {
            const ref =
              typeof candidate.t === 'string' && candidate.t.length > 0 ? candidate.t : undefined;
            sendError(
              socket,
              WS_ERROR_CODES.UNSUPPORTED_VERSION,
              `Unsupported protocol version: expected ${PROTOCOL_VERSION}`,
              ref,
            );
            return;
          }
        }

        const parsed = parseClientMessage(decoded);
        if (!parsed.ok) {
          sendError(socket, parsed.error.code, parsed.error.message);
          return;
        }

        const msg = parsed.data;
        if (msg.t === 'hello') {
          await handleHello(msg);
          return;
        }

        if (!authContext) {
          sendError(
            socket,
            WS_ERROR_CODES.UNAUTHORIZED,
            'Must authenticate with hello first',
            msg.t,
          );
          return;
        }

        if (msg.t === 'ping') {
          const pong: PongMessage = {
            v: PROTOCOL_VERSION,
            t: 'pong',
            ts: msg.ts,
          };
          authContext.send(pong);
          return;
        }

        const actionRate = actionLimiter.consume('action');
        if (!actionRate.allowed) {
          authContext.sendError(
            WS_ERROR_CODES.RATE_LIMITED,
            'Action rate limit exceeded',
            msg.t,
          );
          return;
        }

        await dispatchAction(authContext, msg);
      };

      socket.on('message', (data: unknown, isBinary: boolean) => {
        if (closed) {
          return;
        }

        const floodRate = floodLimiter.consume('msg');
        if (!floodRate.allowed) {
          closeSocket(WS_CLOSE_CODES.POLICY_VIOLATION, 'RATE_LIMITED');
          return;
        }

        if (isBinary) {
          sendError(socket, WS_ERROR_CODES.INVALID_MESSAGE, 'Binary messages are not supported');
          return;
        }

        if (rawDataByteLength(data) > maxPayloadBytes) {
          closeSocket(WS_CLOSE_CODES.MESSAGE_TOO_BIG, 'MESSAGE_TOO_BIG');
          return;
        }

        const text = rawDataToString(data);
        if (text === null) {
          sendError(socket, WS_ERROR_CODES.INVALID_MESSAGE, 'Invalid UTF-8 message payload');
          return;
        }

        processingChain = processingChain
          .then(() => processMessage(text))
          .catch((err) => {
            request.log.error({ err }, 'Unexpected error processing WebSocket message');
          });
      });

      socket.on('close', () => {
        closed = true;
        clearAuthTimer();

        if (!activeConnection || !authContext) {
          return;
        }

        const removed = connections.unregister(
          activeConnection.roomCode,
          activeConnection.seat,
          activeConnection,
        );
        if (!removed) {
          return;
        }

        const disconnectedConn = activeConnection;
        const disconnectedCtx = authContext;

        void (async () => {
          try {
            await repo.updatePlayerByTokenHash(disconnectedConn.tokenHash, {
              connected: false,
              lastSeenAt: scheduler.now(),
            });

            if (
              onDisconnect &&
              connections.getConnection(disconnectedConn.roomCode, disconnectedConn.seat) ===
                undefined
            ) {
              await onDisconnect(disconnectedCtx);
            }
          } catch (err) {
            request.log.error(
              { err, roomCode: disconnectedConn.roomCode, seat: disconnectedConn.seat },
              'Error handling WebSocket disconnect',
            );
          }
        })();
      });
    },
  );
}
