import {
  PROTOCOL_VERSION,
  type AidsConfig,
  type RoomOptionPublic,
  type Seat,
  type SetRoomConfigPayload,
} from '@domino/protocol';
import type { JSX } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { type AppState, appStore, useAppStore } from '../../app/store';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { GameClient } from '../../net/types';
import { ChatPanel } from '../chat/ChatPanel';
import { useModesList } from '../modeHelpers';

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

function resolveOptionNumber(option: Extract<RoomOptionPublic, { type: 'number' }>, raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : option.default;
}

function stepNumberOption(
  current: number,
  delta: number,
  min?: number,
  max?: number,
): number {
  const next = Number((current + delta).toFixed(6));
  const clampedMin = min !== undefined ? Math.max(min, next) : next;
  return max !== undefined ? Math.min(max, clampedMin) : clampedMin;
}

function formatReadOnlyOptionValue(option: RoomOptionPublic, rawValue: unknown): string {
  if (option.type === 'boolean') {
    const boolVal = typeof rawValue === 'boolean' ? rawValue : option.default;
    return boolVal ? PT_BR.lobby.aidOn : PT_BR.lobby.aidOff;
  }
  if (option.type === 'enum') {
    const strVal = typeof rawValue === 'string' ? rawValue : option.default;
    return option.choices.find((choice) => choice.value === strVal)?.label ?? strVal;
  }
  return String(resolveOptionNumber(option, rawValue));
}

/**
 * C4 + GW3 — Data-driven lobby screen with room code sharing, player seats & teams,
 * dynamic mode switcher (with reset confirmation), server-driven optionsSchema form,
 * collapsible rulesSummary, read-only non-host view, and embedded chat.
 */
