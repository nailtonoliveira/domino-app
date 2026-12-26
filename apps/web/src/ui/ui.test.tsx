import { CHAT_MAX_LENGTH, PROTOCOL_VERSION, type ClientMessage } from '@domino/protocol';
import { type ComponentChildren, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type StorageLike, createAppStore } from '../app/store';
import { PT_BR } from '../i18n/pt-BR';
import { MockServer } from '../net/mock/MockServer';
import { MOCK_MODES, createLobbyRoomFixture } from '../net/mock/fixtures';
import { type GameClient, GameClientError } from '../net/types';
import { ChatPanel } from './chat/ChatPanel';
import { HomeScreen } from './screens/HomeScreen';
import { LobbyScreen } from './screens/LobbyScreen';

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

function createSpyClient(overrides?: Partial<GameClient>): {
  client: GameClient;
  sent: ClientMessage[];
  connectCalls: Array<{ roomCode: string; token: string }>;
  disconnectCalls: boolean[];
} {
  const sent: ClientMessage[] = [];
  const connectCalls: Array<{ roomCode: string; token: string }> = [];
  const disconnectCalls: boolean[] = [];

  const client: GameClient = {
    getHealth: async () => ({ ok: true }),
    listModes: async () =>
      MOCK_MODES.map(({ rulesSummary: _rulesSummary, ...card }) => card),
    getModeDetail: async (modeId) => MOCK_MODES.find((m) => m.id === modeId) ?? MOCK_MODES[0]!,
    createRoom: async () => ({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      isHost: true,
    }),
    getRoom: async (code) => ({
      code,
      exists: true,
      hasPassword: false,
      players: 1,
      maxPlayers: 4,
      status: 'lobby',
      modeName: 'Cinco Pontos da Família',
    }),
    joinRoom: async (code) => ({
      roomCode: code,
      playerToken: 'tok-guest',
      seat: 1,
      isHost: false,
    }),
    connect: (roomCode, token) => {
      connectCalls.push({ roomCode, token });
    },
    disconnect: (sendLeave = false) => {
      disconnectCalls.push(sendLeave);
    },
    send: (msg) => {
      sent.push(msg);
    },
    onMessage: () => () => {},
    onConnectionChange: () => () => {},
    getConnectionState: () => 'connected',
    ...overrides,
  };

  return { client, sent, connectCalls, disconnectCalls };
}

let container: HTMLDivElement;

function mount(vnode: ComponentChildren): void {
  act(() => {
    render(vnode, container);
  });
}

async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement, value: string): void {
  act(() => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function clickElement(el: HTMLElement): void {
  act(() => {
    el.click();
  });
}

async function submitForm(form: HTMLFormElement): Promise<void> {
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  act(() => {
    render(null, container);
  });
  container.remove();
  vi.restoreAllMocks();
});

describe('C3 — HomeScreen', () => {
  it('renders create and join flows and creates a room saving session and connecting WS', async () => {
    const store = createAppStore(createMemoryStorage());
    const { client, connectCalls } = createSpyClient();

    mount(<HomeScreen client={client} store={store} />);
    await flushPromises();

    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.textContent).toContain(PT_BR.home.createRoom);
    expect(tabs[1]?.textContent).toContain(PT_BR.home.joinRoom);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');

    const nicknameInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    setInputValue(nicknameInput, 'Ana');

    const form = container.querySelector('form') as HTMLFormElement;
    await submitForm(form);

    expect(store.getState().session).toEqual({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      nickname: 'Ana',
    });
    expect(store.getState().screen).toBe('lobby');
    expect(connectCalls).toEqual([{ roomCode: 'MOCK42', token: 'tok-host' }]);
  });

  it('pre-fills ?sala=XYZ789 and focuses the join flow', () => {
    window.history.replaceState({}, '', '/?sala=XYZ789');
    const store = createAppStore(createMemoryStorage());
    const { client } = createSpyClient();

    mount(<HomeScreen client={client} store={store} />);

    const tabs = container.querySelectorAll('[role="tab"]');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');

    const codeInput = container.querySelector('.ui-input--code') as HTMLInputElement;
    expect(codeInput.value).toBe('XYZ789');
    expect(codeInput.getAttribute('maxLength')).toBe('6');
    expect(codeInput.getAttribute('autoCapitalize')).toBe('characters');

    const nicknameInput = container.querySelectorAll('input[type="text"]')[1] as HTMLInputElement;
    expect(document.activeElement).toBe(nicknameInput);
  });

  it('displays loading state while request is pending and disables controls', async () => {
    const store = createAppStore(createMemoryStorage());
    let resolveCreate!: (value: Awaited<ReturnType<GameClient['createRoom']>>) => void;
    const { client } = createSpyClient({
      createRoom: () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    });

    mount(<HomeScreen client={client} store={store} />);
    await flushPromises();

    const nicknameInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    setInputValue(nicknameInput, 'Ana');

    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.textContent).toContain(PT_BR.home.creatingRoom);
    expect(nicknameInput.disabled).toBe(true);

    await act(async () => {
      resolveCreate({
        roomCode: 'MOCK42',
        playerToken: 'tok-host',
        seat: 0,
        isHost: true,
      });
      await Promise.resolve();
    });

    expect(store.getState().screen).toBe('lobby');
  });

  it.each([
    ['ROOM_FULL', PT_BR.errors.ROOM_FULL],
    ['ROOM_NOT_FOUND', PT_BR.errors.ROOM_NOT_FOUND],
    ['BAD_PASSWORD', PT_BR.errors.BAD_PASSWORD],
    ['NICKNAME_TAKEN', PT_BR.errors.NICKNAME_TAKEN],
    ['RATE_LIMITED', PT_BR.errors.RATE_LIMITED],
    ['GAME_ALREADY_STARTED', PT_BR.errors.GAME_ALREADY_STARTED],
  ] as const)('displays friendly pt-BR error for protocol code %s', async (code, expected) => {
    const store = createAppStore(createMemoryStorage());
    const { client } = createSpyClient({
      joinRoom: async () => {
        throw new GameClientError(code, 'Raw error');
      },
    });

    mount(<HomeScreen client={client} store={store} prefillRoomCode="XYZ789" />);

    const nicknameInput = container.querySelectorAll('input[type="text"]')[1] as HTMLInputElement;
    setInputValue(nicknameInput, 'Bruno');

    const form = container.querySelector('form') as HTMLFormElement;
    await submitForm(form);

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(expected);
  });
});

