import type { CreateRoomRequest, ModeCard, ModeDetail } from '@domino/protocol';
import { type ComponentChildren, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { type StorageLike, createAppStore } from '../app/store';
import { PT_BR } from '../i18n/pt-BR';
import { type GameClient, GameClientError } from '../net/types';
import { HomeScreen } from './screens/HomeScreen';
import { ModesScreen } from './screens/ModesScreen';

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

const DYNAMIC_MODES: readonly ModeDetail[] = [
  {
    id: 'modo-alfa',
    name: 'Modo Alfa Dinâmico',
    description: 'Primeiro modo vindo apenas do servidor.',
    version: 3,
    players: { min: 2, max: 4, teamModes: ['individual', 'pairs'] },
    highlights: ['Bucho especial', 'Passe +30', 'Meta 150', 'Sem compra'],
    options: [],
    rulesSummary: [
      'Regra dinâmica alfa 1.',
      'Regra dinâmica alfa 2.',
    ],
  },
  {
    id: 'modo-beta',
    name: 'Modo Beta Duplas',
    description: 'Segundo modo exclusivo para duplas.',
    version: 1,
    players: { min: 4, max: 4, teamModes: ['pairs'] },
    highlights: ['Somente duplas', 'Bater com carro +25'],
    options: [],
    rulesSummary: [
      'Regra dinâmica beta 1.',
      'Regra dinâmica beta 2.',
    ],
  },
];

function toCards(items: readonly ModeDetail[]): ModeCard[] {
  return items.map(({ rulesSummary: _rulesSummary, ...card }) => card);
}

function createModesSpyClient(overrides?: Partial<GameClient>): {
  client: GameClient;
  createRoomCalls: CreateRoomRequest[];
} {
  const createRoomCalls: CreateRoomRequest[] = [];

  const client: GameClient = {
    getHealth: async () => ({ ok: true }),
    listModes: async () => toCards(DYNAMIC_MODES),
    getModeDetail: async (modeId) => {
      const found = DYNAMIC_MODES.find((m) => m.id === modeId);
      if (!found) {
        throw new GameClientError('MODE_NOT_FOUND', 'Not found', { status: 404 });
      }
      return found;
    },
    createRoom: async (req) => {
      createRoomCalls.push(req);
      return {
        roomCode: 'MOCK42',
        playerToken: 'tok-host',
        seat: 0,
        isHost: true,
      };
    },
    getRoom: async (code) => ({
      code,
      exists: true,
      hasPassword: false,
      players: 1,
      maxPlayers: 4,
      status: 'lobby',
      modeName: 'Modo Alfa Dinâmico',
    }),
    joinRoom: async (code) => ({
      roomCode: code,
      playerToken: 'tok-guest',
      seat: 1,
      isHost: false,
    }),
    connect: () => {},
    disconnect: () => {},
    send: () => {},
    onMessage: () => () => {},
    onConnectionChange: () => () => {},
    getConnectionState: () => 'disconnected',
    ...overrides,
  };

  return { client, createRoomCalls };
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

function setSelectValue(select: HTMLSelectElement, value: string): void {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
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
  window.location.hash = '';
});

afterEach(() => {
  act(() => {
    render(null, container);
  });
  container.remove();
  window.location.hash = '';
  vi.restoreAllMocks();
});

describe('GW2 — ModesScreen (/modos)', () => {
  it('shows loading state then renders dynamic mode cards from listModes() without hardcoding', async () => {
    let resolveModes!: (modes: ModeCard[]) => void;
    const { client } = createModesSpyClient({
      listModes: () =>
        new Promise((resolve) => {
          resolveModes = resolve;
        }),
    });
    const store = createAppStore(createMemoryStorage());

    mount(<ModesScreen client={client} store={store} />);
    expect(container.textContent).toContain(PT_BR.modes.loading);

    await act(async () => {
      resolveModes(toCards(DYNAMIC_MODES));
      await Promise.resolve();
    });

    const cards = container.querySelectorAll('.mode-card');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain('Modo Alfa Dinâmico');
    expect(cards[0]?.textContent).toContain('Primeiro modo vindo apenas do servidor.');
    expect(cards[0]?.textContent).toContain('2–4 jogadores · Individual ou Duplas');
    expect(cards[0]?.textContent).toContain('Bucho especial');
    expect(cards[1]?.textContent).toContain('Modo Beta Duplas');
    expect(cards[1]?.textContent).toContain('4 jogadores · Duplas');
  });

  it('shows empty state when server returns no active modes', async () => {
    const { client } = createModesSpyClient({
      listModes: async () => [],
    });
    const store = createAppStore(createMemoryStorage());

    mount(<ModesScreen client={client} store={store} />);
    await flushPromises();

    expect(container.textContent).toContain(PT_BR.modes.empty);
    expect(container.querySelectorAll('.mode-card')).toHaveLength(0);
  });

  it('shows error state and retries fetching modes when clicking Tentar novamente', async () => {
    let attempts = 0;
    const { client } = createModesSpyClient({
      listModes: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new GameClientError('NETWORK_ERROR', 'Offline');
        }
        return toCards(DYNAMIC_MODES);
      },
    });
    const store = createAppStore(createMemoryStorage());

    mount(<ModesScreen client={client} store={store} />);
    await flushPromises();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(PT_BR.errors.NETWORK_ERROR);

    const retryBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === PT_BR.common.retry,
    ) as HTMLButtonElement;
    expect(retryBtn).toBeDefined();

    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(attempts).toBe(2);
    expect(container.querySelectorAll('.mode-card')).toHaveLength(2);
  });

  it('opens ModeDetailModal with rulesSummary, handles detail error/retry, and navigates to Home with selected mode', async () => {
    let detailAttempts = 0;
    const { client } = createModesSpyClient({
      getModeDetail: async (modeId) => {
        detailAttempts += 1;
        if (detailAttempts === 1) {
          throw new GameClientError('NETWORK_ERROR', 'Timeout');
        }
        const found = DYNAMIC_MODES.find((m) => m.id === modeId);
        if (!found) {
          throw new GameClientError('MODE_NOT_FOUND', 'Missing');
        }
        return found;
      },
    });
    const store = createAppStore(createMemoryStorage());

    mount(<ModesScreen client={client} store={store} />);
    await flushPromises();

    const detailButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === PT_BR.modes.viewDetails,
    );
    expect(detailButtons).toHaveLength(2);

    act(() => {
      detailButtons[1]?.click();
    });
    await flushPromises();

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain(PT_BR.errors.NETWORK_ERROR);

    const retryBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === PT_BR.common.retry,
    ) as HTMLButtonElement;
    act(() => {
      retryBtn.click();
    });
    await flushPromises();

    expect(dialog?.textContent).toContain('Modo Beta Duplas');
    expect(dialog?.textContent).toContain('Regra dinâmica beta 1.');
    expect(dialog?.textContent).toContain('Regra dinâmica beta 2.');

    const ctaBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === PT_BR.modes.createWithMode,
    ) as HTMLButtonElement;
    act(() => {
      ctaBtn.click();
    });

    expect(store.getState().selectedModeId).toBe('modo-beta');
    expect(store.getState().screen).toBe('home');
  });
});

