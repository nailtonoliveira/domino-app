import type { RoomCode, ServerMessage } from '@domino/protocol';
import type { Seat } from '@domino/rules';

export const WS_READY_STATE_CONNECTING = 0;
export const WS_READY_STATE_OPEN = 1;

/** Minimal structural socket interface decoupled from concrete `ws` types. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
}

/** Active authenticated client connection bound to a `(roomCode, seat)`. */
export interface ClientConnection {
  readonly roomCode: RoomCode;
  seat: Seat;
  readonly tokenHash: string;
  readonly nickname: string;
  readonly socket: WebSocketLike;
  readonly connectedAt: number;
}

/**
 * Tracks active authenticated WebSocket connections indexed by `roomCode` and `seat`.
 * Guarantees at most one active socket per `(roomCode, seat)`.
 */
export class ConnectionRegistry {
  private readonly rooms = new Map<RoomCode, Map<Seat, ClientConnection>>();

  /**
   * Registers an authenticated connection for `(roomCode, seat)`.
   * If a prior socket exists for that seat, removes and closes it cleanly (`4001`, `'REPLACED'`)
   * before storing the replacement so stale `close` events never remove the new connection.
   */
  register(roomCode: RoomCode, seat: Seat, conn: ClientConnection): void {
    let roomMap = this.rooms.get(roomCode);
    if (!roomMap) {
      roomMap = new Map<Seat, ClientConnection>();
      this.rooms.set(roomCode, roomMap);
    }

    const existing = roomMap.get(seat);
    if (existing && existing !== conn) {
      roomMap.delete(seat);
      try {
        if (
          existing.socket.readyState === WS_READY_STATE_OPEN ||
          existing.socket.readyState === WS_READY_STATE_CONNECTING
        ) {
          existing.socket.close(4001, 'REPLACED');
        }
      } catch {
        // Ignore close errors on an already-closing socket.
      }
    }

    roomMap.set(seat, conn);
  }

  /**
   * Unregisters `conn` only if it is still the active connection for `(roomCode, seat)`.
   * Returns `true` if `conn` was removed, `false` if already replaced or absent.
   */
  unregister(roomCode: RoomCode, seat: Seat, conn: ClientConnection): boolean {
    const roomMap = this.rooms.get(roomCode);
    if (!roomMap) {
      return false;
    }

    if (roomMap.get(seat) !== conn) {
      return false;
    }

    roomMap.delete(seat);
    if (roomMap.size === 0) {
      this.rooms.delete(roomCode);
    }
    return true;
  }

  /** Returns the active connection for `(roomCode, seat)`, if any. */
  getConnection(roomCode: RoomCode, seat: Seat): ClientConnection | undefined {
    return this.rooms.get(roomCode)?.get(seat);
  }

  /**
   * Swaps seat registrations (and updates `conn.seat`) between `seatA` and `seatB` in `roomCode`.
   * Handles both occupied-occupied swaps and moving a single connected seat to an empty seat.
   */
  swapSeats(roomCode: RoomCode, seatA: Seat, seatB: Seat): void {
    if (seatA === seatB) {
      return;
    }

    const roomMap = this.rooms.get(roomCode);
    if (!roomMap) {
      return;
    }

    const connA = roomMap.get(seatA);
    const connB = roomMap.get(seatB);
    roomMap.delete(seatA);
    roomMap.delete(seatB);

    if (connA) {
      connA.seat = seatB;
      roomMap.set(seatB, connA);
    }
    if (connB) {
      connB.seat = seatA;
      roomMap.set(seatA, connB);
    }
  }

  /** Moves a single active connection from `fromSeat` to an unoccupied `toSeat`. */
  moveSeat(roomCode: RoomCode, fromSeat: Seat, toSeat: Seat): boolean {
    if (fromSeat === toSeat) {
      return false;
    }

    const roomMap = this.rooms.get(roomCode);
    if (!roomMap) {
      return false;
    }

    const conn = roomMap.get(fromSeat);
    if (!conn || roomMap.has(toSeat)) {
      return false;
    }

    roomMap.delete(fromSeat);
    conn.seat = toSeat;
    roomMap.set(toSeat, conn);
    return true;
  }

  /** Sends a `ServerMessage` to a specific seat in `roomCode` if its socket is open. */
  sendTo(roomCode: RoomCode, seat: Seat, msg: ServerMessage): boolean {
    const conn = this.rooms.get(roomCode)?.get(seat);
    if (!conn || conn.socket.readyState !== WS_READY_STATE_OPEN) {
      return false;
    }

    try {
      conn.socket.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** Broadcasts a `ServerMessage` to all open connections in `roomCode` (optionally excluding a seat). */
  broadcast(roomCode: RoomCode, msg: ServerMessage, excludeSeat?: Seat): number {
    const roomMap = this.rooms.get(roomCode);
    if (!roomMap || roomMap.size === 0) {
      return 0;
    }

    const payload = JSON.stringify(msg);
    let sent = 0;

    for (const [seat, conn] of roomMap.entries()) {
      if (excludeSeat !== undefined && seat === excludeSeat) {
        continue;
      }
      if (conn.socket.readyState !== WS_READY_STATE_OPEN) {
        continue;
      }
      try {
        conn.socket.send(payload);
        sent += 1;
      } catch {
        // Ignore individual socket send errors so other recipients still receive the broadcast.
      }
    }

    return sent;
  }

  /** Returns the total number of currently active authenticated WebSocket connections. */
  getConnectionCount(): number {
    let total = 0;
    for (const roomMap of this.rooms.values()) {
      total += roomMap.size;
    }
    return total;
  }

  /** Returns the sorted list of seats currently connected in `roomCode`. */
  getRoomSeats(roomCode: RoomCode): Seat[] {
    const roomMap = this.rooms.get(roomCode);
    if (!roomMap) {
      return [];
    }
    return Array.from(roomMap.keys()).sort((a, b) => a - b);
  }

  /** Closes and clears all active connections for `roomCode`. */
  closeRoom(roomCode: RoomCode, code = 1000, reason = 'ROOM_CLOSED'): void {
    const roomMap = this.rooms.get(roomCode);
    if (!roomMap) {
      return;
    }
    const connections = Array.from(roomMap.values());
    this.rooms.delete(roomCode);

    for (const conn of connections) {
      try {
        if (
          conn.socket.readyState === WS_READY_STATE_OPEN ||
          conn.socket.readyState === WS_READY_STATE_CONNECTING
        ) {
          conn.socket.close(code, reason);
        }
      } catch {
        // Ignore close errors.
      }
    }
  }
}
