import { PROTOCOL_VERSION } from '@domino/protocol';
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { parseRouteParams } from './app/router';
import { type AppState, appStore, useAppStore } from './app/store';
import { PT_BR, formatMessage, getErrorMessage } from './i18n/pt-BR';
import { createGameClient } from './net/client';
import { type GameClient, GameClientError } from './net/types';

export interface AppProps {
  client?: GameClient;
  store?: StoreApi<AppState>;
}

/** Root application shell managing client lifecycle, error banner, and state-based routing. */
export function App({ client: injectedClient, store = appStore }: AppProps): JSX.Element {
  const client = useMemo(() => injectedClient ?? createGameClient(), [injectedClient]);
  const routeParams = useMemo(() => parseRouteParams(), []);

  const screen = useAppStore((s) => s.screen, store);
  const connection = useAppStore((s) => s.connection, store);
  const session = useAppStore((s) => s.session, store);
  const room = useAppStore((s) => s.room, store);
  const game = useAppStore((s) => s.game, store);
  const errorBanner = useAppStore((s) => s.errorBanner, store);

  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const state = store.getState();
    state.setConnection(client.getConnectionState());

    const unsubMessage = client.onMessage((msg) => {
      store.getState().applyServerMessage(msg);
    });
    const unsubConnection = client.onConnectionChange((nextState) => {
      store.getState().setConnection(nextState);
    });

    const restoredSession = store.getState().session;
    if (restoredSession && client.getConnectionState() === 'disconnected') {
      client.connect(restoredSession.roomCode, restoredSession.playerToken);
    }

    return () => {
      unsubMessage();
      unsubConnection();
    };
  }, [client, store]);

  const handleStartMockFlow = async (): Promise<void> => {
    setBusy(true);
    store.getState().setErrorBanner(null);
    try {
      const created = await client.createRoom({ nickname: 'Você' });
      store.getState().setSession({
        roomCode: created.roomCode,
        playerToken: created.playerToken,
        seat: created.seat,
        nickname: 'Você',
      });
      client.connect(created.roomCode, created.playerToken);
    } catch (err) {
      if (err instanceof GameClientError) {
        store.getState().setErrorBanner(getErrorMessage(err.code, err.message));
      } else {
        store.getState().setErrorBanner(PT_BR.errors.UNKNOWN);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartGame = (): void => {
    client.send({ v: PROTOCOL_VERSION, t: 'start' });
  };

  const handleLeaveRoom = (): void => {
    client.disconnect(true);
    store.getState().resetSession();
  };

  const connectionLabel = PT_BR.connection[connection];

  return (
    <div class="app-shell">
      {errorBanner ? (
        <div class="app-banner app-banner--error" role="alert">
          <span>{errorBanner}</span>
          <button
            type="button"
            class="app-btn touch-target"
            onClick={() => store.getState().setErrorBanner(null)}
          >
            {PT_BR.common.close}
          </button>
        </div>
      ) : null}

      <header class="app-banner app-banner--info">
        <span>{PT_BR.app.title}</span>
        <span>
          {routeParams.isMockMode ? `${PT_BR.app.mockBadge} · ` : ''}
          {connectionLabel}
        </span>
      </header>

      <main
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 'var(--space-4)',
        }}
      >
        {screen === 'home' ? (
          <section class="app-card" aria-label={PT_BR.home.screenTitle}>
            <h1 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--text-lg)' }}>
              {PT_BR.app.title}
            </h1>
            <p style={{ margin: '0 0 var(--space-6)', color: 'var(--color-text-muted)' }}>
              {PT_BR.app.subtitle}
            </p>
            {routeParams.prefillRoomCode ? (
              <p style={{ margin: '0 0 var(--space-4)', fontSize: 'var(--text-sm)' }}>
                {PT_BR.lobby.roomCode}: {routeParams.prefillRoomCode}
              </p>
            ) : null}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
              <button
                type="button"
                class="app-btn app-btn--primary touch-target"
                disabled={busy}
                onClick={() => {
                  void handleStartMockFlow();
                }}
              >
                {busy ? PT_BR.home.creatingRoom : PT_BR.home.createRoom}
              </button>
            </div>
          </section>
        ) : null}

        {screen === 'lobby' ? (
          <section class="app-card" aria-label={PT_BR.lobby.screenTitle}>
            <h1 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--text-lg)' }}>
              {PT_BR.lobby.screenTitle}
            </h1>
            <p style={{ margin: '0 0 var(--space-2)', color: 'var(--color-text-muted)' }}>
              {PT_BR.lobby.roomCode}: {room?.code ?? session?.roomCode ?? '—'}
            </p>
            <p style={{ margin: '0 0 var(--space-4)', fontSize: 'var(--text-sm)' }}>
              {formatMessage(PT_BR.lobby.playersCount, {
                count: room?.players.length ?? 0,
                max: room?.maxPlayers ?? 4,
              })}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
              <button
                type="button"
                class="app-btn app-btn--primary touch-target"
                onClick={handleStartGame}
              >
                {PT_BR.lobby.startGame}
              </button>
              <button
                type="button"
                class="app-btn touch-target"
                onClick={handleLeaveRoom}
              >
                {PT_BR.common.leave}
              </button>
            </div>
          </section>
        ) : null}

        {screen === 'game' ? (
          <section class="app-card" aria-label={PT_BR.game.screenTitle}>
            <h1 style={{ margin: '0 0 var(--space-2)', fontSize: 'var(--text-lg)' }}>
              {PT_BR.game.screenTitle}
            </h1>
            <p style={{ margin: '0 0 var(--space-2)', color: 'var(--color-text-muted)' }}>
              {formatMessage(PT_BR.game.roundLabel, { round: game?.round ?? 1 })} ·{' '}
              {formatMessage(PT_BR.game.targetLabel, { target: game?.targetPoints ?? 100 })}
            </p>
            <p style={{ margin: '0 0 var(--space-4)', fontSize: 'var(--text-sm)' }}>
              {game && game.turnSeat === game.mySeat
                ? PT_BR.game.yourTurn
                : PT_BR.game.screenTitle}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
              <button
                type="button"
                class="app-btn touch-target"
                onClick={handleLeaveRoom}
              >
                {PT_BR.common.leave}
              </button>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
