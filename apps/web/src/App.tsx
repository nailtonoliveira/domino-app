import './styles/ui.css';
import type { JSX } from 'preact';
import { useEffect, useMemo } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { parseHashScreen, parseRouteParams } from './app/router';
import { type AppState, appStore, useAppStore } from './app/store';
import { PT_BR } from './i18n/pt-BR';
import { createGameClient } from './net/client';
import type { GameClient } from './net/types';
import { GameScreen } from './ui/screens/GameScreen';
import { HomeScreen } from './ui/screens/HomeScreen';
import { LobbyScreen } from './ui/screens/LobbyScreen';
import { ModesScreen } from './ui/screens/ModesScreen';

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
    } else if (!restoredSession && parseHashScreen() === 'modes') {
      store.getState().setScreen('modes');
    }

    const handleHashChange = (): void => {
      const current = store.getState();
      if (current.session && current.screen !== 'home' && current.screen !== 'modes') {
        return;
      }
      const target = parseHashScreen();
      if (current.screen !== target) {
        current.setScreen(target);
      }
    };
    window.addEventListener('hashchange', handleHashChange);

    return () => {
      window.removeEventListener('hashchange', handleHashChange);
      unsubMessage();
      unsubConnection();
    };
  }, [client, store]);

  const connectionLabel = PT_BR.connection[connection];
  const isGameScreen = screen === 'game';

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

      {!isGameScreen ? (
        <header class="app-banner app-banner--info">
          <span>{PT_BR.app.title}</span>
          <span>
            {routeParams.isMockMode ? `${PT_BR.app.mockBadge} · ` : ''}
            {connectionLabel}
          </span>
        </header>
      ) : null}

      <main
        class={`app-main${screen === 'home' ? ' app-main--centered' : ''}${
          isGameScreen ? ' app-main--game' : ''
        }`}
      >
        {screen === 'home' ? (
          <HomeScreen
            client={client}
            store={store}
            prefillRoomCode={routeParams.prefillRoomCode}
            isMockMode={routeParams.isMockMode}
          />
        ) : null}

        {screen === 'modes' ? <ModesScreen client={client} store={store} /> : null}

        {screen === 'lobby' ? <LobbyScreen client={client} store={store} /> : null}

        {isGameScreen ? (
          <GameScreen
            client={client}
            store={store}
            showFps={routeParams.showFps}
          />
        ) : null}
      </main>
    </div>
  );
}
