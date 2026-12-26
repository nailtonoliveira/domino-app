import { NicknameSchema, PasswordSchema, type RoomCode } from '@domino/protocol';
import type { JSX } from 'preact';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { parseRouteParams } from '../../app/router';
import { type AppState, appStore } from '../../app/store';
import { PT_BR, getErrorMessage } from '../../i18n/pt-BR';
import { type GameClient, GameClientError } from '../../net/types';

export type HomeTab = 'create' | 'join';

export interface HomeScreenProps {
  client: GameClient;
  store?: StoreApi<AppState>;
  prefillRoomCode?: RoomCode | null;
  isMockMode?: boolean;
  disabled?: boolean;
}

/**
 * C3 — Home screen with "Criar sala" and "Entrar em sala" flows,
 * `?sala=CODE` auto-prefill/focus, and full UX states (default/loading/error/disabled).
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

  const [activeTab, setActiveTab] = useState<HomeTab>(() =>
    detectedPrefill ? 'join' : 'create',
  );
  const [nickname, setNickname] = useState('');
  const [roomCode, setRoomCode] = useState(() => detectedPrefill ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<'nickname' | 'roomCode' | 'password' | null>(
    null,
  );

  const joinNicknameRef = useRef<HTMLInputElement | null>(null);
  const createTabId = useId();
  const joinTabId = useId();
  const createPanelId = useId();
  const joinPanelId = useId();
  const nicknameId = useId();
  const roomCodeId = useId();
  const passwordId = useId();
  const errorId = useId();

  useEffect(() => {
    if (detectedPrefill) {
      setActiveTab('join');
      setRoomCode(detectedPrefill);
      joinNicknameRef.current?.focus();
    }
  }, [detectedPrefill]);

  const isFormDisabled = disabled || isLoading;

  const switchTab = (tab: HomeTab): void => {
    if (isFormDisabled) return;
    setActiveTab(tab);
    setErrorMessage(null);
    setInvalidField(null);
  };

  const resolveError = (err: unknown): string => {
    if (err instanceof GameClientError) {
      return getErrorMessage(err.code, err.message);
    }
    if (err instanceof Error && err.name === 'ZodError') {
      return getErrorMessage('INVALID_INPUT');
    }
    return PT_BR.errors.UNKNOWN;
  };

  const handleCreateSubmit = async (
    e: JSX.TargetedEvent<HTMLFormElement, Event>,
  ): Promise<void> => {
    e.preventDefault();
    if (isFormDisabled) return;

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
      const created = await client.createRoom({
        nickname: parsedNick.data,
        modeId: 'cinco-pontos-familia',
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
      setErrorMessage(resolveError(err));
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
      setErrorMessage(resolveError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const activePanelId = activeTab === 'create' ? createPanelId : joinPanelId;
  const activeTabId = activeTab === 'create' ? createTabId : joinTabId;

  return (
    <section class="ui-screen ui-screen--narrow" aria-label={PT_BR.home.screenTitle}>
      <div class="app-card">
        <div style={{ marginBottom: 'var(--space-4)' }}>
          <h1 class="ui-title">{PT_BR.app.title}</h1>
          <p class="ui-subtitle" style={{ marginTop: 'var(--space-1)' }}>
            {PT_BR.app.subtitle}
          </p>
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
              disabled={isFormDisabled}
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
    </section>
  );
}
