import type { ModeCard } from '@domino/protocol';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { PT_BR, formatMessage, getErrorMessage } from '../i18n/pt-BR';
import { type GameClient, GameClientError } from '../net/types';

export type ModesLoadStatus = 'loading' | 'loaded' | 'empty' | 'error';

export interface ModesListState {
  modes: ModeCard[];
  status: ModesLoadStatus;
  errorMessage: string | null;
  reload: () => void;
}

/** Maps any client or validation error into a user-friendly pt-BR message. */
export function resolveClientError(err: unknown): string {
  if (err instanceof GameClientError) {
    return getErrorMessage(err.code, err.message);
  }
  if (err instanceof Error && err.name === 'ZodError') {
    return getErrorMessage('INVALID_INPUT');
  }
  return PT_BR.errors.UNKNOWN;
}

/** Formats player count range and supported team formats into pt-BR copy. */
export function formatModePlayers(players: ModeCard['players']): string {
  const countLabel =
    players.min === players.max
      ? formatMessage(PT_BR.modes.playersExact, { count: players.min })
      : formatMessage(PT_BR.modes.playersRange, { min: players.min, max: players.max });

  const hasIndividual = players.teamModes.includes('individual');
  const hasPairs = players.teamModes.includes('pairs');
  const teamLabel =
    hasIndividual && hasPairs
      ? PT_BR.modes.teamModesBoth
      : hasPairs
        ? PT_BR.modes.teamModesPairs
        : PT_BR.modes.teamModesIndividual;

  return `${countLabel} · ${teamLabel}`;
}

/** Shared loader hook for fetching public game modes with race-safe retry support. */
export function useModesList(client: GameClient): ModesListState {
  const [modes, setModes] = useState<ModeCard[]>([]);
  const [status, setStatus] = useState<ModesLoadStatus>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const reload = useCallback(() => {
    const seq = ++requestSeqRef.current;
    setStatus('loading');
    setErrorMessage(null);

    client.listModes().then(
      (items) => {
        if (requestSeqRef.current !== seq) return;
        setModes(items);
        setStatus(items.length === 0 ? 'empty' : 'loaded');
      },
      (err) => {
        if (requestSeqRef.current !== seq) return;
        setModes([]);
        setErrorMessage(resolveClientError(err));
        setStatus('error');
      },
    );
  }, [client]);

  useEffect(() => {
    reload();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [reload]);

  return { modes, status, errorMessage, reload };
}