export function LobbyScreen({ client, store = appStore }: LobbyScreenProps): JSX.Element {
  const room = useAppStore((s) => s.room, store);
  const session = useAppStore((s) => s.session, store);
  const presence = useAppStore((s) => s.presence, store);

  const [copyFeedback, setCopyFeedback] = useState<'code' | 'link' | 'error' | null>(null);
  const [swapSourceSeat, setSwapSourceSeat] = useState<Seat | null>(null);
  const [pendingModeId, setPendingModeId] = useState<string | null>(null);
  const [rulesExpanded, setRulesExpanded] = useState(false);

  const modeSelectId = useId();
  const rulesPanelId = useId();

  const {
    modes,
    status: modesStatus,
    errorMessage: modesError,
    reload: reloadModes,
  } = useModesList(client);

  const roomCode = room?.code ?? session?.roomCode ?? '—';
  const mySeat = session?.seat;
  const isHost = room !== null && mySeat !== undefined && room.hostSeat === mySeat;
  const players = room?.players ?? [];
  const config = room?.config;

  useEffect(() => {
    if (config && pendingModeId === config.modeId) {
      setPendingModeId(null);
    }
  }, [config, pendingModeId]);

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

  const sendConfig = (partial: SetRoomConfigPayload): void => {
    if (!isHost) return;
    client.send({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: partial,
    });
  };

  const handleOptionChange = (key: string, nextValue: unknown): void => {
    if (!config) return;
    sendConfig({
      options: {
        ...config.options,
        [key]: nextValue,
      },
    });
  };

  const handleModeSelectChange = (nextModeId: string): void => {
    if (!isHost || !config) return;
    if (nextModeId === config.modeId) {
      setPendingModeId(null);
      return;
    }
    setPendingModeId(nextModeId);
  };

  const handleConfirmModeSwitch = (): void => {
    if (!pendingModeId) return;
    sendConfig({ modeId: pendingModeId });
    setPendingModeId(null);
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

  const currentModeCard = config ? modes.find((m) => m.id === config.modeId) : undefined;
  const supportedTeamModes = currentModeCard?.players.teamModes ?? ['individual', 'pairs'];
  const supportsIndividual = supportedTeamModes.includes('individual');
  const supportsPairs = supportedTeamModes.includes('pairs');

  let startDisabledReason: string | null = null;
  if (config) {
    if (players.length < 2) {
      startDisabledReason = PT_BR.lobby.startDisabledNotEnoughPlayers;
    } else if (config.teamMode === 'pairs' && players.length !== 4) {
      startDisabledReason = PT_BR.lobby.startDisabledPairsNeedFour;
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

            <div class="lobby-mode-header">
              <div class="lobby-mode-title-row">
                <span class="config-group-label">{PT_BR.lobby.modeLabel}</span>
                <span class="ui-badge">
                  {formatMessage(PT_BR.modes.versionBadge, { version: config.modeVersion })}
                </span>
              </div>
              <strong class="lobby-mode-name">{config.modeName}</strong>

              {isHost ? (
                <div class="lobby-mode-select-row">
                  <label class="config-group-label" for={modeSelectId}>
                    {PT_BR.lobby.modeSwitchLabel}
                  </label>
                  <select
                    id={modeSelectId}
                    class="ui-input"
                    aria-label={PT_BR.lobby.modeSwitchLabel}
                    disabled={modesStatus === 'loading' && modes.length === 0}
                    value={pendingModeId ?? config.modeId}
                    onChange={(e) => handleModeSelectChange(e.currentTarget.value)}
                  >
                    {!modes.some((m) => m.id === config.modeId) ? (
                      <option value={config.modeId}>{config.modeName}</option>
                    ) : null}
                    {modes.map((mode) => (
                      <option key={mode.id} value={mode.id}>
                        {mode.name}
                      </option>
                    ))}
                  </select>

                  {modesStatus === 'loading' ? (
                    <span class="ui-subtitle">{PT_BR.lobby.modeLoading}</span>
                  ) : null}

                  {modesStatus === 'error' ? (
                    <div class="ui-alert ui-alert--warn" role="status">
                      <span>{modesError ?? PT_BR.lobby.modeLoadError}</span>{' '}
                      <button
                        type="button"
                        class="app-btn touch-target"
                        onClick={reloadModes}
                      >
                        {PT_BR.common.retry}
                      </button>
                    </div>
                  ) : null}

                  {pendingModeId !== null ? (
                    <div
                      class="lobby-mode-confirm"
                      role="alertdialog"
                      aria-label={PT_BR.lobby.modeSwitchConfirmTitle}
                    >
                      <strong>{PT_BR.lobby.modeSwitchConfirmTitle}</strong>
                      <span>{PT_BR.lobby.modeSwitchConfirmMessage}</span>
                      <div class="lobby-mode-confirm-actions">
                        <button
                          type="button"
                          class="app-btn app-btn--primary touch-target"
                          onClick={handleConfirmModeSwitch}
                        >
                          {PT_BR.common.confirm}
                        </button>
                        <button
                          type="button"
                          class="app-btn touch-target"
                          onClick={() => setPendingModeId(null)}
                        >
                          {PT_BR.common.cancel}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div class="lobby-rules-collapsible">
              <button
                type="button"
                class="app-btn lobby-rules-toggle touch-target"
                aria-expanded={rulesExpanded}
                aria-controls={rulesPanelId}
                aria-label={
                  rulesExpanded
                    ? PT_BR.lobby.rulesSummaryToggleHide
                    : PT_BR.lobby.rulesSummaryToggleShow
                }
                onClick={() => setRulesExpanded((prev) => !prev)}
              >
                <span>{PT_BR.lobby.rulesSummaryTitle}</span>
                <span aria-hidden="true">{rulesExpanded ? '▲' : '▼'}</span>
              </button>

              {rulesExpanded ? (
                <div id={rulesPanelId} class="lobby-rules-body">
                  {room.rulesSummary.length > 0 ? (
                    <ul class="lobby-rules-list">
                      {room.rulesSummary.map((rule, index) => (
                        <li key={`${index}-${rule}`}>{rule}</li>
                      ))}
                    </ul>
                  ) : (
                    <p class="ui-subtitle">{PT_BR.modes.noRulesSummary}</p>
                  )}
                </div>
              ) : null}
            </div>

            {isHost ? (
              <>
                <div class="config-group">
                  <span class="config-group-label">{PT_BR.lobby.teamModeLabel}</span>
                  <div class="config-options-row" role="group" aria-label={PT_BR.lobby.teamModeLabel}>
                    <button
                      type="button"
                      class="config-pill touch-target"
                      disabled={!supportsIndividual}
                      aria-pressed={config.teamMode === 'individual'}
                      onClick={() => sendConfig({ teamMode: 'individual' })}
                    >
                      {PT_BR.lobby.teamModeIndividual}
                    </button>
                    <button
                      type="button"
                      class="config-pill touch-target"
                      disabled={!supportsPairs}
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

                {room.optionsSchema.length === 0 ? (
                  <p class="ui-subtitle" style={{ marginBottom: 'var(--space-4)' }}>
                    {PT_BR.lobby.noModeOptions}
                  </p>
                ) : (
                  room.optionsSchema.map((opt) => {
                    const rawVal = config.options[opt.key];
                    if (opt.type === 'boolean') {
                      const boolVal = typeof rawVal === 'boolean' ? rawVal : opt.default;
                      return (
                        <div key={opt.key} class="config-group">
                          <div class="config-switch-row">
                            <div>
                              <div class="config-group-label">{opt.label}</div>
                              {opt.help ? (
                                <div class="lobby-option-help">{opt.help}</div>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              role="switch"
                              class="ui-switch touch-target"
                              aria-checked={boolVal}
                              aria-label={opt.label}
                              onClick={() => handleOptionChange(opt.key, !boolVal)}
                            >
                              {boolVal ? PT_BR.lobby.aidOn : PT_BR.lobby.aidOff}
                            </button>
                          </div>
                        </div>
                      );
                    }

                    if (opt.type === 'enum') {
                      const strVal = typeof rawVal === 'string' ? rawVal : opt.default;
                      return (
                        <div key={opt.key} class="config-group">
                          <span class="config-group-label">{opt.label}</span>
                          {opt.help ? <div class="lobby-option-help">{opt.help}</div> : null}
                          <div class="config-options-row" role="group" aria-label={opt.label}>
                            {opt.choices.map((choice) => (
                              <button
                                key={choice.value}
                                type="button"
                                class="config-pill touch-target"
                                aria-pressed={strVal === choice.value}
                                onClick={() => handleOptionChange(opt.key, choice.value)}
                              >
                                {choice.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    }

                    const numVal = resolveOptionNumber(opt, rawVal);
                    const step = opt.step ?? 1;
                    const atMin = opt.min !== undefined && numVal <= opt.min;
                    const atMax = opt.max !== undefined && numVal >= opt.max;

                    return (
                      <div key={opt.key} class="config-group">
                        <div class="config-switch-row">
                          <div>
                            <div class="config-group-label">{opt.label}</div>
                            {opt.help ? <div class="lobby-option-help">{opt.help}</div> : null}
                          </div>
                          <div class="lobby-stepper" role="group" aria-label={opt.label}>
                            <button
                              type="button"
                              class="app-btn lobby-stepper-btn touch-target"
                              aria-label={formatMessage(PT_BR.lobby.decrementOptionAria, {
                                label: opt.label,
                              })}
                              disabled={atMin}
                              onClick={() =>
                                handleOptionChange(
                                  opt.key,
                                  stepNumberOption(numVal, -step, opt.min, opt.max),
                                )
                              }
                            >
                              -
                            </button>
                            <span class="lobby-stepper-value" aria-live="polite">
                              {numVal}
                            </span>
                            <button
                              type="button"
                              class="app-btn lobby-stepper-btn touch-target"
                              aria-label={formatMessage(PT_BR.lobby.incrementOptionAria, {
                                label: opt.label,
                              })}
                              disabled={atMax}
                              onClick={() =>
                                handleOptionChange(
                                  opt.key,
                                  stepNumberOption(numVal, step, opt.min, opt.max),
                                )
                              }
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}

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
                    <dt class="config-group-label">{PT_BR.lobby.teamModeLabel}</dt>
                    <dd style={{ margin: 0, fontWeight: 600 }}>
                      {config.teamMode === 'pairs'
                        ? PT_BR.lobby.teamModePairs
                        : PT_BR.lobby.teamModeIndividual}
                    </dd>
                  </div>

                  {room.optionsSchema.map((opt) => (
                    <div key={opt.key} class="config-switch-row">
                      <dt class="config-group-label">{opt.label}</dt>
                      <dd style={{ margin: 0, fontWeight: 600 }}>
                        {formatReadOnlyOptionValue(opt, config.options[opt.key])}
                      </dd>
                    </div>
                  ))}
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
