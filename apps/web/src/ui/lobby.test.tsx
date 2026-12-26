import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type ModeCard,
  type RoomOptionPublic,
} from '@domino/protocol';
import { type ComponentChildren, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type StorageLike, createAppStore } from '../app/store';
import { PT_BR, formatMessage } from '../i18n/pt-BR';
import { MockServer } from '../net/mock/MockServer';
import { MOCK_MODES, createLobbyRoomFixture } from '../net/mock/fixtures';
import { type GameClient } from '../net/types';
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
} {
  const sent: ClientMessage[] = [];
  const client: GameClient = {
    getHealth: async () => ({ ok: true }),
    listModes: async () => MOCK_MODES.map(({ rulesSummary: _r, ...card }) => card),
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
      players: 4,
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
    connect: () => {},
    disconnect: () => {},
    send: (msg) => {
      sent.push(msg);
    },
    onMessage: () => () => {},
    onConnectionChange: () => () => {},
    getConnectionState: () => 'connected',
    ...overrides,
  };
  return { client, sent };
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

function clickElement(el: HTMLElement): void {
  act(() => {
    el.click();
  });
}

function selectValue(select: HTMLSelectElement, value: string): void {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => {
    render(null, container);
  });
  container.remove();
  vi.restoreAllMocks();
});

