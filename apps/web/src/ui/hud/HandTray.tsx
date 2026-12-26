import type { GameEvent, PieceId, PlayerView, Side } from '@domino/rules';
import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import { DominoTile, parsePieceNumbers } from '../components/DominoTile';

export interface HandTrayProps {
  game: PlayerView;
  lastEvents: readonly GameEvent[];
  selectedPiece: PieceId | null;
  onSelectPiece: (pieceId: PieceId | null) => void;
  onPlayPiece: (pieceId: PieceId, side: Side) => void;
  onDraw: () => void;
  onPass: () => void;
  disabled?: boolean;
}

/**
 * C10 — Mobile-first interactive hand tray:
 * - Renders `myHand` domino tiles (>= 44px touch targets, wraps cleanly)
 * - Highlights `aids.playable`, `aids.scoringMoves`, and `aids.suggested` strictly from server aids
 * - Tap selects; second tap plays when 1 side is known/empty, or shows Left/Right buttons
 * - Shows Comprar / Passar strictly when `canDraw` / `canPass` are true
 * - Displays floating "+5/+10/+15" score toast on `'scored'` events
 */
export function HandTray({
  game,
  lastEvents,
  selectedPiece,
  onSelectPiece,
  onPlayPiece,
  onDraw,
  onPass,
  disabled = false,
}: HandTrayProps): JSX.Element {
  const [scoreToast, setScoreToast] = useState<number | null>(null);

  useEffect(() => {
    const scored = lastEvents.find(
      (ev): ev is Extract<GameEvent, { type: 'scored' }> =>
        ev.type === 'scored' && ev.points > 0,
    );
    if (!scored) return;
    setScoreToast(scored.points);
    const id = window.setTimeout(() => {
      setScoreToast(null);
    }, 1800);
    return () => {
      window.clearTimeout(id);
    };
  }, [lastEvents]);

  const isPlaying = game.phase === 'playing';
  const isMyTurn = isPlaying && game.turnSeat === game.mySeat && !disabled;

  const playableMap =
    game.aids.playable !== undefined
      ? new Map(game.aids.playable.map((entry) => [entry.pieceId, entry.sides]))
      : null;

  const scoringMoves = game.aids.scoringMoves ?? [];
  const suggestedMove = game.aids.suggested;

  const selectedSides: Side[] | null = selectedPiece
    ? game.board.chain.length === 0
      ? ['left']
      : playableMap
        ? (playableMap.get(selectedPiece) ?? [])
        : ['left', 'right']
    : null;

  const getScoringFor = (pieceId: PieceId, side?: Side): number | null => {
    if (!game.aids.scoringMoves) return null;
    const matches = scoringMoves.filter(
      (m) => m.pieceId === pieceId && (side === undefined || m.side === side),
    );
    if (matches.length === 0) return null;
    return Math.max(...matches.map((m) => m.points));
  };

  const handleTileTap = (pieceId: PieceId): void => {
    if (!isMyTurn) return;

    if (selectedPiece !== pieceId) {
      onSelectPiece(pieceId);
      return;
    }

    if (game.board.chain.length === 0) {
      onPlayPiece(pieceId, 'left');
      return;
    }

    if (playableMap) {
      const sides = playableMap.get(pieceId) ?? [];
      if (sides.length === 1 && sides[0]) {
        onPlayPiece(pieceId, sides[0]);
        return;
      }
    }

    onSelectPiece(null);
  };

  const singlePlaySide: Side | null =
    selectedPiece && selectedSides && selectedSides.length === 1
      ? (selectedSides[0] ?? null)
      : null;

  const showTwoSideButtons =
    isMyTurn &&
    selectedPiece !== null &&
    selectedSides !== null &&
    selectedSides.length === 2;

  const showSingleConfirmButton =
    isMyTurn &&
    selectedPiece !== null &&
    singlePlaySide !== null;

  const leftScore = selectedPiece ? getScoringFor(selectedPiece, 'left') : null;
  const rightScore = selectedPiece ? getScoringFor(selectedPiece, 'right') : null;
  const singleScore =
    selectedPiece && singlePlaySide ? getScoringFor(selectedPiece, singlePlaySide) : null;

  return (
    <section class="game-hand-tray no-select" aria-label={PT_BR.game.handTitle}>
      {scoreToast !== null ? (
        <div class="score-toast" role="status" aria-live="polite" data-testid="score-toast">
          +{scoreToast}
        </div>
      ) : null}

      {(showSingleConfirmButton || showTwoSideButtons || (isMyTurn && game.canDraw) || (isMyTurn && game.canPass)) ? (
        <div class="hand-actions-bar">
          {showSingleConfirmButton && selectedPiece && singlePlaySide ? (
            <button
              type="button"
              class="app-btn app-btn--primary touch-target hand-action-btn"
              onClick={() => onPlayPiece(selectedPiece, singlePlaySide)}
            >
              <span>{PT_BR.game.playAction}</span>
              {singleScore !== null ? (
                <span class="hand-btn-score-badge">+{singleScore}</span>
              ) : null}
              {suggestedMove?.pieceId === selectedPiece &&
              suggestedMove.side === singlePlaySide ? (
                <span class="hand-btn-suggested-tag">★ {PT_BR.game.suggestedLabel}</span>
              ) : null}
            </button>
          ) : null}

          {showTwoSideButtons && selectedPiece ? (
            <>
              <button
                type="button"
                class={`app-btn app-btn--primary touch-target hand-action-btn${
                  suggestedMove?.pieceId === selectedPiece && suggestedMove.side === 'left'
                    ? ' hand-action-btn--suggested'
                    : ''
                }`}
                aria-label={PT_BR.game.playLeftAria}
                onClick={() => onPlayPiece(selectedPiece, 'left')}
              >
                <span>{PT_BR.game.playLeftAction}</span>
                {leftScore !== null ? (
                  <span class="hand-btn-score-badge">+{leftScore}</span>
                ) : null}
                {suggestedMove?.pieceId === selectedPiece && suggestedMove.side === 'left' ? (
                  <span class="hand-btn-suggested-tag">★</span>
                ) : null}
              </button>

              <button
                type="button"
                class={`app-btn app-btn--primary touch-target hand-action-btn${
                  suggestedMove?.pieceId === selectedPiece && suggestedMove.side === 'right'
                    ? ' hand-action-btn--suggested'
                    : ''
                }`}
                aria-label={PT_BR.game.playRightAria}
                onClick={() => onPlayPiece(selectedPiece, 'right')}
              >
                <span>{PT_BR.game.playRightAction}</span>
                {rightScore !== null ? (
                  <span class="hand-btn-score-badge">+{rightScore}</span>
                ) : null}
                {suggestedMove?.pieceId === selectedPiece && suggestedMove.side === 'right' ? (
                  <span class="hand-btn-suggested-tag">★</span>
                ) : null}
              </button>
            </>
          ) : null}

          {isMyTurn && game.canDraw ? (
            <button
              type="button"
              class="app-btn touch-target hand-action-btn hand-draw-btn"
              onClick={onDraw}
            >
              {PT_BR.game.drawAction}
            </button>
          ) : null}

          {isMyTurn && game.canPass ? (
            <button
              type="button"
              class="app-btn touch-target hand-action-btn hand-pass-btn"
              onClick={onPass}
            >
              {PT_BR.game.passAction}
            </button>
          ) : null}
        </div>
      ) : null}

      <div class="hand-tiles-row" role="group" aria-label={PT_BR.game.handTitle}>
        {game.myHand.length === 0 ? (
          <span class="hand-empty-label">{PT_BR.game.handEmpty}</span>
        ) : (
          game.myHand.map((pieceId) => {
            const [a, b] = parsePieceNumbers(pieceId);
            const isSelected = selectedPiece === pieceId;
            const playableSides = playableMap?.get(pieceId);
            const isPlayableAid = Boolean(playableSides && playableSides.length > 0);
            const bestScore = getScoringFor(pieceId);
            const isSuggested = suggestedMove?.pieceId === pieceId;

            const ariaParts = [formatMessage(PT_BR.game.pieceAria, { a, b })];
            if (isPlayableAid) ariaParts.push('jogável');
            if (bestScore !== null) ariaParts.push(`+${bestScore} pontos`);
            if (isSuggested) ariaParts.push(PT_BR.game.suggestedLabel);

            return (
              <button
                key={pieceId}
                type="button"
                class={`domino-tile-btn touch-target${
                  isPlayableAid ? ' domino-tile-btn--playable' : ''
                }${isSelected ? ' domino-tile-btn--selected' : ''}${
                  isSuggested ? ' domino-tile-btn--suggested' : ''
                }`}
                aria-pressed={isSelected ? 'true' : 'false'}
                aria-label={ariaParts.join(', ')}
                disabled={!isMyTurn}
                data-piece-id={pieceId}
                onClick={() => handleTileTap(pieceId)}
              >
                {isPlayableAid ? (
                  <span class="domino-playable-marker" aria-hidden="true">
                    ●
                  </span>
                ) : null}
                {bestScore !== null ? (
                  <span class="domino-score-badge" data-aid="scoringMoves">
                    +{bestScore}
                  </span>
                ) : null}
                {isSuggested ? (
                  <span class="domino-suggested-badge" data-aid="suggested">
                    ★ {PT_BR.game.suggestedLabel}
                  </span>
                ) : null}
                <DominoTile pieceId={pieceId} />
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
