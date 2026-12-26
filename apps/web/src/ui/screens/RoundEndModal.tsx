import type { PlayerView, Seat } from '@domino/protocol';
import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { RoomSnapshot } from '../../net/types';
import { DominoTile } from '../components/DominoTile';
import { resolveScoreLabel, resolveSeatName } from '../hud/gameHelpers';

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export interface RoundEndModalProps {
  game: PlayerView;
  room: RoomSnapshot | null;
  onNextRound: () => void;
  disabled?: boolean;
}

/**
 * C12 — Round-over overlay showing outcome (Batida/Trancada/Empate),
 * winner(s), points awarded, revealed hands with pip totals, scoreboard,
 * and "Próxima rodada" action.
 */
export function RoundEndModal({
  game,
  room,
  onNextRound,
  disabled = false,
}: RoundEndModalProps): JSX.Element | null {
  const titleId = useId();
  if (game.phase !== 'round-over' || !game.lastResult) {
    return null;
  }

  const result = game.lastResult;
  const outcomeTitle =
    result.kind === 'domino'
      ? PT_BR.game.roundEndDomino
      : result.kind === 'blocked'
        ? PT_BR.game.roundEndBlocked
        : PT_BR.game.roundEndBlockedTie;

  const winnerNames = result.winnerSeats.map((s) => resolveSeatName(s, room));
  const winnerLine =
    winnerNames.length > 0
      ? formatMessage(
          result.kind === 'blocked-tie'
            ? PT_BR.game.tieWinnerLabel
            : PT_BR.game.winnerLabel,
          { names: winnerNames.join(', ') },
        )
      : PT_BR.game.roundEndBlockedTie;

  const finalHands = game.finalHands;
  const revealedSeats = finalHands
    ? SEATS.filter((seat) => finalHands[seat] !== undefined)
    : [];

  return (
    <div class="game-modal-backdrop">
      <section
        class="game-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div class="game-modal-header">
          <span class="ui-badge">
            {formatMessage(PT_BR.game.roundLabel, { round: game.round })}
          </span>
          <h2 id={titleId} class="game-modal-title">
            {PT_BR.game.roundOverTitle} — {outcomeTitle}
          </h2>
          <p class="game-modal-subtitle">
            {winnerLine} ·{' '}
            <strong>
              {formatMessage(PT_BR.game.pointsAwarded, {
                points: result.pointsAwarded,
              })}
            </strong>
          </p>
        </div>

        {revealedSeats.length > 0 && finalHands ? (
          <div class="game-modal-section">
            <h3 class="game-modal-section-title">{PT_BR.game.finalHandsTitle}</h3>
            <ul class="revealed-hands-list">
              {revealedSeats.map((seat) => {
                const hand = finalHands[seat] ?? [];
                const total = result.handTotals[seat] ?? 0;
                const isWinner = result.winnerSeats.includes(seat);
                return (
                  <li
                    key={seat}
                    class={`revealed-hand-row${
                      isWinner ? ' revealed-hand-row--winner' : ''
                    }`}
                  >
                    <div class="revealed-hand-head">
                      <span>{resolveSeatName(seat, room)}</span>
                      <strong>
                        {formatMessage(PT_BR.game.handPipTotal, { points: total })}
                      </strong>
                    </div>
                    <div class="revealed-hand-tiles">
                      {hand.length === 0 ? (
                        <span class="ui-subtitle">{PT_BR.game.handEmpty}</span>
                      ) : (
                        hand.map((pieceId) => (
                          <DominoTile
                            key={pieceId}
                            pieceId={pieceId}
                            compact
                            ariaHidden={false}
                          />
                        ))
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        <div class="game-modal-section">
          <h3 class="game-modal-section-title">
            {PT_BR.game.scoreLabel} ({formatMessage(PT_BR.game.targetLabel, { target: game.targetPoints })})
          </h3>
          <ul class="modal-scoreboard">
            {game.scores.map((score) => (
              <li key={score.key} class="modal-score-row">
                <span>{resolveScoreLabel(score, room)}</span>
                <strong>{score.points}</strong>
              </li>
            ))}
          </ul>
        </div>

        <div class="game-modal-actions">
          <button
            type="button"
            class="app-btn app-btn--primary touch-target"
            disabled={disabled}
            onClick={onNextRound}
          >
            {PT_BR.game.nextRound}
          </button>
        </div>
      </section>
    </div>
  );
}
