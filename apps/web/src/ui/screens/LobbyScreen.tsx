import { PROTOCOL_VERSION, type PartialGameConfig } from '@domino/protocol';
import {
  type AidsConfig,
  type Seat,
  TARGET_POINTS_OPTIONS,
  deriveHandSize,
  validateConfig,
} from '@domino/rules';
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { type AppState, appStore, useAppStore } from '../../app/store';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { GameClient } from '../../net/types';
import { ChatPanel } from '../chat/ChatPanel';

const SEATS: readonly Seat[] = [0, 1, 2, 3];

const COMFORT_AID_KEYS: readonly (keyof AidsConfig)[] = [
  'highlightPlayable',
  'showEnds',
  'showBoneyardCount',
  'showHandCounts',
  'turnAlert',
];

const ADVANTAGE_AID_KEYS: readonly (keyof AidsConfig)[] = [
  'scoringHint',
  'remainingCount',
  'suggestBestMove',
];

export interface LobbyScreenProps {
  client: GameClient;
  store?: StoreApi<AppState>;
}

function buildInviteUrl(roomCode: string): string {
  if (typeof window === 'undefined') {
    return `/?sala=${roomCode}`;
  }
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('sala', roomCode);
  return url.toString();
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * C4 — Lobby screen with room code sharing, player seats & teams,
 * host-only config/seat-swap/start controls, read-only non-host view, and embedded chat.
 */
export function LobbyScreen({ client, store = appStore }: LobbyScreenProps): JSX.Element {
  const room = useAppStore((s) => s.room, store);
  const session = useAppStore((s) => s.session, store);
  const presence = useAppStore((s) => s.presence, store);

  const [copyFeedback, setCopyFeedback] = useState<'code' | 'link' | 'error' | null>(null);
  const [swapSourceSeat, setSwapSourceSeat] = useState<Seat | null>(null);

  const roomCode = room?.code ?? session?.roomCode ?? '—';
  const mySeat = session?.seat;
  const isHost = room !== null && mySeat !== undefined && room.hostSeat === mySeat;
  const players = room?.players ?? [];
  const config = room?.config;

  const showCopyFeedback = (kind: 'code' | 'link' | 'error'): void => {
    setCopyFeedback(kind);
    window.setTimeout(() => {
      setCopyFeedback((curr) => (curr === kind ? null : curr));
    }, 2000);
  };

  const handleCopyCode = async (): Promise<void> => {
    const ok = await copyTextToClipboard(roomCode);
    showCopyFeedback(ok ? 'code' : 'error');
  };

  const handleCopyLink = async (): Promise<void> => {
    const ok = await copyTextToClipboard(buildInviteUrl(roomCode));
    showCopyFeedback(ok ? 'link' : 'error');
  };

  const handleShare = async (): Promise<void> => {
    const url = buildInviteUrl(roomCode);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: PT_BR.lobby.shareTitle,
          text: formatMessage(PT_BR.lobby.shareText, { code: roomCode }),
          url,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }
    const ok = await copyTextToClipboard(url);
    showCopyFeedback(ok ? 'link' : 'error');
  };

  const sendConfig = (partial: PartialGameConfig): void => {
    if (!isHost) return;
    client.send({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: partial,
    });
  };

  const handleSwapClick = (seat: Seat): void => {
    if (!isHost) return;
    if (swapSourceSeat === null) {
      setSwapSourceSeat(seat);
      return;
    }
    if (swapSourceSeat === seat) {
      setSwapSourceSeat(null);
      return;
    }
    client.send({
      v: PROTOCOL_VERSION,
      t: 'swapSeats',
      seatA: swapSourceSeat,
      seatB: seat,
    });
    setSwapSourceSeat(null);
  };

  const handleStart = (): void => {
    if (!isHost) return;
    client.send({
      v: PROTOCOL_VERSION,
      t: 'start',
    });
  };

  const handleLeave = (): void => {
    client.send({ v: PROTOCOL_VERSION, t: 'leave' });
    client.disconnect(false);
    store.getState().resetSession();
  };

  let startDisabledReason: string | null = null;
  if (config) {
    if (players.length < 2) {
      startDisabledReason = PT_BR.lobby.startDisabledNotEnoughPlayers;
    } else if (config.teamMode === 'pairs' && players.length !== 4) {
      startDisabledReason = PT_BR.lobby.startDisabledPairsNeedFour;
    } else {
      const ruleErrors = validateConfig(config, players.length);
      if (ruleErrors[0]) {
        startDisabledReason =
          ruleErrors[0].code === 'PAIRS_REQUIRES_4_PLAYERS'
            ? PT_BR.lobby.startDisabledPairsNeedFour
            : PT_BR.errors[ruleErrors[0].code];
      }
    }
  }

  return (
    <section class="ui-screen" aria-label={PT_BR.lobby.screenTitle}>
      <header class="app-card lobby-header">
        <div class="lobby-code-row">
          <div class="lobby-code-badge">
            <span class="ui-subtitle">{PT_BR.lobby.roomCode}</span>
            <strong class="lobby-code-value">{roomCode}</strong>
          </div>

          <div class="lobby-share-actions">
            <button
              type="button"
              class="app-btn touch-target"
              onClick={() => {
                void handleCopyCode();
              }}
            >
              {copyFeedback === 'code' ? PT_BR.lobby.copiedFeedback : PT_BR.lobby.copyCode}
            </button>
            <button
              type="button"
              class="app-btn touch-target"
              onClick={() => {
                void handleCopyLink();
              }}
            >
              {copyFeedback === 'link' ? PT_BR.lobby.copiedFeedback : PT_BR.lobby.copyLink}
            </button>
            <button
              type="button"
              class="app-btn touch-target"
              onClick={() => {
                void handleShare();
              }}
            >
              {PT_BR.lobby.shareRoom}
            </button>
            <button
              type="button"
              class="app-btn touch-target"
              onClick={handleLeave}
            >
              {PT_BR.common.leave}
            </button>
          </div>
        </div>

        {copyFeedback === 'error' ? (
          <p class="ui-alert ui-alert--warn" role="status" style={{ margin: 0 }}>
            {PT_BR.lobby.copyError}
          </p>
        ) : null}
      </header>

      {!room || !config ? (
        <div class="app-card" role="status">
          <p class="ui-subtitle">{PT_BR.lobby.loadingRoom}</p>
        </div>
      ) : (
        <div class="lobby-grid">
          <section class="app-card" aria-label={PT_BR.lobby.screenTitle}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 'var(--space-2)',
                marginBottom: 'var(--space-4)',
              }}
            >
              <h2 class="lobby-section-title" style={{ margin: 0 }}>
                {formatMessage(PT_BR.lobby.playersCount, {
                  count: players.length,
                  max: room.maxPlayers,
                })}
              </h2>
            </div>

            {isHost && swapSourceSeat !== null ? (
              <div
                class="ui-alert ui-alert--info"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 'var(--space-2)',
                  marginBottom: 'var(--space-2)',
                }}
              >
                <span>
                  {formatMessage(PT_BR.lobby.swapSeatPrompt, { seat: swapSourceSeat + 1 })}
                </span>
                <button
                  type="button"
                  class="app-btn touch-target"
                  onClick={() => setSwapSourceSeat(null)}
                >
                  {PT_BR.lobby.swapSeatCancel}
                </button>
              </div>
            ) : null}

            <ul class="lobby-players-list">
              {SEATS.map((seat) => {
                const player = players.find((p) => p.seat === seat);
                const isPairMode = config.teamMode === 'pairs';
                const isTeamA = seat % 2 === 0;
                const seatTitle = formatMessage(PT_BR.lobby.seatLabel, { seat: seat + 1 });

                if (!player) {
                  return (
                    <li key={seat} class="lobby-player-item lobby-player-item--empty">
                      <div class="lobby-player-main">
                        <div class="lobby-player-top">
                          <span>{seatTitle}</span>
                          {isPairMode ? (
                            <span
                              class={`ui-badge ${isTeamA ? 'ui-badge--team-a' : 'ui-badge--team-b'}`}
                            >
                              {isTeamA ? PT_BR.lobby.teamAShort : PT_BR.lobby.teamBShort}
                            </span>
                          ) : null}
                        </div>
                        <span class="lobby-player-meta">{PT_BR.lobby.emptySeat}</span>
                      </div>
                    </li>
                  );
                }

                const isConnected = presence[seat]?.connected ?? player.connected;
                const isSeatHost = player.seat === room.hostSeat;
                const isMe = player.seat === mySeat;
                const canSwap = isHost && players.length >= 2;
                const isSwapSource = swapSourceSeat === seat;

                return (
                  <li key={seat} class="lobby-player-item">
                    <div class="lobby-player-main">
                      <div class="lobby-player-top">
                        <span class="lobby-player-name">{player.nickname}</span>
                        {isSeatHost ? (
                          <span class="ui-badge ui-badge--host">{PT_BR.lobby.hostBadge}</span>
                        ) : null}
                        {isMe ? <span class="ui-badge">{PT_BR.lobby.youBadge}</span> : null}
                        {isPairMode ? (
                          <span
                            class={`ui-badge ${isTeamA ? 'ui-badge--team-a' : 'ui-badge--team-b'}`}
                          >
                            {isTeamA ? PT_BR.lobby.teamAShort : PT_BR.lobby.teamBShort}
                          </span>
                        ) : null}
                      </div>
                      <div class="lobby-player-meta">
                        <span>{seatTitle}</span>
                        <span
                          class={`ui-badge ${
                            isConnected ? 'ui-badge--connected' : 'ui-badge--absent'
                          }`}
                        >
                          {isConnected
                            ? PT_BR.lobby.connectedStatus
                            : PT_BR.lobby.absentStatus}
                        </span>
                      </div>
                    </div>

                    {canSwap ? (
                      <button
                        type="button"
                        class={`app-btn touch-target${isSwapSource ? ' app-btn--primary' : ''}`}
                        onClick={() => handleSwapClick(seat)}
                      >
                        {swapSourceSeat === null
                          ? PT_BR.lobby.swapSeatSelect
                          : isSwapSource
                            ? PT_BR.lobby.swapSeatCancel
                            : PT_BR.lobby.swapSeatTarget}
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          <section class="app-card" aria-label={PT_BR.lobby.configTitle}>
            <h2 class="lobby-section-title">{PT_BR.lobby.configTitle}</h2>

            {isHost ? (
              <>
                <div class="config-group">
                  <span class="config-group-label">{PT_BR.lobby.targetPointsLabel}</span>
                  <div class="config-options-row" role="group" aria-label={PT_BR.lobby.targetPointsLabel}>
                    {TARGET_POINTS_OPTIONS.map((pts) => (
                      <button
                        key={pts}
                        type="button"
                        class="config-pill touch-target"
                        aria-pressed={config.targetPoints === pts}
                        onClick={() => sendConfig({ targetPoints: pts })}
                      >
                        {formatMessage(PT_BR.lobby.pointsSuffix, { points: pts })}
                      </button>
                    ))}
                  </div>
                </div>

                <div class="config-group">
                  <span class="config-group-label">{PT_BR.lobby.teamModeLabel}</span>
                  <div class="config-options-row" role="group" aria-label={PT_BR.lobby.teamModeLabel}>
                    <button
                      type="button"
                      class="config-pill touch-target"
                      aria-pressed={config.teamMode === 'individual'}
                      onClick={() => sendConfig({ teamMode: 'individual' })}
                    >
                      {PT_BR.lobby.teamModeIndividual}
                    </button>
                    <button
                      type="button"
                      class="config-pill touch-target"
                      aria-pressed={config.teamMode === 'pairs'}
                      onClick={() => sendConfig({ teamMode: 'pairs' })}
                    >
                      {PT_BR.lobby.teamModePairs}
                    </button>
                  </div>
                  {config.teamMode === 'pairs' && players.length !== 4 ? (
                    <p class="ui-alert ui-alert--warn" style={{ margin: 'var(--space-1) 0 0' }}>
                      {PT_BR.lobby.pairsRequirementHint}
                    </p>
                  ) : null}
                </div>

                <div class="config-group">
                  <div class="config-switch-row">
                    <div>
                      <div class="config-group-label">{PT_BR.lobby.drawEnabledLabel}</div>
                      <div class="ui-subtitle">
                        {config.drawEnabled ? PT_BR.lobby.drawEnabledOn : PT_BR.lobby.drawEnabledOff}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      class="ui-switch touch-target"
                      aria-checked={config.drawEnabled}
                      aria-label={PT_BR.lobby.drawEnabledLabel}
                      onClick={() => {
                        const nextDraw = !config.drawEnabled;
                        sendConfig({
                          drawEnabled: nextDraw,
                          handSize: deriveHandSize(nextDraw),
                        });
                      }}
                    >
                      {config.drawEnabled ? PT_BR.lobby.aidOn : PT_BR.lobby.aidOff}
                    </button>
                  </div>
                </div>

                <fieldset class="config-fieldset">
                  <legend>{PT_BR.lobby.aidsComfortGroup}</legend>
                  {COMFORT_AID_KEYS.map((key) => (
                    <div key={key} class="config-switch-row">
                      <span class="config-switch-label">{PT_BR.lobby.aids[key]}</span>
                      <button
                        type="button"
                        role="switch"
                        class="ui-switch touch-target"
                        aria-checked={config.aids[key]}
                        aria-label={PT_BR.lobby.aids[key]}
                        onClick={() =>
                          sendConfig({
                            aids: { [key]: !config.aids[key] },
                          })
                        }
                      >
                        {config.aids[key] ? PT_BR.lobby.aidOn : PT_BR.lobby.aidOff}
                      </button>
                    </div>
                  ))}
                </fieldset>

                <fieldset class="config-fieldset">
                  <legend>{PT_BR.lobby.aidsAdvantageGroup}</legend>
                  {ADVANTAGE_AID_KEYS.map((key) => (
                    <div key={key} class="config-switch-row">
                      <span class="config-switch-label">{PT_BR.lobby.aids[key]}</span>
                      <button
                        type="button"
                        role="switch"
                        class="ui-switch touch-target"
                        aria-checked={config.aids[key]}
                        aria-label={PT_BR.lobby.aids[key]}
                        onClick={() =>
                          sendConfig({
                            aids: { [key]: !config.aids[key] },
                          })
                        }
                      >
                        {config.aids[key] ? PT_BR.lobby.aidOn : PT_BR.lobby.aidOff}
                      </button>
                    </div>
                  ))}
                </fieldset>

                <div class="lobby-footer-actions">
                  <button
                    type="button"
                    class="app-btn app-btn--primary touch-target"
                    disabled={startDisabledReason !== null}
                    onClick={handleStart}
                  >
                    {PT_BR.lobby.startGame}
                  </button>
                  {startDisabledReason ? (
                    <p class="ui-alert ui-alert--warn" role="status" style={{ margin: 0 }}>
                      {startDisabledReason}
                    </p>
                  ) : null}
                </div>
              </>
            ) : (
              <div>
                <p class="ui-alert ui-alert--info" style={{ margin: '0 0 var(--space-4)' }}>
                  {PT_BR.lobby.readOnlyConfigNotice}
                </p>

                <dl
                  style={{
                    margin: '0 0 var(--space-4)',
                    display: 'grid',
                    gap: 'var(--space-2)',
                  }}
                >
                  <div class="config-switch-row">
                    <dt class="config-group-label">{PT_BR.lobby.targetPointsLabel}</dt>
                    <dd style={{ margin: 0, fontWeight: 600 }}>
                      {formatMessage(PT_BR.lobby.pointsSuffix, { points: config.targetPoints })}
                    </dd>
                  </div>
                  <div class="config-switch-row">
                    <dt class="config-group-label">{PT_BR.lobby.teamModeLabel}</dt>
                    <dd style={{ margin: 0, fontWeight: 600 }}>
                      {config.teamMode === 'pairs'
                        ? PT_BR.lobby.teamModePairs
                        : PT_BR.lobby.teamModeIndividual}
                    </dd>
                  </div>
                  <div class="config-switch-row">
                    <dt class="config-group-label">{PT_BR.lobby.drawEnabledLabel}</dt>
                    <dd style={{ margin: 0, fontWeight: 600 }}>
                      {config.drawEnabled ? PT_BR.lobby.drawEnabledOn : PT_BR.lobby.drawEnabledOff}
                    </dd>
                  </div>
                </dl>

                <fieldset class="config-fieldset">
                  <legend>{PT_BR.lobby.aidsComfortGroup}</legend>
                  {COMFORT_AID_KEYS.map((key) => (
                    <div key={key} class="config-switch-row">
                      <span class="config-switch-label">{PT_BR.lobby.aids[key]}</span>
                      <span class="ui-badge">
                        {config.aids[key] ? PT_BR.lobby.aidOn : PT_BR.lobby.aidOff}
                      </span>
                    </div>
                  ))}
                </fieldset>

                <fieldset class="config-fieldset">
                  <legend>{PT_BR.lobby.aidsAdvantageGroup}</legend>
                  {ADVANTAGE_AID_KEYS.map((key) => (
                    <div key={key} class="config-switch-row">
                      <span class="config-switch-label">{PT_BR.lobby.aids[key]}</span>
                      <span class="ui-badge">
                        {config.aids[key] ? PT_BR.lobby.aidOn : PT_BR.lobby.aidOff}
                      </span>
                    </div>
                  ))}
                </fieldset>

                <p class="ui-alert ui-alert--info" role="status" style={{ margin: 0 }}>
                  {PT_BR.lobby.startDisabledOnlyHost}
                </p>
              </div>
            )}
          </section>
        </div>
      )}

      <ChatPanel client={client} store={store} />
    </section>
  );
}
