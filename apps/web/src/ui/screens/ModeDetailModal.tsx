import type { ModeDetail } from '@domino/protocol';
import type { JSX } from 'preact';
import { useCallback, useEffect, useId, useRef, useState } from 'preact/hooks';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { GameClient } from '../../net/types';
import { formatModePlayers, resolveClientError } from '../modeHelpers';

export interface ModeDetailModalProps {
  client: GameClient;
  modeId: string | null;
  onClose: () => void;
  onSelectMode: (modeId: string) => void;
}

type DetailStatus = 'loading' | 'loaded' | 'error';

/**
 * Modal displaying server-provided `ModeDetail` (`rulesSummary`, players, highlights)
 * with loading/error/retry states and CTA to create a room with the selected mode.
 */
export function ModeDetailModal({
  client,
  modeId,
  onClose,
  onSelectMode,
}: ModeDetailModalProps): JSX.Element | null {
  const titleId = useId();
  const [status, setStatus] = useState<DetailStatus>('loading');
  const [detail, setDetail] = useState<ModeDetail | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadDetail = useCallback(() => {
    if (!modeId) return;
    const seq = ++requestSeqRef.current;
    setStatus('loading');
    setDetail(null);
    setErrorMessage(null);

    client.getModeDetail(modeId).then(
      (data) => {
        if (requestSeqRef.current !== seq) return;
        setDetail(data);
        setStatus('loaded');
      },
      (err) => {
        if (requestSeqRef.current !== seq) return;
        setErrorMessage(resolveClientError(err));
        setStatus('error');
      },
    );
  }, [client, modeId]);

  useEffect(() => {
    if (!modeId) return;
    loadDetail();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [modeId, loadDetail]);

  useEffect(() => {
    if (!modeId) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [modeId, onClose]);

  if (!modeId) {
    return null;
  }

  return (
    <div
      class="mode-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        class="mode-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        {status === 'loading' ? (
          <div class="modes-state" role="status">
            <h2 id={titleId} class="mode-modal-title">
              {PT_BR.modes.loadingDetail}
            </h2>
            <div class="modes-state-row">
              <span class="ui-spinner" aria-hidden="true" />
              <span>{PT_BR.common.loading}</span>
            </div>
            <div class="mode-modal-actions">
              <button type="button" class="app-btn touch-target" onClick={onClose}>
                {PT_BR.common.close}
              </button>
            </div>
          </div>
        ) : null}

        {status === 'error' ? (
          <div class="modes-state">
            <h2 id={titleId} class="mode-modal-title">
              {PT_BR.modes.detailError}
            </h2>
            <div class="ui-alert ui-alert--error" role="alert">
              {errorMessage ?? PT_BR.modes.detailError}
            </div>
            <div class="mode-modal-actions">
              <button
                type="button"
                class="app-btn app-btn--primary touch-target"
                onClick={loadDetail}
              >
                {PT_BR.common.retry}
              </button>
              <button type="button" class="app-btn touch-target" onClick={onClose}>
                {PT_BR.common.close}
              </button>
            </div>
          </div>
        ) : null}

        {status === 'loaded' && detail ? (
          <>
            <header class="mode-modal-header">
              <div class="mode-modal-title-row">
                <h2 id={titleId} class="mode-modal-title">
                  {detail.name}
                </h2>
                <span class="ui-badge">
                  {formatMessage(PT_BR.modes.versionBadge, { version: detail.version })}
                </span>
              </div>
              {detail.description ? (
                <p class="ui-subtitle">{detail.description}</p>
              ) : null}
              <p class="mode-card-players">{formatModePlayers(detail.players)}</p>
            </header>

            {detail.highlights.length > 0 ? (
              <div class="mode-modal-section">
                <h3 class="mode-modal-section-title">{PT_BR.modes.highlightsTitle}</h3>
                <ul class="mode-highlights">
                  {detail.highlights.slice(0, 4).map((item) => (
                    <li key={item} class="mode-highlight-item">
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div class="mode-modal-section">
              <h3 class="mode-modal-section-title">{PT_BR.modes.rulesTitle}</h3>
              {detail.rulesSummary.length > 0 ? (
                <ul class="mode-rules-list">
                  {detail.rulesSummary.map((rule, index) => (
                    <li key={`${index}-${rule}`}>{rule}</li>
                  ))}
                </ul>
              ) : (
                <p class="ui-subtitle">{PT_BR.modes.noRulesSummary}</p>
              )}
            </div>

            <div class="mode-modal-actions">
              <button
                type="button"
                class="app-btn app-btn--primary touch-target"
                onClick={() => onSelectMode(detail.id)}
              >
                {PT_BR.modes.createWithMode}
              </button>
              <button type="button" class="app-btn touch-target" onClick={onClose}>
                {PT_BR.common.close}
              </button>
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}
