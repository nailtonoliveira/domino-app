import type { RoomCode } from '@domino/protocol';
import type { Seat } from '@domino/rules';
import type {
  AddPlayerAtomicResult,
  AddPlayerInput,
  ChatMessageRecord,
  CreateRoomInput,
  GameSnapshotRecord,
  PlayerRecord,
  Repository,
  RoomRecord,
  StoredGameState,
  UpdatePlayerPatch,
  UpdateRoomPatch,
} from './repository.js';

const ALL_SEATS: readonly Seat[] = [0, 1, 2, 3];

/** Error thrown when attempting to create a room with an already existing code. */
export class RoomCodeExistsError extends Error {
  constructor(code: RoomCode) {
    super(`Room ${code} already exists`);
    this.name = 'RoomCodeExistsError';
  }
}

function normalizeNicknameKey(nickname: string): string {
  return nickname.trim().toLowerCase();
}

/**
 * In-memory `Repository` implementation with deep-cloning on boundaries
 * so callers cannot mutate internal state.
 */
export class InMemoryRepository implements Repository {
  private readonly rooms = new Map<RoomCode, RoomRecord>();
  private readonly playersByToken = new Map<string, PlayerRecord>();
  private readonly snapshots = new Map<RoomCode, GameSnapshotRecord>();
  private readonly chats = new Map<RoomCode, ChatMessageRecord[]>();

  async createRoom(input: CreateRoomInput): Promise<RoomRecord> {
    if (this.rooms.has(input.code)) {
      throw new RoomCodeExistsError(input.code);
    }

    const record: RoomRecord = {
      code: input.code,
      status: input.status,
      hostSeat: input.hostSeat,
      passwordHash: input.passwordHash,
      modeId: input.modeId ?? null,
      modeVersion: input.modeVersion ?? null,
      options:
        input.options !== undefined && input.options !== null
          ? structuredClone(input.options)
          : null,
      config: structuredClone(input.config),
      createdAt: input.now,
      updatedAt: input.now,
      lastActivityAt: input.now,
    };

    this.rooms.set(input.code, record);
    return structuredClone(record);
  }

  async getRoom(code: RoomCode): Promise<RoomRecord | null> {
    const room = this.rooms.get(code);
    return room ? structuredClone(room) : null;
  }

  async updateRoom(code: RoomCode, patch: UpdateRoomPatch): Promise<RoomRecord | null> {
    const existing = this.rooms.get(code);
    if (!existing) {
      return null;
    }

    const updated: RoomRecord = {
      ...existing,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.hostSeat !== undefined ? { hostSeat: patch.hostSeat } : {}),
      ...(patch.passwordHash !== undefined ? { passwordHash: patch.passwordHash } : {}),
      ...(patch.modeId !== undefined ? { modeId: patch.modeId } : {}),
      ...(patch.modeVersion !== undefined ? { modeVersion: patch.modeVersion } : {}),
      ...(patch.options !== undefined
        ? {
            options: patch.options === null ? null : structuredClone(patch.options),
          }
        : {}),
      ...(patch.config !== undefined ? { config: structuredClone(patch.config) } : {}),
      updatedAt: patch.updatedAt,
      lastActivityAt: patch.lastActivityAt ?? existing.lastActivityAt,
    };

