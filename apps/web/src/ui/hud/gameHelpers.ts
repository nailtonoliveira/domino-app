import type { Score, Seat } from '@domino/protocol';
import { PT_BR } from '../../i18n/pt-BR';
import type { RoomSnapshot } from '../../net/types';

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

export function formatCountdown(graceEndsAt: number | undefined, nowMs: number): string {
  if (graceEndsAt === undefined) {
    return '0:00';
  }
  const remainingSec = Math.max(0, Math.ceil((graceEndsAt - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