describe('GW3 — Dynamic LobbyScreen', () => {
  it('renders boolean, enum, and number options purely from optionsSchema and sends setConfig', async () => {
    const customSchema: RoomOptionPublic[] = [
      {
        key: 'specialFlag',
        label: 'Regra especial booleana',
        help: 'Ativa uma regra customizada vinda do servidor.',
        type: 'boolean',
        default: false,
      },
      {
        key: 'openingRule',
        label: 'Abertura da rodada',
        help: 'Define como a primeira pedra é escolhida.',
        type: 'enum',
        default: 'highest-double',
        choices: [
          { value: 'highest-double', label: 'Maior carro' },
          { value: 'six-six', label: 'Sena (6-6)' },
          { value: 'any-piece', label: 'Livre' },
        ],
      },
      {
        key: 'roundLimit',
        label: 'Limite de rodadas',
        help: 'Entre 3 e 9 rodadas.',
        type: 'number',
        default: 5,
        min: 3,
        max: 9,
        step: 2,
      },
    ];

    const customModes: ModeCard[] = [
      {
        id: 'modo-custom',
        name: 'Modo Customizado',
        description: 'Modo de teste totalmente orientado por dados.',
        version: 4,
        players: { min: 2, max: 4, teamModes: ['individual', 'pairs'] },
        highlights: ['Schema dinâmico'],
        options: customSchema,
      },
    ];

    const store = createAppStore(createMemoryStorage());
    const { client, sent } = createSpyClient({
      listModes: async () => customModes,
    });

    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      nickname: 'Você',
    });
    store.getState().setRoom({
      code: 'MOCK42',
      status: 'lobby',
      hostSeat: 0,
      config: {
        modeId: 'modo-custom',
        modeName: 'Modo Customizado',
        modeVersion: 4,
        options: {
          specialFlag: false,
          openingRule: 'highest-double',
          roundLimit: 5,
        },
        teamMode: 'individual',
        aids: createLobbyRoomFixture().config.aids,
      },
      optionsSchema: customSchema,
      rulesSummary: ['Regra customizada 1.', 'Regra customizada 2.'],
      players: createLobbyRoomFixture().players,
      maxPlayers: 4,
    });

    mount(<LobbyScreen client={client} store={store} />);
    await flushPromises();

    // Mode name and version badge
    expect(container.textContent).toContain('Modo Customizado');
    expect(container.textContent).toContain('v4');
    // Help texts rendered
    expect(container.textContent).toContain('Ativa uma regra customizada vinda do servidor.');
    expect(container.textContent).toContain('Define como a primeira pedra é escolhida.');
    expect(container.textContent).toContain('Entre 3 e 9 rodadas.');

    // Boolean toggle
    const boolSwitch = container.querySelector(
      'button[role="switch"][aria-label="Regra especial booleana"]',
    ) as HTMLButtonElement;
    expect(boolSwitch.getAttribute('aria-checked')).toBe('false');
    clickElement(boolSwitch);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        options: {
          specialFlag: true,
          openingRule: 'highest-double',
          roundLimit: 5,
        },
      },
    });

    // Enum segmented choice
    const enumGroup = container.querySelector(
      '[role="group"][aria-label="Abertura da rodada"]',
    ) as HTMLElement;
    const enumButtons = Array.from(enumGroup.querySelectorAll('button'));
    expect(enumButtons.map((b) => b.textContent)).toEqual([
      'Maior carro',
      'Sena (6-6)',
      'Livre',
    ]);
    expect(enumButtons[0]?.getAttribute('aria-pressed')).toBe('true');
    clickElement(enumButtons[1] as HTMLButtonElement);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        options: {
          specialFlag: false,
          openingRule: 'six-six',
          roundLimit: 5,
        },
      },
    });

    // Number stepper (- / value / +)
    const decBtn = container.querySelector(
      `button[aria-label="${formatMessage(PT_BR.lobby.decrementOptionAria, {
        label: 'Limite de rodadas',
      })}"]`,
    ) as HTMLButtonElement;
    const incBtn = container.querySelector(
      `button[aria-label="${formatMessage(PT_BR.lobby.incrementOptionAria, {
        label: 'Limite de rodadas',
      })}"]`,
    ) as HTMLButtonElement;
    expect(container.querySelector('.lobby-stepper-value')?.textContent).toBe('5');

    clickElement(decBtn);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        options: {
          specialFlag: false,
          openingRule: 'highest-double',
          roundLimit: 3,
        },
      },
    });

    clickElement(incBtn);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'setConfig',
      config: {
        options: {
          specialFlag: false,
          openingRule: 'highest-double',
          roundLimit: 7,
        },
      },
    });
  });

  it('shows Bucho option for cinco-pontos-familia and omits it for cinco-pontos-mvp', async () => {
    const store = createAppStore(createMemoryStorage());
    const { client } = createSpyClient();
    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      nickname: 'Você',
    });

    store.getState().setRoom(
      createLobbyRoomFixture({ config: { modeId: 'cinco-pontos-familia' } }),
    );
    mount(<LobbyScreen client={client} store={store} />);
    await flushPromises();
    expect(container.textContent).toContain('Bucho');

    act(() => {
      store.getState().setRoom(
        createLobbyRoomFixture({ config: { modeId: 'cinco-pontos-mvp' } }),
      );
    });
    expect(container.textContent).not.toContain('Bucho');
  });

  it('requires confirmation before switching mode and updates optionsSchema and rulesSummary via MockServer', async () => {
    const store = createAppStore(createMemoryStorage());
    const mock = new MockServer();
    mock.onMessage((msg) => {
      store.getState().applyServerMessage(msg);
    });

    await mock.createRoom({
      nickname: 'Você',
      modeId: 'cinco-pontos-familia',
    });
    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'mock-token-seat-0',
      seat: 0,
      nickname: 'Você',
    });
    mock.connect('MOCK42', 'mock-token-seat-0');

    mount(<LobbyScreen client={mock} store={store} />);
    await flushPromises();

    // Mutate an option first to verify mode switch resets options
    const buchoSwitch = container.querySelector(
      'button[role="switch"][aria-label*="Bucho"]',
    ) as HTMLButtonElement;
    clickElement(buchoSwitch);
    expect(store.getState().room?.config.options.bucho).toBe(false);
    expect(store.getState().room?.rulesSummary).toContain(
      'Bucho desligado: apenas 2 braços (esquerda e direita) ficam abertos.',
    );

    const modeSelect = container.querySelector(
      `select[aria-label="${PT_BR.lobby.modeSwitchLabel}"]`,
    ) as HTMLSelectElement;
    selectValue(modeSelect, 'cinco-pontos-mvp');

    // Confirmation dialog appears; mode has not switched yet
    const confirmDialog = container.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(confirmDialog).toBeTruthy();
    expect(confirmDialog.textContent).toContain(PT_BR.lobby.modeSwitchConfirmMessage);
    expect(store.getState().room?.config.modeId).toBe('cinco-pontos-familia');

    // Cancel aborts switch
    const cancelBtn = Array.from(confirmDialog.querySelectorAll('button')).find(
      (b) => b.textContent === PT_BR.common.cancel,
    ) as HTMLButtonElement;
    clickElement(cancelBtn);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(store.getState().room?.config.modeId).toBe('cinco-pontos-familia');

    // Select again and confirm
    selectValue(modeSelect, 'cinco-pontos-mvp');
    const confirmBtn = Array.from(
      (container.querySelector('[role="alertdialog"]') as HTMLElement).querySelectorAll('button'),
    ).find((b) => b.textContent === PT_BR.common.confirm) as HTMLButtonElement;
    clickElement(confirmBtn);

    expect(store.getState().room?.config.modeId).toBe('cinco-pontos-mvp');
    expect(store.getState().room?.config.modeName).toBe('Cinco Pontos (Clássico)');
    expect(store.getState().room?.config.options).toEqual({
      targetPoints: 100,
      drawEnabled: false,
    });
    expect(container.textContent).not.toContain('Bucho');
    expect(store.getState().room?.rulesSummary).toContain(
      'Apenas 2 braços (esquerda e direita) ficam abertos.',
    );
  });

  it('shows read-only mode, options, and aids for non-owner without triggering setConfig', async () => {
    const store = createAppStore(createMemoryStorage());
    const { client, sent } = createSpyClient();

    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-guest',
      seat: 1,
      nickname: 'Ana',
    });
    store.getState().setRoom(
      createLobbyRoomFixture({
        config: {
          modeId: 'cinco-pontos-familia',
          options: {
            targetPoints: 150,
            drawEnabled: true,
            bucho: true,
            bonusPass: false,
          },
          teamMode: 'pairs',
        },
      }),
    );

    mount(<LobbyScreen client={client} store={store} />);
    await flushPromises();

    expect(container.textContent).toContain('Cinco Pontos da Família');
    expect(container.textContent).toContain('v1');
    expect(container.textContent).toContain(PT_BR.lobby.readOnlyConfigNotice);
    expect(container.textContent).toContain('150');
    expect(container.textContent).toContain('Bucho');
    expect(container.querySelector(`select[aria-label="${PT_BR.lobby.modeSwitchLabel}"]`)).toBeNull();
    expect(container.querySelector('button[role="switch"]')).toBeNull();
    expect(container.querySelector('.lobby-stepper')).toBeNull();

    // Non-host can still expand the rules summary
    const rulesToggle = container.querySelector('.lobby-rules-toggle') as HTMLButtonElement;
    clickElement(rulesToggle);
    expect(container.textContent).toContain('Bucho ligado: o primeiro carro abre até 4 braços.');
    expect(sent).toEqual([]);
  });

  it('toggles collapsible rulesSummary open/closed and renders server-provided sentences', async () => {
    const store = createAppStore(createMemoryStorage());
    const { client } = createSpyClient();
    const customSummary = [
      'Frase dinâmica vinda do servidor A.',
      'Frase dinâmica vinda do servidor B.',
    ];

    store.getState().setSession({
      roomCode: 'MOCK42',
      playerToken: 'tok-host',
      seat: 0,
      nickname: 'Você',
    });
    store.getState().setRoom(
      createLobbyRoomFixture({
        rulesSummary: customSummary,
      }),
    );

    mount(<LobbyScreen client={client} store={store} />);
    await flushPromises();

    const toggle = container.querySelector('.lobby-rules-toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Frase dinâmica vinda do servidor A.');

    clickElement(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Frase dinâmica vinda do servidor A.');
    expect(container.textContent).toContain('Frase dinâmica vinda do servidor B.');

    clickElement(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Frase dinâmica vinda do servidor A.');
  });
});
