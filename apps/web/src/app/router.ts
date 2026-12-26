import { RoomCodeSchema, type RoomCode } from '@domino/protocol';
import type { StoreApi } from 'zustand/vanilla';
import { type AppScreen, type AppState, appStore } from './store';

export interface RouteParams {
  prefillRoomCode: RoomCode | null;
  isMockMode: boolean;
  showFps: boolean;
}

/** Parses URL query parameters (`?sala=ABC123`, `?mock=1`, `?fps=1`) safely. */
export function parseRouteParams(search?: string): RouteParams {
  const rawSearch =
    search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const params = new URLSearchParams(rawSearch);

  const rawRoom = params.get('sala');
  let prefillRoomCode: RoomCode | null = null;
  if (rawRoom) {
    const parsed = RoomCodeSchema.safeParse(rawRoom);
    if (parsed.success) {
      prefillRoomCode = parsed.data;
    }
  }

  return {
    prefillRoomCode,
    isMockMode: params.get('mock') === '1',
    showFps: params.get('fps') === '1',
  };
}

/** State-based router navigation helper updating the store's active screen. */
export function navigateTo(
  screen: AppScreen,
  store: StoreApi<AppState> = appStore,
): void {
  store.getState().setScreen(screen);
}
