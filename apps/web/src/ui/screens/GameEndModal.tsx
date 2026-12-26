import type { GameEvent, PlayerView, Seat } from '@domino/protocol';
import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { RoomSnapshot } from '../../net/types';
import { resolveScoreLabel, resolveSeatName } from '../hud/gameHelpers';

export interface GameEndModalProps {
  game: PlayerView;
  room: RoomSnapshot | null;
  lastEvents: readonly GameEvent[];
  isHost: boolean;
  onRematch: () => void;
  onLeaveRoom: () => void;
  disabled?: boolean;
}

/**
 * C12 — Match-over overlay showing winner(s), end reason (target vs abandoned),
 * final scoreboard, host-only "Jogar de novo" rematch button, and "Sair da sala".
 */
export function GameEndModal({
  game,
  room,
  lastEvents,
  isHost,
  onRematch,
  onLeaveRoom,
  disabled = false,
}: GameEndModalProps): JSX.Element | null {
  const titleId = useId();
  if (game.phase !== 'game-over') {
    return null;
  }

  const endedEvent = lastEvents.find(
    (ev): ev is Extract<GameEvent, { type: 'game-ended' }> => ev.type === 'game-ended',
  );

  const reason: 'target' | 'abandoned' =
    endedEvent?.reason ??
    (game.scores.some((s) => s.points >= game.targetPoints) ? 'target' : 'abandoned');

  const finalScores = endedEvent?.finalScores ?? game.scores;

  let winnerSeats: Seat[] = endedEvent?.winners ? [...endedEvent.winners] : [];
  if (winnerSeats.length === 0 && reason === 'target' && finalScores.length > 0) {
    const topPoints = Math.max(...finalScores.map((s) => s.points));
    winnerSeats = finalScores
      .filter((s) => s.points === topPoints)
      .flatMap((s) => s.seats);
  }

  const winnerNames = winnerSeats.map((s) => resolveSeatName(s, room));
  const sortedScores = [...finalScores].sort((a, b) => b.points - a.points);

  return (
    <div class="game-modal-backdrop">
      <section
        class="game-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div class="game-modal-header">
          <h2 id={titleId} class="game-modal-title">
            {PT_BR.game.gameOverTitle}
          </h2>
          <p class="game-modal-subtitle">
            {reason === 'target'
              ? PT_BR.game.endedByTarget
              : PT_BR.game.endedByAbandon}
          </p>
          <p class="game-modal-winner">
            {winnerNames.length > 0
              ? formatMessage(PT_BR.game.winnerLabel, {
                  names: winnerNames.join(', '),
                })
              : PT_BR.game.noWinnerAbandon}
          </p>
        </div>

        <div class="game-modal-section">
          <h3 class="game-modal-section-title">
            {PT_BR.game.scoreLabel} ({formatMessage(PT_BR.game.targetLabel, { target: game.targetPoints })})
          </h3>
          <ul class="modal-scoreboard">
            {sortedScores.map((score, idx) => (
              <li
                key={score.key}
                class={`modal-score-row${
                  idx === 0 && winnerNames.length > 0 ? ' modal-score-row--top' : ''
                }`}
              >
                <span>{resolveScoreLabel(score, room)}</span>
                <strong>{score.points}</strong>
              </li>
            ))}
          </ul>
        </div>

        <div class="game-modal-actions">
          {isHost ? (
            <button
              type="button"
              class="app-btn app-btn--primary touch-target"
              disabled={disabled}
              onClick={onRematch}
            >
              {PT_BR.game.rematch}
            </button>
          ) : (
            <span class="ui-subtitle">{PT_BR.game.waitingHostRematch}</span>
          )}

          <button
            type="button"
            class="app-btn touch-target"
            onClick={onLeaveRoom}
          >
            {PT_BR.common.leave}
          </button>
        </div>
      </section>
    </div>
  );
}
