import type { BonusEvent, BonusKind, Score, Seat } from '@domino/protocol';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { RoomSnapshot } from '../../net/types';

const BONUS_KIND_TEMPLATES: Record<BonusKind, string> = {
  pass: PT_BR.game.bonusPassLabel,
  'all-others-pass': PT_BR.game.bonusAllOthersPassLabel,
  'win-with-double': PT_BR.game.bonusWinWithDoubleLabel,
};

export function resolveSeatName(seat: Seat, room: RoomSnapshot | null): string {
  const player = room?.players.find((p) => p.seat === seat);
  return player?.nickname ?? `Jogador ${seat + 1}`;
}

export function resolveScoreLabel(score: Score, room: RoomSnapshot | null): string {
  if (score.seats.length > 1) {
    return score.seats.includes(0) ? PT_BR.game.teamA : PT_BR.game.teamB;
  }
  const soleSeat = score.seats[0];
  if (soleSeat !== undefined) {
    const player = room?.players.find((p) => p.seat === soleSeat);
    if (player) {
      return player.nickname;
    }
  }
  return score.label;
}

/** Resolves a display label for a scoring side index (team in pairs mode, seat otherwise). */
export function resolveSideLabel(
  sideIndex: number,
  isPairsMode: boolean,
  room: RoomSnapshot | null,
): string {
  if (isPairsMode) {
    return sideIndex === 0 ? PT_BR.game.teamA : PT_BR.game.teamB;
  }
  if (sideIndex === 0 || sideIndex === 1 || sideIndex === 2 || sideIndex === 3) {
    return resolveSeatName(sideIndex, room);
  }
  return `Jogador ${sideIndex + 1}`;
}

/** Resolves the beneficiary display name (player or pair) for a bonus event. */
export function resolveBonusRecipient(
  event: Pick<BonusEvent, 'seat' | 'team'>,
  room: RoomSnapshot | null,
): string {
  if (event.team !== null) {
    return event.team === 0 ? PT_BR.game.teamA : PT_BR.game.teamB;
  }
  if (room?.config.teamMode === 'pairs') {
    return event.seat % 2 === 0 ? PT_BR.game.teamA : PT_BR.game.teamB;
  }
  return resolveSeatName(event.seat, room);
}

/** Formats a localized bonus badge label (`+{points} Passe`, etc.). */
export function formatBonusLabel(kind: BonusKind, points: number): string {
  return formatMessage(BONUS_KIND_TEMPLATES[kind], { points });
}

/** Formats a full bonus toast message including recipient and bonus points/reason. */
export function formatBonusToastText(
  event: Pick<BonusEvent, 'seat' | 'team' | 'kind' | 'points'>,
  room: RoomSnapshot | null,
): string {
  return formatMessage(PT_BR.game.bonusToastWithRecipient, {
    recipient: resolveBonusRecipient(event, room),
    label: formatBonusLabel(event.kind, event.points),
  });
}

export function formatCountdown(graceEndsAt: number | undefined, nowMs: number): string {
  if (graceEndsAt === undefined) {
    return '0:00';
  }
  const remainingSec = Math.max(0, Math.ceil((graceEndsAt - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