describe('C4 — LobbyScreen', () => {
  it('host sees editable config, team indicators, and disabled Start reason for 3 players in pairs mode', () => {
    const store = createAppStore(createMemoryStorage());
    const { client, sent } = createSpyClient();
    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      nickname: 'Você',
    });
    store.getState().setRoom(
      createLobbyRoomFixture({
        players: [
          { seat: 0, nickname: 'Você', connected: true, team: 0 },
          { seat: 1, nickname: 'Ana', connected: true, team: 1 },
          { seat: 2, nickname: 'Bruno', connected: false, team: 0 },
        ],
        config: {
          teamMode: 'pairs',
        },
      }),
    );

    mount(<LobbyScreen client={client} store={store} />);

    expect(container.textContent).toContain('MOCK42');
    expect(container.textContent).toContain(PT_BR.lobby.hostBadge);
    expect(container.textContent).toContain(PT_BR.lobby.absentStatus);
    expect(container.textContent).toContain(PT_BR.lobby.teamAShort);
    expect(container.textContent).toContain(PT_BR.lobby.teamBShort);

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.lobby.startGame),
    ) as HTMLButtonElement;
    expect(startBtn).toBeTruthy();
    expect(startBtn.disabled).toBe(true);
    expect(container.textContent).toContain(PT_BR.lobby.startDisabledPairsNeedFour);

    // Host steps target points and toggles drawEnabled from optionsSchema
    const incrementPointsBtn = container.querySelector(
      'button[aria-label="Aumentar Meta de pontos"]',
    ) as HTMLButtonElement;
    clickElement(incrementPointsBtn);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        options: {
          targetPoints: 150,
          drawEnabled: false,
          bucho: true,
          bonusPass: true,
        },
      },
    });

    const drawSwitch = container.querySelector(
      `button[role="switch"][aria-label="${PT_BR.lobby.drawEnabledLabel}"]`,
    ) as HTMLButtonElement;
    clickElement(drawSwitch);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        options: {
          targetPoints: 100,
          drawEnabled: true,
          bucho: true,
          bonusPass: true,
        },
      },
    });

    // Host toggles an advantage aid
    const scoringSwitch = container.querySelector(
      `button[role="switch"][aria-label="${PT_BR.lobby.aids.scoringHint}"]`,
    ) as HTMLButtonElement;
    clickElement(scoringSwitch);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: { aids: { scoringHint: true } },
    });
  });

  it('host can swap seats and start when 4 players are present in pairs mode', () => {
    const store = createAppStore(createMemoryStorage());
    const { client, sent, disconnectCalls } = createSpyClient();
    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      nickname: 'Você',
    });
    store.getState().setRoom(
      createLobbyRoomFixture({
        config: {
          teamMode: 'pairs',
        },
      }),
    );

    mount(<LobbyScreen client={client} store={store} />);

    const swapButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent === PT_BR.lobby.swapSeatSelect,
    );
    expect(swapButtons.length).toBe(4);
    clickElement(swapButtons[0] as HTMLButtonElement);

    const swapTargets = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent === PT_BR.lobby.swapSeatTarget,
    );
    clickElement(swapTargets[0] as HTMLButtonElement);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'swapSeats',
      seatA: 0,
      seatB: 1,
    });

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.lobby.startGame),
    ) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(false);
    clickElement(startBtn);
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, t: 'start' });

    const leaveBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === PT_BR.common.leave,
    ) as HTMLButtonElement;
    clickElement(leaveBtn);
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, t: 'leave' });
    expect(disconnectCalls).toEqual([false]);
    expect(store.getState().session).toBeNull();
    expect(store.getState().screen).toBe('home');
  });

  it('non-host sees read-only config view and waiting notice without Start button', () => {
    const store = createAppStore(createMemoryStorage());
    const { client } = createSpyClient();
    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-guest',
      seat: 1,
      nickname: 'Ana',
    });
    store.getState().setRoom(createLobbyRoomFixture());

    mount(<LobbyScreen client={client} store={store} />);

    expect(container.textContent).toContain(PT_BR.lobby.readOnlyConfigNotice);
    expect(container.textContent).toContain(PT_BR.lobby.startDisabledOnlyHost);
    expect(container.querySelector('button[role="switch"]')).toBeNull();

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.lobby.startGame),
    );
    expect(startBtn).toBeUndefined();
  });

  it('supports copy code, copy link, and navigator.share with fallback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: share,
    });

    const store = createAppStore(createMemoryStorage());
    const mock = new MockServer();
    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      nickname: 'Você',
    });
    store.getState().setRoom(createLobbyRoomFixture());

    mount(<LobbyScreen client={mock} store={store} />);

    const copyCodeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.lobby.copyCode),
    ) as HTMLButtonElement;
    await act(async () => {
      copyCodeBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith('MOCK42');

    const copyLinkBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.lobby.copyLink),
    ) as HTMLButtonElement;
    await act(async () => {
      copyLinkBtn.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('?sala=MOCK42'));

    const shareBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.lobby.shareRoom),
    ) as HTMLButtonElement;
    await act(async () => {
      shareBtn.click();
      await Promise.resolve();
    });
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({
        url: expect.stringContaining('?sala=MOCK42'),
      }),
    );
  });
});

