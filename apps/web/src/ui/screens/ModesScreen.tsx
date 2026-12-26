import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { navigateTo } from '../../app/router';
import { type AppState, appStore } from '../../app/store';
import { PT_BR } from '../../i18n/pt-BR';
import type { GameClient } from '../../net/types';
import { formatModePlayers, useModesList } from '../modeHelpers';
import { ModeDetailModal } from './ModeDetailModal';

export interface ModesScreenProps {
  client: GameClient;
  store?: StoreApi<AppState>;
}

/**
 * GW2 — Game modes catalog screen (`#/modos`).
 * Lists active server modes dynamically, opens server-generated rule details,
 * and sends the selected mode to Home / Create Room.
 */
export function ModesScreen({ client, store = appStore }: ModesScreenProps): JSX.Element {
  const { modes, status, errorMessage, reload } = useModesList(client);
  const [detailModeId, setDetailModeId] = useState<string | null>(null);

  const handleCreateWithMode = (modeId: string): void => {
    store.getState().setSelectedModeId(modeId);
    setDetailModeId(null);
    navigateTo('home', store);
  };

  return (
    <section class="ui-screen" aria-label={PT_BR.modes.screenTitle}>
      <div class="app-card modes-header">
        <div>
          <h1 class="ui-title">{PT_BR.modes.screenTitle}</h1>
          <p class="ui-subtitle" style={{ marginTop: 'var(--space-1)' }}>
            {PT_BR.modes.screenSubtitle}
          </p>
        </div>
        <button
          type="button"
          class="app-btn touch-target"
          onClick={() => navigateTo('home', store)}
        >
          {PT_BR.common.backHome}
        </button>
      </div>

      {status === 'loading' ? (
        <div class="app-card modes-state" role="status">
          <div class="modes-state-row">
            <span class="ui-spinner" aria-hidden="true" />
            <span>{PT_BR.modes.loading}</span>
          </div>
        </div>
      ) : null}

      {status === 'error' ? (
        <div class="app-card modes-state">
          <div class="ui-alert ui-alert--error" role="alert">
            {errorMessage ?? PT_BR.modes.error}
          </div>
          <div>
            <button
              type="button"
              class="app-btn app-btn--primary touch-target"
              onClick={reload}
            >
              {PT_BR.common.retry}
            </button>
          </div>
        </div>
      ) : null}

      {status === 'empty' ? (
        <div class="app-card modes-state" role="status">
          <p class="ui-subtitle">{PT_BR.modes.empty}</p>
        </div>
      ) : null}

      {status === 'loaded' ? (
        <div class="modes-grid">
          {modes.map((mode) => (
            <article key={mode.id} class="app-card mode-card">
              <div class="mode-card-body">
                <h2 class="mode-card-title">{mode.name}</h2>
                <p class="mode-card-desc">{mode.description}</p>
                <p class="mode-card-players">{formatModePlayers(mode.players)}</p>
                {mode.highlights.length > 0 ? (
                  <ul class="mode-highlights">
                    {mode.highlights.slice(0, 4).map((highlight) => (
                      <li key={highlight} class="mode-highlight-item">
                        {highlight}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>

              <div class="mode-card-actions">
                <button
                  type="button"
                  class="app-btn touch-target"
                  onClick={() => setDetailModeId(mode.id)}
                >
                  {PT_BR.modes.viewDetails}
                </button>
                <button
                  type="button"
                  class="app-btn app-btn--primary touch-target"
                  onClick={() => handleCreateWithMode(mode.id)}
                >
                  {PT_BR.modes.createWithMode}
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      <ModeDetailModal
        client={client}
        modeId={detailModeId}
        onClose={() => setDetailModeId(null)}
        onSelectMode={handleCreateWithMode}
      />
    </section>
  );
}
