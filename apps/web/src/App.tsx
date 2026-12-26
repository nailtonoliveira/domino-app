import './styles/ui.css';
import type { JSX } from 'preact';
import { useEffect, useMemo } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { parseRouteParams } from './app/router';
import { type AppState, appStore, useAppStore } from './app/store';
import { PT_BR, formatMessage } from './i18n/pt-BR';
import { createGameClient } from './net/client';
import type { GameClient } from './net/types';
import { HomeScreen } from './ui/screens/HomeScreen';
import { LobbyScreen } from './ui/screens/LobbyScreen';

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
  const game = useAppStore((s) => s.game, store);
  const errorBanner = useAppStore((s) => s.errorBanner, store);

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

      <main class={`app-main${screen === 'home' ? ' app-main--centered' : ''}`}>
        {screen === 'home' ? (
          <HomeScreen
            client={client}
            store={store}
            prefillRoomCode={routeParams.prefillRoomCode}
            isMockMode={routeParams.isMockMode}
          />
        ) : null}

        {screen === 'lobby' ? <LobbyScreen client={client} store={store} /> : null}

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