describe('C11 — ChatPanel', () => {
  it('renders XSS payload as literal text without creating HTML elements and handles long strings', () => {
    const store = createAppStore(createMemoryStorage());
    const { client } = createSpyClient();
    const xss = '<img src=x onerror=alert(1)>';
    const longUnbroken = 'A'.repeat(120);

    store.getState().addChatMessage({
      id: 'm1',
      seat: 1,
      nickname: '<script>alert(1)</script>',
      text: xss,
      ts: 1000,
    });
    store.getState().addChatMessage({
      id: 'm2',
      seat: 2,
      nickname: 'Bruno',
      text: longUnbroken,
      ts: 2000,
    });

    mount(<ChatPanel client={client} store={store} />);

    // Unread badge shows 2 before opening
    const toggleBtn = container.querySelector('.chat-toggle-btn') as HTMLButtonElement;
    expect(toggleBtn.textContent).toContain('2');
    clickElement(toggleBtn);

    expect(store.getState().chat.isOpen).toBe(true);
    expect(store.getState().chat.unreadCount).toBe(0);
    expect(container.textContent).toContain(PT_BR.chat.notice);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();

    const textNodes = container.querySelectorAll('.chat-msg-text');
    expect(textNodes[0]?.textContent).toBe(xss);
    expect(textNodes[1]?.textContent).toBe(longUnbroken);
  });

  it('enforces 280 char limit, shows counter near limit, and sends chat message', async () => {
    const store = createAppStore(createMemoryStorage());
    const { client, sent } = createSpyClient();
    store.getState().setChatOpen(true);

    mount(<ChatPanel client={client} store={store} />);

    const input = container.querySelector('.chat-form input') as HTMLInputElement;
    expect(input.getAttribute('maxLength')).toBe(String(CHAT_MAX_LENGTH));

    setInputValue(input, 'x'.repeat(300));
    expect(input.value).toHaveLength(CHAT_MAX_LENGTH);
    expect(container.querySelector('.chat-counter')?.textContent).toBe('280/280');

    const form = container.querySelector('.chat-form') as HTMLFormElement;
    await submitForm(form);

    expect(sent).toEqual([
      {
        v: PROTOCOL_VERSION,
        t: 'chat',
        text: 'x'.repeat(CHAT_MAX_LENGTH),
      },
    ]);
    expect(input.value).toBe('');
  });
});
