import type { BonusKind, PlayerView, Seat } from '@domino/protocol';
import type { JSX } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import type { AppState, PresenceState } from '../../app/store';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { ConnectionState, GameClient, RoomSnapshot } from '../../net/types';
import type { QualityLevel, QualityMode } from '../../scene/quality';
import { ChatPanel } from '../chat/ChatPanel';
import { formatCountdown, resolveScoreLabel, resolveSeatName } from './gameHelpers';

export interface BonusToastItem {
  id: number;
  kind: BonusKind;
  text: string;
}

const QUALITY_OPTIONS: readonly { mode: QualityMode; label: string }[] = [
  { mode: 'auto', label: PT_BR.game.qualityAuto },
  { mode: 'low', label: PT_BR.game.qualityLow },
  { mode: 'medium', label: PT_BR.game.qualityMedium },
  { mode: 'high', label: PT_BR.game.qualityHigh },
];

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export interface GameHudProps {
  game: PlayerView;
  room: RoomSnapshot | null;
  presence: Partial<Record<Seat, PresenceState>>;
  connection: ConnectionState;
  showFps: boolean;
  fps: number | null;
  contextLost: boolean;
  qualityMode: QualityMode;
  qualityLevel: QualityLevel;
  onQualityChange: (mode: QualityMode) => void;
  onRecenterCamera: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onLeaveRoom: () => void;
  bonusToasts?: readonly BonusToastItem[];
  client: GameClient;
  store: StoreApi<AppState>;
}

/**
 * C10 — Top game HUD: scoreboard, turn badge, strictly server-gated aids,
 * disconnect countdown banner, WebGL context-lost banner, FPS debug badge,
 * camera/quality menu, and embedded room chat.
 */
