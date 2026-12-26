import {
  MAX_PLAYERS,
  PROTOCOL_VERSION,
  RULE_ERROR_CODES,
  WS_ERROR_CODES,
  type ErrorDetail,
  type ModeId,
  type RoomMessage,
  type RoomOptionPublic,
  type RoomOptionValues,
  type RoomPlayer,
  type WsErrorCode,
} from '@domino/protocol';
import {
  applyOptions,
  DEFAULT_GAME_CONFIG,
  type AidsConfig,
  type GameConfig,
  type HandSize,
  type RuleSet,
  type RuleValidationError,
  type Seat,
  type TargetPoints,
  type TeamMode,
} from '@domino/rules';
import type {
  ModeRecord,
  ModeRepository,
  ModeVersionRecord,
} from '../infra/mode-repository.js';
import type { PlayerRecord, RoomRecord } from '../infra/repository.js';
import {
  WS_READY_STATE_CONNECTING,
  WS_READY_STATE_OPEN,
  type ConnectionRegistry,
} from '../ws/connection-registry.js';
import { WS_CLOSE_CODES, type AuthenticatedContext } from '../ws/gateway.js';

const TOTAL_PIECES = 28;
const MIN_BONEYARD_WITH_DRAW = 2;

/** Public mode metadata attached to a `RoomMessage` snapshot. */
export interface RoomSnapshotModeContext {
  modeName: string;
  optionsSchema: readonly RoomOptionPublic[];
  rulesSummary: readonly string[];
}

function teamForSeat(teamMode: GameConfig['teamMode'], seat: Seat): number | null {
  if (teamMode !== 'pairs') {
    return null;
  }
  return seat % 2 === 0 ? 0 : 1;
}

/** Extracts default option values declared by a RuleSet's `roomOptions`. */
export function extractDefaultOptions(ruleSet: RuleSet): RoomOptionValues {
  const defaults: RoomOptionValues = {};
  for (const opt of ruleSet.roomOptions) {
    defaults[opt.key] = opt.default;
  }
  return defaults;
}

/** Merges defined entries from `overrides` onto a shallow copy of `base`. */
export function mergeRoomOptions(
  base: RoomOptionValues,
  overrides?: RoomOptionValues,
): RoomOptionValues {
  const merged: RoomOptionValues = { ...base };
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }
  }
  return merged;
}

