import type { Arm, GameEvent, PieceId, PlayerView } from '@domino/protocol';
import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import { DominoTile, parsePieceNumbers } from '../components/DominoTile';

const ALL_ARMS: readonly Arm[] = ['left', 'right', 'up', 'down'];

export interface HandTrayProps {
  game: PlayerView;
  lastEvents: readonly GameEvent[];
  selectedPiece: PieceId | null;
  onSelectPiece: (pieceId: PieceId | null) => void;
  onPlayPiece: (pieceId: PieceId, arm: Arm) => void;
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
      ? new Map(game.aids.playable.map((entry) => [entry.pieceId, entry.arms]))
      : null;

  const scoringMoves = game.aids.scoringMoves ?? [];
  const suggestedMove = game.aids.suggested;
  const isEmptyBoard = game.board.center === null;

  const lockedArms = game.board.lockedArms;

  const selectedArms: Arm[] | null = selectedPiece
    ? isEmptyBoard
      ? ['left']
      : playableMap
        ? ALL_ARMS.filter(
            (arm) =>
              (playableMap.get(selectedPiece) ?? []).includes(arm) &&
              !lockedArms.includes(arm),
          )
        : game.board.openEnds.length > 0
          ? ALL_ARMS.filter(
              (arm) =>
                game.board.openEnds.some((end) => end.arm === arm) &&
                !lockedArms.includes(arm),
            )
          : ALL_ARMS.filter((arm) => !lockedArms.includes(arm))
    : null;

  const getScoringFor = (pieceId: PieceId, arm?: Arm): number | null => {
    if (!game.aids.scoringMoves) return null;
    const matches = scoringMoves.filter(
      (m) => m.pieceId === pieceId && (arm === undefined || m.arm === arm),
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

    if (isEmptyBoard) {
      onPlayPiece(pieceId, 'left');
      return;
    }

    if (selectedArms && selectedArms.length === 1 && selectedArms[0]) {
      onPlayPiece(pieceId, selectedArms[0]);
      return;
    }

    onSelectPiece(null);
  };

  const singlePlayArm: Arm | null =
    selectedPiece && selectedArms && selectedArms.length === 1
      ? (selectedArms[0] ?? null)
      : null;

  const showMultiArmButtons =
    isMyTurn &&
    selectedPiece !== null &&
    selectedArms !== null &&
    selectedArms.length >= 2;

  const visibleMultiArms: Arm[] =
    showMultiArmButtons && selectedArms !== null
      ? ALL_ARMS.filter((arm) => selectedArms.includes(arm) || lockedArms.includes(arm))
      : [];

  const showSingleConfirmButton =
    isMyTurn &&
    selectedPiece !== null &&
    singlePlayArm !== null;

  const singleScore =
    selectedPiece && singlePlayArm ? getScoringFor(selectedPiece, singlePlayArm) : null;

  const armLabelFor = (arm: Arm): { text: string; aria: string } => {
    switch (arm) {
      case 'left':
        return { text: PT_BR.game.playLeftAction, aria: PT_BR.game.playLeftAria };
      case 'right':
        return { text: PT_BR.game.playRightAction, aria: PT_BR.game.playRightAria };
      case 'up':
        return { text: PT_BR.game.playUpAction, aria: PT_BR.game.playUpAria };
      case 'down':
        return { text: PT_BR.game.playDownAction, aria: PT_BR.game.playDownAria };
    }
  };

  return (
    <section class="game-hand-tray no-select" aria-label={PT_BR.game.handTitle}>
      {scoreToast !== null ? (
        <div class="score-toast" role="status" aria-live="polite" data-testid="score-toast">
          +{scoreToast}
        </div>
      ) : null}

      {(showSingleConfirmButton || showMultiArmButtons || (isMyTurn && game.canDraw) || (isMyTurn && game.canPass)) ? (
        <div class="hand-actions-bar">
          {showSingleConfirmButton && selectedPiece && singlePlayArm ? (
            <button
              type="button"
              class="app-btn app-btn--primary touch-target hand-action-btn"
              onClick={() => onPlayPiece(selectedPiece, singlePlayArm)}
            >
              <span>{PT_BR.game.playAction}</span>
              {singleScore !== null ? (
                <span class="hand-btn-score-badge">+{singleScore}</span>
              ) : null}
              {suggestedMove?.pieceId === selectedPiece &&
              suggestedMove.arm === singlePlayArm ? (
                <span class="hand-btn-suggested-tag">★ {PT_BR.game.suggestedLabel}</span>
              ) : null}
            </button>
          ) : null}

          {showMultiArmButtons && selectedPiece && selectedArms ? (
            <>
              {visibleMultiArms.map((arm) => {
                const isLocked = lockedArms.includes(arm);
                const armScore = isLocked ? null : getScoringFor(selectedPiece, arm);
                const isSuggestedArm =
                  !isLocked &&
                  suggestedMove?.pieceId === selectedPiece &&
                  suggestedMove.arm === arm;
                const { text, aria } = armLabelFor(arm);
                const resolvedAria = isLocked
                  ? formatMessage(PT_BR.game.armLockedAria, { action: aria })
                  : aria;

                return (
                  <button
                    key={arm}
                    type="button"
                    class={`app-btn ${
                      isLocked ? 'hand-action-btn--locked' : 'app-btn--primary'
                    } touch-target hand-action-btn hand-arm-btn${
                      isSuggestedArm ? ' hand-action-btn--suggested' : ''
                    }`}
                    aria-label={resolvedAria}
                    aria-disabled={isLocked ? 'true' : undefined}
                    disabled={isLocked}
                    data-arm={arm}
                    data-locked={isLocked ? 'true' : undefined}
                    onClick={() => {
                      if (!isLocked) {
                        onPlayPiece(selectedPiece, arm);
                      }
                    }}
                  >
                    <span>{text}</span>
                    {isLocked ? (
                      <span class="hand-btn-locked-tag">({PT_BR.game.armLockedTag})</span>
                    ) : null}
                    {armScore !== null ? (
                      <span class="hand-btn-score-badge">+{armScore}</span>
                    ) : null}
                    {isSuggestedArm ? (
                      <span class="hand-btn-suggested-tag">★</span>
                    ) : null}
                  </button>
                );
              })}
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