    this.rooms.set(code, updated);
    return structuredClone(updated);
  }

  async deleteRoom(code: RoomCode): Promise<boolean> {
    const existed = this.rooms.delete(code);
    if (!existed) {
      return false;
    }

    for (const [tokenHash, player] of this.playersByToken.entries()) {
      if (player.roomCode === code) {
        this.playersByToken.delete(tokenHash);
      }
    }
    this.snapshots.delete(code);
    this.chats.delete(code);
    return true;
  }

  async listRooms(): Promise<RoomRecord[]> {
    return Array.from(this.rooms.values(), (room) => structuredClone(room));
  }

  async countRooms(): Promise<number> {
    return this.rooms.size;
  }

  async addPlayerAtomic(input: AddPlayerInput): Promise<AddPlayerAtomicResult> {
    const room = this.rooms.get(input.roomCode);
    if (!room) {
      return { ok: false, reason: 'ROOM_NOT_FOUND' };
    }

    if (room.status !== 'lobby') {
      return { ok: false, reason: 'GAME_ALREADY_STARTED' };
    }

    const roomPlayers = this.findRoomPlayers(input.roomCode);
    const desiredNameKey = normalizeNicknameKey(input.nickname);

    for (const existing of roomPlayers) {
      if (normalizeNicknameKey(existing.nickname) === desiredNameKey) {
        return { ok: false, reason: 'NICKNAME_TAKEN' };
      }
    }

    const occupiedSeats = new Set<Seat>(roomPlayers.map((p) => p.seat));
    let assignedSeat: Seat | undefined;

    if (input.preferredSeat !== undefined && !occupiedSeats.has(input.preferredSeat)) {
      assignedSeat = input.preferredSeat;
    } else {
      assignedSeat = ALL_SEATS.find((seat) => !occupiedSeats.has(seat));
    }

    if (assignedSeat === undefined) {
      return { ok: false, reason: 'ROOM_FULL' };
    }

    const player: PlayerRecord = {
      roomCode: input.roomCode,
      seat: assignedSeat,
      nickname: input.nickname.trim(),
      tokenHash: input.tokenHash,
      connected: input.connected ?? false,
      joinedAt: input.now,
      lastSeenAt: input.now,
    };

    this.playersByToken.set(input.tokenHash, player);

    const updatedRoom: RoomRecord = {
      ...room,
      updatedAt: input.now,
      lastActivityAt: input.now,
    };
    this.rooms.set(input.roomCode, updatedRoom);

    return {
      ok: true,
      player: structuredClone(player),
      room: structuredClone(updatedRoom),
    };
  }

  async getPlayersByRoom(code: RoomCode): Promise<PlayerRecord[]> {
    return this.findRoomPlayers(code)
      .sort((a, b) => a.seat - b.seat)
      .map((player) => structuredClone(player));
  }

  async getPlayerByTokenHash(tokenHash: string): Promise<PlayerRecord | null> {
    const player = this.playersByToken.get(tokenHash);
    return player ? structuredClone(player) : null;
  }

  async updatePlayerByTokenHash(
    tokenHash: string,
    patch: UpdatePlayerPatch,
  ): Promise<PlayerRecord | null> {
    const existing = this.playersByToken.get(tokenHash);
    if (!existing) {
      return null;
    }

    const updated: PlayerRecord = {
      ...existing,
      ...(patch.seat !== undefined ? { seat: patch.seat } : {}),
      ...(patch.nickname !== undefined ? { nickname: patch.nickname.trim() } : {}),
      ...(patch.connected !== undefined ? { connected: patch.connected } : {}),
      ...(patch.lastSeenAt !== undefined ? { lastSeenAt: patch.lastSeenAt } : {}),
    };

    this.playersByToken.set(tokenHash, updated);
    return structuredClone(updated);
  }

  async removePlayerByTokenHash(tokenHash: string): Promise<boolean> {
    return this.playersByToken.delete(tokenHash);
  }

  async saveGameSnapshot(
    roomCode: RoomCode,
    state: StoredGameState,
    updatedAt: number,
  ): Promise<void> {
    this.snapshots.set(roomCode, {
      roomCode,
      state: structuredClone(state),
      updatedAt,
    });
  }

  async getGameSnapshot(roomCode: RoomCode): Promise<GameSnapshotRecord | null> {
    const snapshot = this.snapshots.get(roomCode);
    return snapshot ? structuredClone(snapshot) : null;
  }

  async deleteGameSnapshot(roomCode: RoomCode): Promise<boolean> {
    return this.snapshots.delete(roomCode);
  }

  async saveChatMessage(message: ChatMessageRecord): Promise<void> {
    const list = this.chats.get(message.roomCode) ?? [];
    list.push(structuredClone(message));
    this.chats.set(message.roomCode, list);
  }

  async getChatMessages(roomCode: RoomCode): Promise<ChatMessageRecord[]> {
    const list = this.chats.get(roomCode) ?? [];
    return list.map((msg) => structuredClone(msg));
  }

  async deleteChatMessages(roomCode: RoomCode): Promise<void> {
    this.chats.delete(roomCode);
  }

  private findRoomPlayers(code: RoomCode): PlayerRecord[] {
    const players: PlayerRecord[] = [];
    for (const player of this.playersByToken.values()) {
      if (player.roomCode === code) {
        players.push(player);
      }
    }
    return players;
  }
}
