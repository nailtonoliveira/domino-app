import type { PlayerView, Seat } from '@domino/protocol';
import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { RoomSnapshot } from '../../net/types';
import { DominoTile } from '../components/DominoTile';
import { resolveScoreLabel, resolveSeatName, resolveSideLabel } from '../hud/gameHelpers';

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export interface RoundEndModalProps {
  game: PlayerView;
  room: RoomSnapshot | null;
  roundScoredTotals?: Readonly<Record<number, number>>;
  onNextRound: () => void;
  disabled?: boolean;
}

/**
 * C12 + GW6 — Round-over overlay showing outcome (Batida/Trancada/Empate),
 * winner(s), points awarded, per-side breakdown (Jogadas × Bônus × Sobra),
 * explicit `bonusTotals` summary, revealed hands with pip totals, scoreboard,
 * and "Próxima rodada" action.
 */
export function RoundEndModal({
  game,
  room,
  roundScoredTotals = {},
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

  const isPairsMode =
    room?.config.teamMode === 'pairs' || game.scores.some((s) => s.seats.length > 1);

  const breakdownRows = game.scores.map((score) => {
    const sideKey = isPairsMode ? (score.seats.includes(0) ? 0 : 1) : (score.seats[0] ?? 0);
    const playsPoints = roundScoredTotals[sideKey] ?? 0;
    const bonusPoints = result.bonusTotals?.[sideKey] ?? 0;
    const leftoverPoints = score.seats.some((s) => result.winnerSeats.includes(s))
      ? result.pointsAwarded
      : 0;
    return {
      key: score.key,
      sideKey,
      label: resolveScoreLabel(score, room),
      playsPoints,
      bonusPoints,
      leftoverPoints,
      roundTotal: playsPoints + bonusPoints + leftoverPoints,
    };
  });

  const bonusEntries = Object.entries(result.bonusTotals ?? {})
    .map(([key, points]) => ({ sideKey: Number(key), points }))
    .filter((entry) => Number.isFinite(entry.sideKey) && entry.points > 0)
    .sort((a, b) => a.sideKey - b.sideKey);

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

        <div class="game-modal-section" data-testid="round-breakdown">
          <h3 class="game-modal-section-title">{PT_BR.game.roundBreakdownTitle}</h3>
          <ul class="round-breakdown-list">
            {breakdownRows.map((row) => (
              <li
                key={row.key}
                class="round-breakdown-row"
                data-side-key={row.sideKey}
              >
                <div class="round-breakdown-head">
                  <span>{row.label}</span>
                  <strong>
                    {formatMessage(PT_BR.game.pointsAwarded, { points: row.roundTotal })}
                  </strong>
                </div>
                <div class="round-breakdown-metrics">
                  <span data-metric="plays">
                    {PT_BR.game.breakdownPlaysLabel}: <strong>{row.playsPoints}</strong>
                  </span>
                  <span data-metric="bonus">
                    {PT_BR.game.breakdownBonusLabel}: <strong>{row.bonusPoints}</strong>
                  </span>
                  <span data-metric="leftover">
                    {PT_BR.game.breakdownLeftoverLabel}: <strong>{row.leftoverPoints}</strong>
                  </span>
                  <span data-metric="total">
                    {PT_BR.game.breakdownTotalLabel}: <strong>{row.roundTotal}</strong>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div class="game-modal-section" data-testid="round-bonus-totals">
          <h3 class="game-modal-section-title">{PT_BR.game.bonusTotalsTitle}</h3>
          {bonusEntries.length > 0 ? (
            <ul class="modal-scoreboard">
              {bonusEntries.map((entry) => (
                <li
                  key={entry.sideKey}
                  class="modal-score-row"
                  data-bonus-side={entry.sideKey}
                >
                  <span>{resolveSideLabel(entry.sideKey, isPairsMode, room)}</span>
                  <strong>
                    {formatMessage(PT_BR.game.pointsAwarded, { points: entry.points })}
                  </strong>
                </li>
              ))}
            </ul>
          ) : (
            <p class="ui-subtitle" data-testid="round-bonus-empty">
              {PT_BR.game.noBonusInRound}
            </p>
          )}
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
