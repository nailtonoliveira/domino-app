import { ERROR_CODES, PROTOCOL_VERSION, type ServerMessage } from '@domino/protocol';
import { describe, expect, it } from 'vitest';
import { navigateTo, parseHashScreen, parseRouteParams } from './router';
import {
  SESSION_STORAGE_KEY,
  type StorageLike,
  createAppStore,
} from './store';
import { PT_BR, getErrorMessage } from '../i18n/pt-BR';
import {
  createLobbyRoomFixture,
  createMidGameViewFixture,
} from '../net/mock/fixtures';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe('i18n pt-BR', () => {
  it('defines a pt-BR message for every @domino/protocol error code', () => {
    for (const code of Object.values(ERROR_CODES)) {
      const msg = getErrorMessage(code);
      expect(msg.length).toBeGreaterThan(0);
      expect(msg).not.toBe(PT_BR.errors.UNKNOWN);
    }
  });
});

describe('parseRouteParams', () => {
  it('parses sala, mock and fps flags cleanly', () => {
    const parsed = parseRouteParams('?sala=abc234&mock=1&fps=1');
    expect(parsed).toEqual({
      prefillRoomCode: 'ABC234',
      isMockMode: true,
      showFps: true,
    });
  });

  it('ignores invalid room codes in sala query param', () => {
    const parsed = parseRouteParams('?sala=000000');
    expect(parsed.prefillRoomCode).toBeNull();
    expect(parsed.isMockMode).toBe(false);
    expect(parsed.showFps).toBe(false);
  });

  it('parses hash route for /modos and syncs navigateTo', () => {
    expect(parseHashScreen('#/modos')).toBe('modes');
    expect(parseHashScreen('#/modos?foo=1')).toBe('modes');
    expect(parseHashScreen('#/')).toBe('home');
    expect(parseHashScreen('')).toBe('home');

    const store = createAppStore(createMemoryStorage());
    navigateTo('modes', store);
    expect(store.getState().screen).toBe('modes');
    expect(window.location.hash).toBe('#/modos');

    navigateTo('home', store);
    expect(store.getState().screen).toBe('home');
    expect(window.location.hash).toBe('#/');
  });
});

describe('appStore', () => {
  it('persists and restores session from storage and resets cleanly', () => {
    const storage = createMemoryStorage();
    const store1 = createAppStore(storage);

    expect(store1.getState().screen).toBe('home');
    expect(store1.getState().session).toBeNull();

    store1.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-123',
      seat: 0,
      nickname: 'Ana',
    });

    expect(storage.getItem(SESSION_STORAGE_KEY)).toContain('MOCK42');

    // Second store instance restores the saved session
    const store2 = createAppStore(storage);
    expect(store2.getState().session).toEqual({
      roomCode: 'MOCK42',
      playerToken: 'tok-123',
      seat: 0,
      nickname: 'Ana',
    });

    store2.getState().resetSession();
    expect(store2.getState().session).toBeNull();
    expect(store2.getState().screen).toBe('home');
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('navigates home -> lobby -> game -> lobby from server messages', () => {
    const store = createAppStore(createMemoryStorage());
    const lobby = createLobbyRoomFixture();

    store.getState().applyServerMessage({
      v: PROTOCOL_VERSION,
      t: 'room',
      ...lobby,
    });
    expect(store.getState().screen).toBe('lobby');
    expect(store.getState().room?.code).toBe(lobby.code);

    const view = createMidGameViewFixture({ seq: 0 });
    store.getState().applyServerMessage({
      v: PROTOCOL_VERSION,
      t: 'game',
      ...view,
    });
    expect(store.getState().screen).toBe('game');
    expect(store.getState().lastSeq).toBe(0);
    expect(store.getState().game?.seq).toBe(0);

    // Rematch returns to lobby and clears game state
    store.getState().applyServerMessage({
      v: PROTOCOL_VERSION,
      t: 'room',
      ...lobby,
      status: 'lobby',
    });
    expect(store.getState().screen).toBe('lobby');
    expect(store.getState().game).toBeNull();
    expect(store.getState().lastSeq).toBe(-1);
  });

  it('ignores stale game seq and tracks events/presence/chat/errors', () => {
    const store = createAppStore(createMemoryStorage());
    const view2 = createMidGameViewFixture({ seq: 2 });
    const view1 = createMidGameViewFixture({ seq: 1 });

    store.getState().setGame(view2);
    expect(store.getState().lastSeq).toBe(2);

    // Stale seq <= 2 must be ignored
    store.getState().setGame(view1);
    expect(store.getState().lastSeq).toBe(2);

    // Events
    const eventMsg: ServerMessage = {
      v: PROTOCOL_VERSION,
      t: 'event',
      seq: 2,
      events: [{ type: 'drew', seat: 1 }],
    };
    store.getState().applyServerMessage(eventMsg);
    expect(store.getState().lastEvents).toEqual([{ type: 'drew', seat: 1 }]);

    // Chat unread counter & clear on open
    store.getState().applyServerMessage({
      v: PROTOCOL_VERSION,
      t: 'chat',
      id: 'c1',
      seat: 1,
      nickname: 'Ana',
      text: 'Olá!',
      ts: 1000,
    });
    expect(store.getState().chat.messages).toHaveLength(1);
    expect(store.getState().chat.unreadCount).toBe(1);

    store.getState().setChatOpen(true);
    expect(store.getState().chat.isOpen).toBe(true);
    expect(store.getState().chat.unreadCount).toBe(0);

    // Presence
    store.getState().applyServerMessage({
      v: PROTOCOL_VERSION,
      t: 'presence',
      seat: 2,
      connected: false,
      graceEndsAt: 99_999,
    });
    expect(store.getState().presence[2]).toEqual({
      connected: false,
      graceEndsAt: 99_999,
    });

    // Error banner mapped to pt-BR
    store.getState().applyServerMessage({
      v: PROTOCOL_VERSION,
      t: 'error',
      code: 'NOT_YOUR_TURN',
      message: 'Raw server message',
    });
    expect(store.getState().errorBanner).toBe(PT_BR.errors.NOT_YOUR_TURN);
  });
});