describe('GW2 — HomeScreen Mode Selector & App #/modos flow', () => {
  it('shows loading, empty, and error (+ retry) states on HomeScreen mode selector and disables submit when unavailable', async () => {
    let resolveFirst!: (modes: ModeCard[]) => void;
    let callCount = 0;
    const { client } = createModesSpyClient({
      listModes: () => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(toCards(DYNAMIC_MODES));
      },
    });
    const store = createAppStore(createMemoryStorage());

    mount(<HomeScreen client={client} store={store} />);
    expect(container.textContent).toContain(PT_BR.home.modeLoading);
    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Empty state disables room creation
    await act(async () => {
      resolveFirst([]);
      await Promise.resolve();
    });
    expect(container.textContent).toContain(PT_BR.home.modeEmpty);
    expect(submitBtn.disabled).toBe(true);

    // Error + retry recovers cleanly
    let errorAttempts = 0;
    const { client: errorClient } = createModesSpyClient({
      listModes: async () => {
        errorAttempts += 1;
        if (errorAttempts === 1) {
          throw new GameClientError('NETWORK_ERROR', 'Failed');
        }
        return toCards(DYNAMIC_MODES);
      },
    });

    mount(<HomeScreen client={errorClient} store={createAppStore(createMemoryStorage())} />);
    await flushPromises();

    expect(container.textContent).toContain(PT_BR.errors.NETWORK_ERROR);
    expect((container.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(
      true,
    );

    const retryBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === PT_BR.common.retry,
    ) as HTMLButtonElement;
    await act(async () => {
      retryBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const select = container.querySelector('select') as HTMLSelectElement;
    expect(select.value).toBe('modo-alfa');
    expect((container.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('defaults to first mode, switches mode in Create Room selector, and submits selected modeId', async () => {
    const { client, createRoomCalls } = createModesSpyClient();
    const store = createAppStore(createMemoryStorage());

    mount(<HomeScreen client={client} store={store} />);
    await flushPromises();

    const select = container.querySelector('select') as HTMLSelectElement;
    expect(select.value).toBe('modo-alfa');
    expect(container.textContent).toContain('2–4 jogadores · Individual ou Duplas');

    setSelectValue(select, 'modo-beta');
    expect(select.value).toBe('modo-beta');
    expect(container.textContent).toContain('4 jogadores · Duplas');

    const nicknameInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    setInputValue(nicknameInput, 'Carlos');

    const form = container.querySelector('form') as HTMLFormElement;
    await submitForm(form);

    expect(createRoomCalls).toEqual([
      {
        nickname: 'Carlos',
        modeId: 'modo-beta',
      },
    ]);
  });

  it('completes full App flow: Home -> #/modos -> ModeDetail -> "Criar sala com este modo" -> createRoom with pre-selected modeId', async () => {
    const { client, createRoomCalls } = createModesSpyClient();
    const store = createAppStore(createMemoryStorage());

    mount(<App client={client} store={store} />);
    await flushPromises();

    // Navigate from Home to /modos
    const browseBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === PT_BR.home.browseModes,
    ) as HTMLButtonElement;
    act(() => {
      browseBtn.click();
    });
    await flushPromises();

    expect(store.getState().screen).toBe('modes');
    expect(window.location.hash).toBe('#/modos');
    expect(container.querySelectorAll('.mode-card')).toHaveLength(2);

    // Open detail of second mode ("modo-beta")
    const viewRuleBtns = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === PT_BR.modes.viewDetails,
    );
    act(() => {
      viewRuleBtns[1]?.click();
    });
    await flushPromises();

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Regra dinâmica beta 1.');

    // Click primary CTA "Criar sala com este modo"
    const createWithModeBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === PT_BR.modes.createWithMode,
    ) as HTMLButtonElement;
    act(() => {
      createWithModeBtn.click();
    });
    await flushPromises();

    expect(store.getState().screen).toBe('home');
    expect(window.location.hash).toBe('#/');

    const select = container.querySelector('select') as HTMLSelectElement;
    expect(select.value).toBe('modo-beta');

    const nicknameInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    setInputValue(nicknameInput, 'Mariana');

    const form = container.querySelector('form') as HTMLFormElement;
    await submitForm(form);

    expect(createRoomCalls).toEqual([
      {
        nickname: 'Mariana',
        modeId: 'modo-beta',
      },
    ]);
    expect(store.getState().screen).toBe('lobby');
  });
});
