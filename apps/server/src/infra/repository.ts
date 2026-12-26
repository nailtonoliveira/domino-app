import type { ModeId, RoomCode, RoomOptionValues, RoomStatus } from '@domino/protocol';
import type { GameConfig, GameState, GameStateV2, Seat } from '@domino/rules';

/** Persisted room metadata and configuration. */
export interface RoomRecord {
  code: RoomCode;
  status: RoomStatus;
  hostSeat: Seat;
  passwordHash: string | null;
  modeId: ModeId | null;
  modeVersion: number | null;
  options: RoomOptionValues | null;
  config: GameConfig;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
}

/** Persisted player membership inside a room (never stores plaintext tokens). */
export interface PlayerRecord {
  roomCode: RoomCode;
  seat: Seat;
  nickname: string;
  tokenHash: string;
  connected: boolean;
  joinedAt: number;
  lastSeenAt: number;
}

/** Authoritative game state persisted in snapshots (v2 current, v1 legacy rejected on restore). */
export type StoredGameState = GameStateV2 | GameState;

/** Persisted authoritative game snapshot for a room. */
export interface GameSnapshotRecord {
  roomCode: RoomCode;
  state: StoredGameState;
  updatedAt: number;
}

/** Persisted chat message record associated with a room. */
export interface ChatMessageRecord {
  id: string;
  roomCode: RoomCode;
  seat: Seat;
  nickname: string;
  text: string;
  ts: number;
}

/** Input required to create a new room record. */
export interface CreateRoomInput {
  code: RoomCode;
  status: RoomStatus;
  hostSeat: Seat;
  passwordHash: string | null;
  modeId?: ModeId | null;
  modeVersion?: number | null;
  options?: RoomOptionValues | null;
  config: GameConfig;
  now: number;
}

/** Partial fields allowed when updating a room record. */
export interface UpdateRoomPatch {
  status?: RoomStatus;
  hostSeat?: Seat;
  passwordHash?: string | null;
  modeId?: ModeId | null;
  modeVersion?: number | null;
  options?: RoomOptionValues | null;
  config?: GameConfig;
  updatedAt: number;
  lastActivityAt?: number;
}

/** Input required to atomically add a player to a room. */
export interface AddPlayerInput {
  roomCode: RoomCode;
  nickname: string;
  tokenHash: string;
  preferredSeat?: Seat;
  connected?: boolean;
  now: number;
}

/** Atomic seat-assignment outcome for joining a room. */
export type AddPlayerAtomicResult =
  | { ok: true; player: PlayerRecord; room: RoomRecord }
  | {
      ok: false;
      reason: 'ROOM_NOT_FOUND' | 'GAME_ALREADY_STARTED' | 'NICKNAME_TAKEN' | 'ROOM_FULL';
    };

/** Partial fields allowed when updating a player record. */
export interface UpdatePlayerPatch {
  seat?: Seat;
  nickname?: string;
  connected?: boolean;
  lastSeenAt?: number;
}

/** Storage abstraction implemented by in-memory and SQLite backends. */
export interface Repository {
  createRoom(input: CreateRoomInput): Promise<RoomRecord>;
  getRoom(code: RoomCode): Promise<RoomRecord | null>;
  updateRoom(code: RoomCode, patch: UpdateRoomPatch): Promise<RoomRecord | null>;
  deleteRoom(code: RoomCode): Promise<boolean>;
  listRooms(): Promise<RoomRecord[]>;
  countRooms(): Promise<number>;

  addPlayerAtomic(input: AddPlayerInput): Promise<AddPlayerAtomicResult>;
  getPlayersByRoom(code: RoomCode): Promise<PlayerRecord[]>;
  getPlayerByTokenHash(tokenHash: string): Promise<PlayerRecord | null>;
  updatePlayerByTokenHash(tokenHash: string, patch: UpdatePlayerPatch): Promise<PlayerRecord | null>;
  removePlayerByTokenHash(tokenHash: string): Promise<boolean>;

  saveGameSnapshot(roomCode: RoomCode, state: StoredGameState, updatedAt: number): Promise<void>;
  getGameSnapshot(roomCode: RoomCode): Promise<GameSnapshotRecord | null>;
  deleteGameSnapshot(roomCode: RoomCode): Promise<boolean>;

  saveChatMessage(message: ChatMessageRecord): Promise<void>;
  getChatMessages(roomCode: RoomCode): Promise<ChatMessageRecord[]>;
  deleteChatMessages(roomCode: RoomCode): Promise<void>;
}
