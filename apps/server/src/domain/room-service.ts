import {
  CreateRoomRequestSchema,
  HTTP_ERROR_CODES,
  JoinRoomRequestSchema,
  MAX_PLAYERS,
  RoomCodeSchema,
  type CreateRoomResponse,
  type JoinRoomResponse,
  type PublicRoomInfo,
  type RoomCode,
} from '@domino/protocol';
import { applyOptions, DEFAULT_AIDS_CONFIG, type AidsConfig } from '@domino/rules';
import {
  generateRoomCode,
  generateToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from '../infra/crypto.js';
import { RoomCodeExistsError } from '../infra/memory.js';
import type { ModeRepository } from '../infra/mode-repository.js';
import {
  CREATE_ROOM_RATE_LIMIT,
  JOIN_ROOM_RATE_LIMIT,
  PASSWORD_FAILURE_RATE_LIMIT,
  SlidingWindowRateLimiter,
  type Clock,
} from '../infra/rate-limiter.js';
import type { Repository } from '../infra/repository.js';
import { AppError } from './errors.js';
import {
  deriveLegacyGameConfig,
  extractDefaultOptions,
  findActivePublishedMode,
  mergeRoomOptions,
  toOptionErrorDetails,
} from './room-snapshot.js';

const MAX_CODE_GENERATION_ATTEMPTS = 10;

/** Dependencies and optional overrides for `RoomService`. */
export interface RoomServiceOptions {
  repo: Repository;
  modeRepository: ModeRepository;
  clock?: Clock;
  generateCode?: () => RoomCode;
  createRateLimiter?: SlidingWindowRateLimiter;
  joinRateLimiter?: SlidingWindowRateLimiter;
  passwordRateLimiter?: SlidingWindowRateLimiter;
}

function formatZodError(issues: { path: (string | number)[]; message: string }[]): string {
  const first = issues[0];
  if (!first) {
    return 'Invalid request payload';
  }
  const prefix = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${prefix}${first.message}`;
}

/** Domain service handling room creation, public metadata lookup, and atomic joins. */
export class RoomService {
  private readonly repo: Repository;
  private readonly modeRepository: ModeRepository;
  private readonly clock: Clock;
  private readonly generateCode: () => RoomCode;
  private readonly createRateLimiter: SlidingWindowRateLimiter;
  private readonly joinRateLimiter: SlidingWindowRateLimiter;
  private readonly passwordRateLimiter: SlidingWindowRateLimiter;

  constructor(options: RoomServiceOptions) {
    this.repo = options.repo;
    this.modeRepository = options.modeRepository;
    this.clock = options.clock ?? Date.now;
    this.generateCode = options.generateCode ?? generateRoomCode;
    this.createRateLimiter =
      options.createRateLimiter ??
      new SlidingWindowRateLimiter({
        ...CREATE_ROOM_RATE_LIMIT,
        clock: this.clock,
      });
    this.joinRateLimiter =
      options.joinRateLimiter ??
      new SlidingWindowRateLimiter({
        ...JOIN_ROOM_RATE_LIMIT,
        clock: this.clock,
      });
    this.passwordRateLimiter =
      options.passwordRateLimiter ??
      new SlidingWindowRateLimiter({
        ...PASSWORD_FAILURE_RATE_LIMIT,
        clock: this.clock,
      });
  }

  /** Creates a new room in `lobby` status pinned to `(modeId, publishedVersion)` and registers host at seat 0. */
  async createRoom(input: unknown, clientIp: string): Promise<CreateRoomResponse> {
    const parsed = CreateRoomRequestSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new AppError(HTTP_ERROR_CODES.INVALID_INPUT, formatZodError(parsed.error.issues));
    }

    const rate = this.createRateLimiter.consume(clientIp);
    if (!rate.allowed) {
      throw new AppError(
        HTTP_ERROR_CODES.RATE_LIMITED,
        'Too many room creation requests. Please try again later.',
        rate.retryAfterSeconds,
      );
    }

    const activeMode = await findActivePublishedMode(this.modeRepository, parsed.data.modeId);
    if (!activeMode) {
      throw new AppError(
        HTTP_ERROR_CODES.MODE_NOT_FOUND,
        `Game mode "${parsed.data.modeId}" was not found`,
      );
    }

    const { mode, version } = activeMode;
    const candidateOptions = mergeRoomOptions(
      extractDefaultOptions(version.ruleSet),
      parsed.data.options,
    );
    const applied = applyOptions(version.ruleSet, candidateOptions);
    if (!applied.ok) {
      throw new AppError(
        HTTP_ERROR_CODES.INVALID_OPTIONS,
        applied.errors[0]?.message ?? 'Invalid room options',
        undefined,
        toOptionErrorDetails(applied.errors),
      );
    }

    const teamMode = parsed.data.teamMode ?? applied.ruleSet.players.teamModes[0];
    if (!teamMode || !applied.ruleSet.players.teamModes.includes(teamMode)) {
      throw new AppError(
        HTTP_ERROR_CODES.INVALID_OPTIONS,
        `Team mode "${String(teamMode)}" is not supported by mode "${mode.id}"`,
        undefined,
        [
          {
            key: 'teamMode',
            reason: `Supported team modes: ${applied.ruleSet.players.teamModes.join(', ')}`,
          },
        ],
      );
    }

    const aids: AidsConfig = {
      ...DEFAULT_AIDS_CONFIG,
      ...(parsed.data.aids ?? {}),
    };
    const config = deriveLegacyGameConfig(applied.ruleSet, teamMode, aids);

    const passwordHash =
      parsed.data.password !== undefined ? await hashPassword(parsed.data.password) : null;

    const now = this.clock();
    let createdCode: RoomCode | null = null;

    for (let attempt = 0; attempt < MAX_CODE_GENERATION_ATTEMPTS; attempt += 1) {
      const candidate = this.generateCode();
      try {
        await this.repo.createRoom({
          code: candidate,
          status: 'lobby',
          hostSeat: 0,
          passwordHash,
          modeId: mode.id,
          modeVersion: version.version,
          options: candidateOptions,
          config,
          now,
        });
        createdCode = candidate;
        break;
      } catch (err) {
        if (err instanceof RoomCodeExistsError) {
          continue;
        }
        throw err;
      }
    }

    if (!createdCode) {
      throw new Error('Failed to allocate a unique room code');
    }

    const playerToken = generateToken();
    const tokenHash = hashToken(playerToken);

    const joinResult = await this.repo.addPlayerAtomic({
      roomCode: createdCode,
      nickname: parsed.data.nickname,
      tokenHash,
      preferredSeat: 0,
      now,
    });

    if (!joinResult.ok || joinResult.player.seat !== 0) {
      await this.repo.deleteRoom(createdCode);
      throw new Error('Failed to register room host');
    }

    return {
      roomCode: createdCode,
      playerToken,
      seat: 0,
      isHost: true,
    };
  }

  /** Returns public metadata for an existing room without exposing secrets or RuleSets. */
  async getRoomMeta(rawCode: string): Promise<PublicRoomInfo> {
    const parsedCode = RoomCodeSchema.safeParse(rawCode);
    if (!parsedCode.success) {
      throw new AppError(HTTP_ERROR_CODES.ROOM_NOT_FOUND, 'Room not found');
    }

    const room = await this.repo.getRoom(parsedCode.data);
    if (!room) {
      throw new AppError(HTTP_ERROR_CODES.ROOM_NOT_FOUND, 'Room not found');
    }

    const [players, mode] = await Promise.all([
      this.repo.getPlayersByRoom(room.code),
      room.modeId ? this.modeRepository.getMode(room.modeId) : Promise.resolve(null),
    ]);

    return {
      code: room.code,
      exists: true,
      hasPassword: room.passwordHash !== null,
      players: players.length,
      maxPlayers: MAX_PLAYERS,
      status: room.status,
      modeName: mode?.name ?? room.modeId ?? 'Cinco Pontos',
    };
  }

  /** Joins an existing lobby room atomically, verifying password and nickname uniqueness. */
  async joinRoom(rawCode: string, input: unknown, clientIp: string): Promise<JoinRoomResponse> {
    const parsedCode = RoomCodeSchema.safeParse(rawCode);
    if (!parsedCode.success) {
      throw new AppError(HTTP_ERROR_CODES.ROOM_NOT_FOUND, 'Room not found');
    }
    const code = parsedCode.data;

    const parsedInput = JoinRoomRequestSchema.safeParse(input ?? {});
    if (!parsedInput.success) {
      throw new AppError(HTTP_ERROR_CODES.INVALID_INPUT, formatZodError(parsedInput.error.issues));
    }

    const joinRate = this.joinRateLimiter.consume(clientIp);
    if (!joinRate.allowed) {
      throw new AppError(
        HTTP_ERROR_CODES.RATE_LIMITED,
        'Too many join requests. Please try again later.',
        joinRate.retryAfterSeconds,
      );
    }

    const room = await this.repo.getRoom(code);
    if (!room) {
      throw new AppError(HTTP_ERROR_CODES.ROOM_NOT_FOUND, 'Room not found');
    }

    if (room.status !== 'lobby') {
      throw new AppError(HTTP_ERROR_CODES.GAME_ALREADY_STARTED, 'Game has already started');
    }

    if (room.passwordHash !== null) {
      const passwordKey = `${clientIp}:${code}`;
      const passwordRate = this.passwordRateLimiter.check(passwordKey);
      if (!passwordRate.allowed) {
        throw new AppError(
          HTTP_ERROR_CODES.RATE_LIMITED,
          'Too many failed password attempts. Please try again later.',
          passwordRate.retryAfterSeconds,
        );
      }

      const providedPassword = parsedInput.data.password;
      const passwordValid =
        providedPassword !== undefined &&
        (await verifyPassword(providedPassword, room.passwordHash));

      if (!passwordValid) {
        this.passwordRateLimiter.record(passwordKey);
        throw new AppError(HTTP_ERROR_CODES.BAD_PASSWORD, 'Invalid room password');
      }
    }

    const playerToken = generateToken();
    const tokenHash = hashToken(playerToken);

    const addResult = await this.repo.addPlayerAtomic({
      roomCode: code,
      nickname: parsedInput.data.nickname,
      tokenHash,
      now: this.clock(),
    });

    if (!addResult.ok) {
      switch (addResult.reason) {
        case 'ROOM_NOT_FOUND':
          throw new AppError(HTTP_ERROR_CODES.ROOM_NOT_FOUND, 'Room not found');
        case 'GAME_ALREADY_STARTED':
          throw new AppError(HTTP_ERROR_CODES.GAME_ALREADY_STARTED, 'Game has already started');
        case 'NICKNAME_TAKEN':
          throw new AppError(HTTP_ERROR_CODES.NICKNAME_TAKEN, 'Nickname is already taken');
        case 'ROOM_FULL':
          throw new AppError(HTTP_ERROR_CODES.ROOM_FULL, 'Room is full');
      }
    }

    return {
      roomCode: code,
      playerToken,
      seat: addResult.player.seat,
      isHost: false,
    };
  }
}
