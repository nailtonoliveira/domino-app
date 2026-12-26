import { NicknameSchema, PasswordSchema, type RoomCode } from '@domino/protocol';
import type { JSX } from 'preact';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { navigateTo, parseRouteParams } from '../../app/router';
import { type AppState, appStore, useAppStore } from '../../app/store';
import { PT_BR } from '../../i18n/pt-BR';
import type { GameClient } from '../../net/types';
import { formatModePlayers, resolveClientError, useModesList } from '../modeHelpers';
import { ModeDetailModal } from './ModeDetailModal';

export type HomeTab = 'create' | 'join';

export interface HomeScreenProps {
  client: GameClient;
  store?: StoreApi<AppState>;
  prefillRoomCode?: RoomCode | null;
  isMockMode?: boolean;
  disabled?: boolean;
}

/**
 * C3 + GW2 — Home screen with "Criar sala" (dynamic mode selector),
 * "Entrar em sala" flows, navigation to `/modos`, `?sala=CODE` auto-prefill/focus,
 * and full UX states (default/loading/empty/error/disabled).
 */
export function HomeScreen({
  client,
  store = appStore,
  prefillRoomCode,
  isMockMode = false,
  disabled = false,
}: HomeScreenProps): JSX.Element {
  const detectedPrefill = useMemo(
    () => (prefillRoomCode !== undefined ? prefillRoomCode : parseRouteParams().prefillRoomCode),
    [prefillRoomCode],
  );
  const storeModeId = useAppStore((s) => s.selectedModeId, store);

  const [activeTab, setActiveTab] = useState<HomeTab>(() =>
    detectedPrefill && !store.getState().selectedModeId ? 'join' : 'create',
  );
  const [selectedMode, setSelectedMode] = useState<string>(
    () => store.getState().selectedModeId ?? '',
  );
  const [detailModeId, setDetailModeId] = useState<string | null>(null);
  const [nickname, setNickname] = useState('');
  const [roomCode, setRoomCode] = useState(() => detectedPrefill ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<'nickname' | 'roomCode' | 'password' | null>(
    null,
  );

  const {
    modes,
    status: modesStatus,
    errorMessage: modesError,
    reload: reloadModes,
  } = useModesList(client);

  const joinNicknameRef = useRef<HTMLInputElement | null>(null);
  const createTabId = useId();
  const joinTabId = useId();
  const createPanelId = useId();
  const joinPanelId = useId();
  const modeSelectId = useId();
  const nicknameId = useId();
  const roomCodeId = useId();
  const passwordId = useId();
  const errorId = useId();

  useEffect(() => {
    if (detectedPrefill && !storeModeId) {
      setActiveTab('join');
      setRoomCode(detectedPrefill);
      joinNicknameRef.current?.focus();
    }
  }, [detectedPrefill, storeModeId]);

  useEffect(() => {
    if (storeModeId) {
      setActiveTab('create');
      setSelectedMode(storeModeId);
    }
  }, [storeModeId]);

  useEffect(() => {
    if (modesStatus === 'loaded' && modes.length > 0) {
      setSelectedMode((current) => {
        if (storeModeId && modes.some((m) => m.id === storeModeId)) {
          return storeModeId;
        }
        if (current && modes.some((m) => m.id === current)) {
          return current;
        }
        return modes[0]!.id;
      });
    } else if (modesStatus === 'empty' || modesStatus === 'error') {
      setSelectedMode('');
    }
  }, [modes, modesStatus, storeModeId]);

  const activeMode = useMemo(
    () => modes.find((m) => m.id === selectedMode) ?? null,
    [modes, selectedMode],
  );

  const isFormDisabled = disabled || isLoading;
  const isCreateSubmitDisabled = isFormDisabled || (activeTab === 'create' && !activeMode);

  const switchTab = (tab: HomeTab): void => {
    if (isFormDisabled) return;
    setActiveTab(tab);
    setErrorMessage(null);
    setInvalidField(null);
  };

  const handleCreateSubmit = async (
    e: JSX.TargetedEvent<HTMLFormElement, Event>,
  ): Promise<void> => {
    e.preventDefault();
    if (isFormDisabled) return;

    if (!activeMode) {
      setErrorMessage(PT_BR.home.modeRequired);
      return;
    }

    const parsedNick = NicknameSchema.safeParse(nickname);
    if (!parsedNick.success) {
      setInvalidField('nickname');
      setErrorMessage(PT_BR.home.nicknameRequired);
      return;
    }

    if (password.length > 0 && !PasswordSchema.safeParse(password).success) {
      setInvalidField('password');
      setErrorMessage(PT_BR.home.passwordTooLong);
      return;
    }

    setInvalidField(null);
    setErrorMessage(null);
    setIsLoading(true);
    store.getState().setErrorBanner(null);

    try {
      store.getState().setSelectedModeId(activeMode.id);
      const created = await client.createRoom({
        nickname: parsedNick.data,
        modeId: activeMode.id,
        ...(password.length > 0 ? { password } : {}),
      });
      store.getState().setSession({
        roomCode: created.roomCode,
        playerToken: created.playerToken,
        seat: created.seat,
        nickname: parsedNick.data,
      });
      store.getState().setScreen('lobby');
      client.connect(created.roomCode, created.playerToken);
    } catch (err) {
      setErrorMessage(resolveClientError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleJoinSubmit = async (
    e: JSX.TargetedEvent<HTMLFormElement, Event>,
  ): Promise<void> => {
    e.preventDefault();
    if (isFormDisabled) return;

    const normalizedCode = roomCode.trim().toUpperCase();
    if (normalizedCode.length !== 6) {
      setInvalidField('roomCode');
      setErrorMessage(PT_BR.home.roomCodeInvalid);
      return;
    }

    const parsedNick = NicknameSchema.safeParse(nickname);
    if (!parsedNick.success) {
      setInvalidField('nickname');
      setErrorMessage(PT_BR.home.nicknameRequired);
      return;
    }

    if (password.length > 0 && !PasswordSchema.safeParse(password).success) {
      setInvalidField('password');
      setErrorMessage(PT_BR.home.passwordTooLong);
      return;
    }

    setInvalidField(null);
    setErrorMessage(null);
    setIsLoading(true);
    store.getState().setErrorBanner(null);

    try {
      const joined = await client.joinRoom(normalizedCode, {
        nickname: parsedNick.data,
        ...(password.length > 0 ? { password } : {}),
      });
      store.getState().setSession({
        roomCode: joined.roomCode,
        playerToken: joined.playerToken,
        seat: joined.seat,
        nickname: parsedNick.data,
      });
      store.getState().setScreen('lobby');
      client.connect(joined.roomCode, joined.playerToken);
    } catch (err) {
      setErrorMessage(resolveClientError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const activePanelId = activeTab === 'create' ? createPanelId : joinPanelId;
  const activeTabId = activeTab === 'create' ? createTabId : joinTabId;

  return (
    <section class="ui-screen ui-screen--narrow" aria-label={PT_BR.home.screenTitle}>
      <div class="app-card">
        <div class="home-header">
          <div>
            <h1 class="ui-title">{PT_BR.app.title}</h1>
            <p class="ui-subtitle" style={{ marginTop: 'var(--space-1)' }}>
              {PT_BR.app.subtitle}
            </p>
          </div>
          <button
            type="button"
            class="app-btn touch-target"
            disabled={isFormDisabled}
            onClick={() => navigateTo('modes', store)}
          >
            {PT_BR.home.browseModes}
          </button>
        </div>

        {isMockMode ? (
          <p class="ui-alert ui-alert--info" style={{ margin: '0 0 var(--space-4)' }}>
            {PT_BR.home.mockHint}
          </p>
        ) : null}

        <div class="ui-tabs" role="tablist" aria-label={PT_BR.home.screenTitle}>
          <button
            id={createTabId}
            type="button"
            role="tab"
            class="ui-tab touch-target"
            aria-selected={activeTab === 'create'}
            aria-controls={createPanelId}
            disabled={isFormDisabled}
            onClick={() => switchTab('create')}
          >
            {PT_BR.home.createRoom}
          </button>
          <button
            id={joinTabId}
            type="button"
            role="tab"
            class="ui-tab touch-target"
            aria-selected={activeTab === 'join'}
            aria-controls={joinPanelId}
            disabled={isFormDisabled}
            onClick={() => switchTab('join')}
          >
            {PT_BR.home.joinRoom}
          </button>
        </div>

        <div
          id={activePanelId}
          role="tabpanel"
          aria-labelledby={activeTabId}
          style={{ marginTop: 'var(--space-4)' }}
        >
          <p class="ui-subtitle" style={{ marginBottom: 'var(--space-4)' }}>
            {activeTab === 'create' ? PT_BR.home.createSubtitle : PT_BR.home.joinSubtitle}
          </p>

          {errorMessage ? (
            <div
              id={errorId}
              class="ui-alert ui-alert--error"
              role="alert"
              style={{ marginBottom: 'var(--space-4)' }}
            >
              {errorMessage}
            </div>
          ) : null}

          <form
            class="ui-form"
            noValidate
            onSubmit={activeTab === 'create' ? handleCreateSubmit : handleJoinSubmit}
          >
            {activeTab === 'create' ? (
              <div class="ui-field">
                <label class="ui-label" for={modeSelectId}>
                  {PT_BR.home.modeLabel}
                </label>

                {modesStatus === 'loading' ? (
                  <div class="ui-alert ui-alert--info modes-state-row" role="status">
                    <span class="ui-spinner" aria-hidden="true" />
                    <span>{PT_BR.home.modeLoading}</span>
                  </div>
                ) : null}

                {modesStatus === 'error' ? (
                  <div class="ui-alert ui-alert--error modes-state" role="alert">
                    <span>{modesError ?? PT_BR.home.modeLoadError}</span>
                    <div>
                      <button
                        type="button"
                        class="app-btn touch-target"
                        disabled={isFormDisabled}
                        onClick={reloadModes}
                      >
                        {PT_BR.common.retry}
                      </button>
                    </div>
                  </div>
                ) : null}

                {modesStatus === 'empty' ? (
                  <div class="ui-alert ui-alert--warn" role="status">
                    {PT_BR.home.modeEmpty}
                  </div>
                ) : null}

                {modesStatus === 'loaded' ? (
                  <>
                    <select
                      id={modeSelectId}
                      class="ui-input"
                      value={activeMode?.id ?? ''}
                      disabled={isFormDisabled}
                      onChange={(e) => {
                        const nextId = e.currentTarget.value;
                        setSelectedMode(nextId);
                        store.getState().setSelectedModeId(nextId);
                      }}
                    >
                      {modes.map((mode) => (
                        <option key={mode.id} value={mode.id}>
                          {mode.name}
                        </option>
                      ))}
                    </select>

                    {activeMode ? (
                      <div class="mode-selector-meta">
                        <p class="ui-subtitle">
                          {activeMode.description} ({formatModePlayers(activeMode.players)})
                        </p>
                        <div class="home-mode-links">
                          <button
                            type="button"
                            class="app-btn touch-target"
                            disabled={isFormDisabled}
                            onClick={() => setDetailModeId(activeMode.id)}
                          >
                            {PT_BR.home.viewModeRules}
                          </button>
                          <button
                            type="button"
                            class="app-btn touch-target"
                            disabled={isFormDisabled}
                            onClick={() => navigateTo('modes', store)}
                          >
                            {PT_BR.home.exploreModes}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}

            {activeTab === 'join' ? (
              <div class="ui-field">
                <label class="ui-label" for={roomCodeId}>
                  {PT_BR.home.roomCodeLabel}
                </label>
                <input
                  id={roomCodeId}
                  type="text"
                  class="ui-input ui-input--code"
                  inputMode="text"
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellcheck={false}
                  maxLength={6}
                  placeholder={PT_BR.home.roomCodePlaceholder}
                  value={roomCode}
                  disabled={isFormDisabled}
                  aria-invalid={invalidField === 'roomCode' ? 'true' : undefined}
                  aria-describedby={errorMessage ? errorId : undefined}
                  onInput={(e) => {
                    setRoomCode(e.currentTarget.value.toUpperCase());
                    if (invalidField === 'roomCode') setInvalidField(null);
                  }}
                />
              </div>
            ) : null}

            <div class="ui-field">
              <label class="ui-label" for={nicknameId}>
                {PT_BR.home.nicknameLabel}
              </label>
              <input
                ref={activeTab === 'join' ? joinNicknameRef : undefined}
                id={nicknameId}
                type="text"
                class="ui-input"
                maxLength={20}
                autoComplete="nickname"
                placeholder={PT_BR.home.nicknamePlaceholder}
                value={nickname}
                disabled={isFormDisabled}
                aria-invalid={invalidField === 'nickname' ? 'true' : undefined}
                aria-describedby={errorMessage ? errorId : undefined}
                onInput={(e) => {
                  setNickname(e.currentTarget.value);
                  if (invalidField === 'nickname') setInvalidField(null);
                }}
              />
            </div>

            <div class="ui-field">
              <label class="ui-label" for={passwordId}>
                {PT_BR.home.passwordLabel}
              </label>
              <div class="ui-input-row">
                <input
                  id={passwordId}
                  type={showPassword ? 'text' : 'password'}
                  class="ui-input"
                  maxLength={64}
                  autoComplete={activeTab === 'create' ? 'new-password' : 'current-password'}
                  placeholder={PT_BR.home.passwordPlaceholder}
                  value={password}
                  disabled={isFormDisabled}
                  aria-invalid={invalidField === 'password' ? 'true' : undefined}
                  aria-describedby={errorMessage ? errorId : undefined}
                  onInput={(e) => {
                    setPassword(e.currentTarget.value);
                    if (invalidField === 'password') setInvalidField(null);
                  }}
                />
                <button
                  type="button"
                  class="app-btn touch-target"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? PT_BR.home.hidePassword : PT_BR.home.showPassword}
                  disabled={isFormDisabled}
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? PT_BR.home.hidePassword : PT_BR.home.showPassword}
                </button>
              </div>
            </div>

            <button
              type="submit"
              class="app-btn app-btn--primary touch-target"
              disabled={isCreateSubmitDisabled}
            >
              {isLoading ? <span class="ui-spinner" aria-hidden="true" /> : null}
              <span>
                {activeTab === 'create'
                  ? isLoading
                    ? PT_BR.home.creatingRoom
                    : PT_BR.home.createRoom
                  : isLoading
                    ? PT_BR.home.joiningRoom
                    : PT_BR.home.joinAction}
              </span>
            </button>
          </form>
        </div>
      </div>

      <ModeDetailModal
        client={client}
        modeId={detailModeId}
        onClose={() => setDetailModeId(null)}
        onSelectMode={(modeId) => {
          setSelectedMode(modeId);
          store.getState().setSelectedModeId(modeId);
          setDetailModeId(null);
        }}
      />
    </section>
  );
}