export function GameHud({
  game,
  room,
  presence,
  connection,
  showFps,
  fps,
  contextLost,
  qualityMode,
  qualityLevel,
  onQualityChange,
  onRecenterCamera,
  onZoomIn,
  onZoomOut,
  onLeaveRoom,
  bonusToasts = [],
  client,
  store,
}: GameHudProps): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const [remainingOpen, setRemainingOpen] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const menuId = useId();
  const remainingBarId = useId();

  const disconnectedPlayers = SEATS.flatMap((seat) => {
    const pState = presence[seat];
    const roomPlayer = room?.players.find((p) => p.seat === seat);
    const isDisconnected =
      pState !== undefined ? !pState.connected : roomPlayer ? !roomPlayer.connected : false;
    if (!isDisconnected) return [];
    return [
      {
        seat,
        name: resolveSeatName(seat, room),
        graceEndsAt: pState?.graceEndsAt,
      },
    ];
  });

  const hasCountdown = disconnectedPlayers.some((p) => p.graceEndsAt !== undefined);

  useEffect(() => {
    if (!hasCountdown) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [hasCountdown]);

  const isMyTurn = game.phase === 'playing' && game.turnSeat === game.mySeat;
  const turnName =
    game.turnSeat !== null ? resolveSeatName(game.turnSeat, room) : null;

  const hasEndsAid = 'endsSum' in game.aids && game.aids.endsSum !== undefined;
  const openEndValues = game.board.openEnds.map((end) => end.value);
  const endsSum = game.aids.endsSum ?? 0;
  const isMultipleOfFive = openEndValues.length > 0 && endsSum > 0 && endsSum % 5 === 0;

  const hasBoneyardAid =
    'boneyardCount' in game.aids && game.aids.boneyardCount !== undefined;
  const hasHandCountsAid =
    'handCounts' in game.aids && game.aids.handCounts !== undefined;
  const hasRemainingAid =
    'remainingByNumber' in game.aids && game.aids.remainingByNumber !== undefined;

  const opponentSeats = hasHandCountsAid
    ? SEATS.filter(
        (seat) =>
          seat !== game.mySeat &&
          game.aids.handCounts?.[seat] !== undefined,
      )
    : [];

  return (
    <header class="game-hud" aria-label={PT_BR.game.screenTitle}>
      <div class="hud-top-bar">
        <div class="hud-scoreboard" aria-label={PT_BR.game.scoreLabel}>
          <span class="hud-meta-pill">
            {formatMessage(PT_BR.game.roundLabel, { round: game.round })} ·{' '}
            {formatMessage(PT_BR.game.targetLabel, { target: game.targetPoints })}
          </span>
          <div class="hud-scores-list">
            {game.scores.map((score) => {
              const isMine = score.seats.includes(game.mySeat);
              return (
                <span
                  key={score.key}
                  class={`hud-score-item${isMine ? ' hud-score-item--mine' : ''}`}
                >
                  <span class="hud-score-name">{resolveScoreLabel(score, room)}</span>
                  <strong class="hud-score-pts">{score.points}</strong>
                </span>
              );
            })}
          </div>
        </div>

        <div class="hud-right-controls">
          {game.phase === 'playing' && turnName ? (
            <div
              class={`hud-turn-badge${isMyTurn ? ' hud-turn-badge--mine' : ''}`}
              role="status"
              aria-live="polite"
            >
              {isMyTurn
                ? PT_BR.game.yourTurn
                : formatMessage(PT_BR.game.opponentTurn, { name: turnName })}
            </div>
          ) : null}

          {showFps ? (
            <span class="hud-fps-badge" data-testid="fps-badge">
              {formatMessage(PT_BR.game.fpsLabel, { fps: Math.round(fps ?? 0) })}
            </span>
          ) : null}

          <div class="hud-action-buttons">
            <ChatPanel client={client} store={store} />

            <div class="hud-menu-wrap">
              <button
                type="button"
                class="app-btn touch-target hud-menu-btn"
                aria-expanded={menuOpen ? 'true' : 'false'}
                aria-controls={menuId}
                onClick={() => setMenuOpen((prev) => !prev)}
              >
                {PT_BR.game.menuButton}
              </button>

              {menuOpen ? (
                <div
                  id={menuId}
                  class="hud-menu-popover"
                  role="dialog"
                  aria-label={PT_BR.game.menuTitle}
                >
                  <div class="hud-menu-section">
                    <span class="hud-menu-label">
                      {PT_BR.game.qualityLabel} ({qualityLevel})
                    </span>
                    <div class="hud-quality-grid">
                      {QUALITY_OPTIONS.map((opt) => (
                        <button
                          key={opt.mode}
                          type="button"
                          class="config-pill touch-target"
                          aria-pressed={qualityMode === opt.mode ? 'true' : 'false'}
                          onClick={() => onQualityChange(opt.mode)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="hud-menu-section">
                    <div class="hud-camera-controls">
                      <button
                        type="button"
                        class="app-btn touch-target"
                        onClick={() => {
                          onRecenterCamera();
                          setMenuOpen(false);
                        }}
                      >
                        {PT_BR.game.recenterCamera}
                      </button>
                      <button
                        type="button"
                        class="app-btn touch-target"
                        aria-label={PT_BR.game.zoomIn}
                        onClick={onZoomIn}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        class="app-btn touch-target"
                        aria-label={PT_BR.game.zoomOut}
                        onClick={onZoomOut}
                      >
                        −
                      </button>
                    </div>
                  </div>

                  <div class="hud-menu-section">
                    <button
                      type="button"
                      class="app-btn hud-leave-btn touch-target"
                      onClick={() => {
                        setMenuOpen(false);
                        onLeaveRoom();
                      }}
                    >
                      {PT_BR.common.leave}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Server-gated aids bar */}
      {hasEndsAid || hasBoneyardAid || opponentSeats.length > 0 || hasRemainingAid ? (
        <div class="hud-aids-row" aria-label={PT_BR.lobby.aidsTitle}>
          {hasEndsAid ? (
            <div class="hud-aid-pill" data-aid="ends">
              <span class="hud-aid-label">{PT_BR.game.endsLabel}:</span>{' '}
              {openEndValues.length > 0 ? (
                <>
                  <strong>{openEndValues.join(' | ')}</strong>{' '}
                  <span
                    class={`hud-ends-sum${
                      isMultipleOfFive ? ' hud-ends-sum--multi5' : ''
                    }`}
                  >
                    {formatMessage(PT_BR.game.endsSumLabel, { sum: endsSum })}
                    {isMultipleOfFive ? (
                      <span class="hud-multi5-tag" aria-label={PT_BR.game.multipleOfFiveLabel}>
                        {' '}
                        ★ ×5
                      </span>
                    ) : null}
                  </span>
                </>
              ) : (
                <span>{PT_BR.game.endsEmptyLabel}</span>
              )}
            </div>
          ) : null}

          {hasBoneyardAid ? (
            <div class="hud-aid-pill" data-aid="boneyardCount">
              {formatMessage(PT_BR.game.boneyardLabel, {
                count: game.aids.boneyardCount ?? 0,
              })}
            </div>
          ) : null}

          {hasHandCountsAid && opponentSeats.length > 0 ? (
            <div class="hud-aid-pill hud-hand-counts" data-aid="handCounts">
              {opponentSeats.map((seat) => {
                const name = resolveSeatName(seat, room);
                const count = game.aids.handCounts?.[seat] ?? 0;
                return (
                  <span
                    key={seat}
                    class="hud-opponent-count"
                    aria-label={formatMessage(PT_BR.game.handCountAria, {
                      name,
                      count,
                    })}
                  >
                    {formatMessage(PT_BR.game.handCountLabel, { name, count })}
                  </span>
                );
              })}
            </div>
          ) : null}

          {hasRemainingAid ? (
            <div class="hud-remaining-wrap" data-aid="remainingByNumber">
              <button
                type="button"
                class="hud-aid-toggle touch-target"
                aria-expanded={remainingOpen ? 'true' : 'false'}
                aria-controls={remainingBarId}
                onClick={() => setRemainingOpen((prev) => !prev)}
              >
                {PT_BR.game.remainingToggleLabel}
              </button>
              {remainingOpen ? (
                <div
                  id={remainingBarId}
                  class="hud-remaining-bar"
                  aria-label={PT_BR.game.remainingTitle}
                >
                  {(game.aids.remainingByNumber ?? []).map((count, pip) => (
                    <span key={pip} class="hud-remaining-pill">
                      <span>{pip}:</span>
                      <strong>{count}</strong>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Presence / connection / WebGL banners */}
      {connection !== 'connected' ? (
        <div class="ui-alert ui-alert--warn hud-status-banner" role="status">
          {PT_BR.connection[connection]}
        </div>
      ) : null}

      {disconnectedPlayers.map((player) => (
        <div
          key={player.seat}
          class="ui-alert ui-alert--warn hud-status-banner"
          role="status"
          data-testid={`presence-banner-${player.seat}`}
        >
          {formatMessage(PT_BR.game.waitingReconnect, {
            name: player.name,
            time: formatCountdown(player.graceEndsAt, nowMs),
          })}
        </div>
      ))}

      {contextLost ? (
        <div class="ui-alert ui-alert--error hud-status-banner" role="alert">
          <strong>{PT_BR.game.contextLostTitle}:</strong> {PT_BR.game.contextLostMessage}
        </div>
      ) : null}

      {bonusToasts.length > 0 ? (
        <div
          class="bonus-toast-stack"
          role="status"
          aria-live="polite"
          data-testid="bonus-toast-stack"
        >
          {bonusToasts.map((toast) => (
            <div
              key={toast.id}
              class={`bonus-toast bonus-toast--${toast.kind}`}
              data-testid="bonus-toast"
              data-bonus-kind={toast.kind}
            >
              {toast.text}
            </div>
          ))}
        </div>
      ) : null}
    </header>
  );
}