/** Maps RuleSet validation errors to HTTP 422 `INVALID_OPTIONS` field details. */
export function toOptionErrorDetails(errors: readonly RuleValidationError[]): ErrorDetail[] {
  return errors.map((err) => {
    const rawKey = err.path.startsWith('/options/')
      ? err.path.slice('/options/'.length)
      : err.path.replace(/^\//, '');
    return {
      key: rawKey.length > 0 ? rawKey : 'options',
      reason: err.message.length > 0 ? err.message : 'Invalid option',
    };
  });
}

/**
 * Looks up an active mode and its currently published version.
 * Returns `null` when the mode is missing, archived, or lacks a published version.
 */
export async function findActivePublishedMode(
  modeRepository: ModeRepository,
  modeId: ModeId,
): Promise<{ mode: ModeRecord; version: ModeVersionRecord } | null> {
  const mode = await modeRepository.getMode(modeId);
  if (!mode || mode.status !== 'active' || mode.publishedVersion === null) {
    return null;
  }
  const version = await modeRepository.getPublishedVersion(modeId, mode.publishedVersion);
  if (!version || version.status !== 'published') {
    return null;
  }
  return { mode, version };
}

/**
 * Loads `modeName`, `optionsSchema`, and effective `rulesSummary` for a `RoomRecord`
 * from its pinned `(modeId, modeVersion)` and applied `options`.
 */
export async function loadRoomModeContext(
  modeRepository: ModeRepository,
  room: RoomRecord,
): Promise<RoomSnapshotModeContext | undefined> {
  if (!room.modeId || room.modeVersion === null) {
    return undefined;
  }

  const [version, mode] = await Promise.all([
    modeRepository.getPublishedVersion(room.modeId, room.modeVersion),
    modeRepository.getMode(room.modeId),
  ]);
  if (!version || version.status !== 'published') {
    return undefined;
  }

  const applied = applyOptions(version.ruleSet, room.options ?? {});
  const effectiveRuleSet = applied.ok ? applied.ruleSet : version.ruleSet;

  return {
    modeName: mode?.name ?? version.ruleSet.display.name ?? room.modeId,
    optionsSchema: version.optionsSchema,
    rulesSummary: buildEffectiveRulesSummary(version.rulesSummary, effectiveRuleSet),
  };
}

/**
 * Derives the legacy `GameConfig` bridge stored on `RoomRecord.config`
 * from an effective v2 `RuleSet` until GS4 migrates `GameSessionService`.
 */
export function deriveLegacyGameConfig(
  effectiveRuleSet: RuleSet,
  teamMode: TeamMode,
  aids: AidsConfig,
): GameConfig {
  const drawEnabled = effectiveRuleSet.deal.drawEnabled;
  const handSize = drawEnabled
    ? effectiveRuleSet.deal.handSize.drawOn
    : effectiveRuleSet.deal.handSize.drawOff;
  return {
    ...DEFAULT_GAME_CONFIG,
    teamMode,
    targetPoints: effectiveRuleSet.match.targetPoints as TargetPoints,
    handSize: handSize as HandSize,
    drawEnabled,
    aids: structuredClone(aids),
  };
}

/**
 * Builds the effective human-readable rules summary from the version's base summary
 * and the applied `RuleSet` option overrides (without exposing RuleSet JSON or binds).
 */
export function buildEffectiveRulesSummary(
  baseSummary: readonly string[],
  effectiveRuleSet: RuleSet,
): string[] {
  const handSize = effectiveRuleSet.deal.drawEnabled
    ? effectiveRuleSet.deal.handSize.drawOn
    : effectiveRuleSet.deal.handSize.drawOff;
  const effectiveLines = [
    `Meta da partida: ${effectiveRuleSet.match.targetPoints} pontos.`,
    effectiveRuleSet.deal.drawEnabled
      ? `Compra no monte ativada (${handSize} pedras por mão).`
      : `Sem compra no monte (${handSize} pedras por mão).`,
    effectiveRuleSet.spinner.enabled
      ? `Bucho ativado (até ${effectiveRuleSet.spinner.arms} pontas).`
      : 'Tabuleiro linear sem bucho (2 pontas).',
  ];

  const merged = [...baseSummary];
  for (const line of effectiveLines) {
    if (!merged.includes(line)) {
      merged.push(line);
    }
  }
  return merged;
}

/** Validates player count, team mode, hand size, and boneyard against an effective `RuleSet`. */
export function validateRoomStartRules(
  effectiveRuleSet: RuleSet,
  teamMode: TeamMode,
  playerCount: number,
): { code: WsErrorCode; message: string } | null {
  const { min, max, teamModes } = effectiveRuleSet.players;
  if (!Number.isInteger(playerCount) || playerCount < min || playerCount > max) {
    return {
      code: RULE_ERROR_CODES.PLAYERS_OUT_OF_RANGE,
      message: `Player count must be an integer between ${min} and ${max}.`,
    };
  }

  if (!teamModes.includes(teamMode)) {
    return {
      code: WS_ERROR_CODES.INVALID_OPTIONS,
      message: `Team mode "${teamMode}" is not supported by this mode.`,
    };
  }

  if (teamMode === 'pairs' && playerCount !== 4) {
    return {
      code: RULE_ERROR_CODES.PAIRS_REQUIRES_4_PLAYERS,
      message: 'Pairs mode requires exactly 4 players.',
    };
  }

  const handSize = effectiveRuleSet.deal.drawEnabled
    ? effectiveRuleSet.deal.handSize.drawOn
    : effectiveRuleSet.deal.handSize.drawOff;
  const dealtPieces = playerCount * handSize;
  if (dealtPieces > TOTAL_PIECES) {
    return {
      code: RULE_ERROR_CODES.HAND_TOO_BIG,
      message: `Total dealt pieces (${dealtPieces}) exceeds deck size (${TOTAL_PIECES}).`,
    };
  }

  if (effectiveRuleSet.deal.drawEnabled && TOTAL_PIECES - dealtPieces < MIN_BONEYARD_WITH_DRAW) {
    return {
      code: RULE_ERROR_CODES.BONEYARD_TOO_SMALL,
      message: `Drawing requires at least ${MIN_BONEYARD_WITH_DRAW} pieces in the boneyard.`,
    };
  }

  return null;
}

/** Picks the lowest-seat connected player, falling back to the lowest-seat player. */
export function pickNextHost(players: readonly PlayerRecord[]): PlayerRecord | undefined {
  const sorted = [...players].sort((a, b) => a.seat - b.seat);
  return sorted.find((player) => player.connected) ?? sorted[0];
}

/** Builds a public v2 `RoomMessage` snapshot sorted by seat without any secrets, RuleSet, or binds. */
export function buildRoomSnapshot(
  room: RoomRecord,
  players: readonly PlayerRecord[],
  modeContext?: RoomSnapshotModeContext,
): RoomMessage {
  const sortedPlayers = [...players].sort((a, b) => a.seat - b.seat);
  const roomPlayers: RoomPlayer[] = sortedPlayers.map((player) => ({
    seat: player.seat,
    nickname: player.nickname,
    connected: player.connected,
    team: teamForSeat(room.config.teamMode, player.seat),
  }));

  const modeId = (room.modeId ?? 'cinco-pontos-mvp') as ModeId;
  const modeName = modeContext?.modeName ?? modeId;

  return {
    v: PROTOCOL_VERSION,
    t: 'room',
    code: room.code,
    status: room.status,
    hostSeat: room.hostSeat,
    config: {
      modeId,
      modeName,
      modeVersion: room.modeVersion ?? 1,
      options: structuredClone(room.options ?? {}),
      teamMode: room.config.teamMode,
      aids: structuredClone(room.config.aids),
    },
    optionsSchema: structuredClone([...(modeContext?.optionsSchema ?? [])]),
    rulesSummary: [...(modeContext?.rulesSummary ?? [])],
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
