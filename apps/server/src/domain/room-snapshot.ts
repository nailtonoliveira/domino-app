import {
  MAX_PLAYERS,
  PROTOCOL_VERSION,
  type RoomMessage,
  type RoomPlayer,
} from '@domino/protocol';
import type { GameConfig, Seat } from '@domino/rules';
import type { PlayerRecord, RoomRecord } from '../infra/repository.js';
import {
  WS_READY_STATE_CONNECTING,
  WS_READY_STATE_OPEN,
  type ConnectionRegistry,
} from '../ws/connection-registry.js';
import { WS_CLOSE_CODES, type AuthenticatedContext } from '../ws/gateway.js';

function teamForSeat(teamMode: GameConfig['teamMode'], seat: Seat): number | null {
  if (teamMode !== 'pairs') {
    return null;
  }
  return seat % 2 === 0 ? 0 : 1;
}

/** Picks the lowest-seat connected player, falling back to the lowest-seat player. */
export function pickNextHost(players: readonly PlayerRecord[]): PlayerRecord | undefined {
  const sorted = [...players].sort((a, b) => a.seat - b.seat);
  return sorted.find((player) => player.connected) ?? sorted[0];
}

/** Builds a public `RoomMessage` snapshot sorted by seat without any secrets. */
export function buildRoomSnapshot(
  room: RoomRecord,
  players: readonly PlayerRecord[],
): RoomMessage {
  const sortedPlayers = [...players].sort((a, b) => a.seat - b.seat);
  const roomPlayers: RoomPlayer[] = sortedPlayers.map((player) => ({
    seat: player.seat,
    nickname: player.nickname,
    connected: player.connected,
    team: teamForSeat(room.config.teamMode, player.seat),
  }));

  return {
    v: PROTOCOL_VERSION,
    t: 'room',
    code: room.code,
    status: room.status,
    hostSeat: room.hostSeat,
    config: structuredClone(room.config),
    players: roomPlayers,
    maxPlayers: MAX_PLAYERS,
  };
}

/** Unregisters `ctx.connection` and closes its socket cleanly with `LEFT_ROOM`. */
export function closeConnectionCleanly(
  connections: ConnectionRegistry,
  ctx: AuthenticatedContext,
): void {
  connections.unregister(ctx.roomCode, ctx.seat, ctx.connection);
  try {
    if (
      ctx.connection.socket.readyState === WS_READY_STATE_OPEN ||
      ctx.connection.socket.readyState === WS_READY_STATE_CONNECTING
    ) {
      ctx.connection.socket.close(WS_CLOSE_CODES.NORMAL, 'LEFT_ROOM');
    }
  } catch {
    // Ignore socket close errors on already-closing connections.
  }
}
