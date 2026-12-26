import { PROTOCOL_VERSION, type ClientMessage, type GameEvent, type PlayerView } from '@domino/protocol';
import { type ComponentChildren, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type StorageLike, createAppStore } from '../app/store';
import { PT_BR } from '../i18n/pt-BR';
import {
  BONUS_SCENARIO_IDS,
  MOCK_MODES,
  createBonusRoundEndViewFixture,
  createBonusScenarioFixture,
  createBuchoFourArmsViewFixture,
  createGameEndViewFixture,
  createLobbyRoomFixture,
  createMidGameViewFixture,
  createRoundEndViewFixture,
} from '../net/mock/fixtures';
import { MockServer } from '../net/mock/MockServer';
import type { GameClient } from '../net/types';
import { GameEndModal } from './screens/GameEndModal';
import { GameScreen } from './screens/GameScreen';
import { RoundEndModal } from './screens/RoundEndModal';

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

function createSpyClient(): {
  client: GameClient;
  sent: ClientMessage[];
  disconnectCalls: boolean[];
} {
  const sent: ClientMessage[] = [];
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
      players: 4,
      maxPlayers: 4,
      status: 'playing',
      modeName: 'Cinco Pontos da Família',
    }),
    joinRoom: async (code) => ({
      roomCode: code,
      playerToken: 'tok-guest',
      seat: 1,
      isHost: false,
    }),
    connect: () => {},
    disconnect: (sendLeave = false) => {
      disconnectCalls.push(sendLeave);
    },
    send: (msg) => {
      sent.push(msg);
    },
    onMessage: () => () => {},
    onConnectionChange: () => () => {},
    getConnectionState: () => 'connected',
  };

  return { client, sent, disconnectCalls };
}

let container: HTMLDivElement;

function mount(vnode: ComponentChildren): void {
  act(() => {
    render(vnode, container);
  });
}

function clickElement(el: Element): void {
  act(() => {
    (el as HTMLElement).click();
  });
}

function setupPlayingStore(view: PlayerView, turnAlert = true) {
  const store = createAppStore(createMemoryStorage());
  store.getState().setSession({
    roomCode: 'MOCK42',
    playerToken: 'tok-host',
    seat: 0,
    nickname: 'Você',
  });
  store.getState().setRoom(
    createLobbyRoomFixture({
      status: 'playing',
      config: {
        ...createLobbyRoomFixture().config,
        aids: {
          ...createLobbyRoomFixture().config.aids,
          turnAlert,
        },
      },
    }),
  );
  store.getState().setGame(view);
  return store;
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('C10 — GameScreen HUD, Aids & HandTray', () => {
  it('shows each aid strictly when included in game.aids and hides when omitted', () => {
    const { client } = createSpyClient();

    // All aids ON
    const fullView = createMidGameViewFixture({
      seq: 1,
      aids: {
        highlightPlayable: true,
        showEnds: true,
        showBoneyardCount: true,
        showHandCounts: true,
        scoringHint: true,
        remainingCount: true,
        suggestBestMove: true,
      },
    });
    // Force a multiple-of-5 ends sum and deterministic scoring/suggested aids to test all badges
    fullView.board.openEnds = [
      { arm: 'left', value: 2, double: false },
      { arm: 'right', value: 3, double: false },
    ];
    fullView.board.endsSum = 5;
    fullView.aids.endsSum = 5;
    fullView.aids.scoringMoves = [{ pieceId: '2-5', arm: 'left', points: 10 }];
    fullView.aids.suggested = { pieceId: '2-5', arm: 'left' };

    const store = setupPlayingStore(fullView);
    mount(<GameScreen client={client} store={store} />);

    // ends + multiple of 5 highlight
    const endsAid = container.querySelector('[data-aid="ends"]');
    expect(endsAid?.textContent).toContain('2 | 3');
    expect(endsAid?.textContent).toContain('Soma: 5');
    expect(endsAid?.querySelector('.hud-ends-sum--multi5')).not.toBeNull();

    // boneyardCount
    const boneyardAid = container.querySelector('[data-aid="boneyardCount"]');
    expect(boneyardAid?.textContent).toContain('Compra: 5');

    // handCounts (opponents only)
    const handCountsAid = container.querySelector('[data-aid="handCounts"]');
    expect(handCountsAid?.textContent).toContain('Ana: 5');
    expect(handCountsAid?.textContent).toContain('Bruno: 5');
    expect(handCountsAid?.textContent).toContain('Carla: 5');

    // remainingByNumber toggleable bar
    const remainingAid = container.querySelector('[data-aid="remainingByNumber"]');
    expect(remainingAid).not.toBeNull();
    expect(remainingAid?.querySelectorAll('.hud-remaining-pill')).toHaveLength(7);
    const toggleBtn = remainingAid?.querySelector('.hud-aid-toggle') as HTMLButtonElement;
    clickElement(toggleBtn);
    expect(container.querySelector('.hud-remaining-bar')).toBeNull();
    clickElement(toggleBtn);
    expect(container.querySelectorAll('.hud-remaining-pill')).toHaveLength(7);

    // playable, scoringMoves, suggested on hand tiles
    expect(container.querySelectorAll('.domino-tile-btn--playable').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-aid="scoringMoves"]')?.textContent).toContain('+10');
    expect(container.querySelector('[data-aid="suggested"]')?.textContent).toContain(
      PT_BR.game.suggestedLabel,
    );

    // Now omit ALL aids from game.aids
    const emptyAidsView: PlayerView = {
      ...fullView,
      seq: 2,
      aids: {},
    };
    act(() => {
      store.getState().setGame(emptyAidsView);
    });

    expect(container.querySelector('[data-aid="ends"]')).toBeNull();
    expect(container.querySelector('[data-aid="boneyardCount"]')).toBeNull();
    expect(container.querySelector('[data-aid="handCounts"]')).toBeNull();
    expect(container.querySelector('[data-aid="remainingByNumber"]')).toBeNull();
    expect(container.querySelector('[data-aid="scoringMoves"]')).toBeNull();
    expect(container.querySelector('[data-aid="suggested"]')).toBeNull();
    expect(container.querySelectorAll('.domino-tile-btn--playable')).toHaveLength(0);
  });

  it('renders Comprar and Passar ONLY when canDraw / canPass are true and dispatches actions', () => {
    const { client, sent } = createSpyClient();
    const view = createMidGameViewFixture({ seq: 1 });
    view.canDraw = false;
    view.canPass = false;

    const store = setupPlayingStore(view);
    mount(<GameScreen client={client} store={store} />);

    const findButton = (label: string) =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(label),
      );

    expect(findButton(PT_BR.game.drawAction)).toBeUndefined();
    expect(findButton(PT_BR.game.passAction)).toBeUndefined();

    act(() => {
      store.getState().setGame({ ...view, seq: 2, canDraw: true, canPass: false });
    });

    const drawBtn = findButton(PT_BR.game.drawAction);
    expect(drawBtn).toBeDefined();
    expect(findButton(PT_BR.game.passAction)).toBeUndefined();
    clickElement(drawBtn!);
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, t: 'draw' });

    act(() => {
      store.getState().setGame({ ...view, seq: 3, canDraw: false, canPass: true });
    });

    expect(findButton(PT_BR.game.drawAction)).toBeUndefined();
    const passBtn = findButton(PT_BR.game.passAction);
    expect(passBtn).toBeDefined();
    clickElement(passBtn!);
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, t: 'pass' });
  });

  it('handles 1-side quick confirm vs 2-side Left/Right selection and score toast', () => {
    const { client, sent } = createSpyClient();
    const view = createMidGameViewFixture({ seq: 1 });
    // '0-3' only matches left end (3), '3-5' matches both ends (3 and 5)
    const store = setupPlayingStore(view);
    mount(<GameScreen client={client} store={store} />);

    const tile03 = container.querySelector('[data-piece-id="0-3"]') as HTMLButtonElement;
    clickElement(tile03);

    // Single legal side shows "Jogar" confirmation button
    const playConfirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === PT_BR.game.playAction,
    );
    expect(playConfirmBtn).toBeDefined();
    // Second tap on same 1-side piece plays it immediately
    clickElement(tile03);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: '0-3',
      arm: 'left',
    });

    // Select '3-5' which has 2 legal arms
    const tile35 = container.querySelector('[data-piece-id="3-5"]') as HTMLButtonElement;
    clickElement(tile35);
    const leftBtn = container.querySelector(
      `button[aria-label="${PT_BR.game.playLeftAria}"]`,
    ) as HTMLButtonElement;
    const rightBtn = container.querySelector(
      `button[aria-label="${PT_BR.game.playRightAria}"]`,
    ) as HTMLButtonElement;
    expect(leftBtn).toBeTruthy();
    expect(rightBtn).toBeTruthy();

    clickElement(rightBtn);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: '3-5',
      arm: 'right',
    });

    // Score toast on scored event
    const events: GameEvent[] = [
      { type: 'scored', seat: 0, team: null, points: 15, ends: [3, 5] },
    ];
    act(() => {
      store.getState().setEvents(2, events);
    });
    expect(container.querySelector('[data-testid="score-toast"]')?.textContent).toBe('+15');
  });

  it('shows presence countdown banner for disconnected players', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const { client } = createSpyClient();
    const view = createMidGameViewFixture({ seq: 1 });
    const store = setupPlayingStore(view);

    act(() => {
      store.getState().setPresence(1, {
        connected: false,
        graceEndsAt: Date.now() + 102_000, // 1:42
      });
    });

    mount(<GameScreen client={client} store={store} />);

    const banner = container.querySelector('[data-testid="presence-banner-1"]');
    expect(banner?.textContent).toBe('Aguardando Ana voltar… 1:42');

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(banner?.textContent).toBe('Aguardando Ana voltar… 1:40');
  });
});

describe('C12 — RoundEndModal & GameEndModal', () => {
  it.each([
    ['domino', PT_BR.game.roundEndDomino],
    ['blocked', PT_BR.game.roundEndBlocked],
    ['blocked-tie', PT_BR.game.roundEndBlockedTie],
  ] as const)(
    'renders RoundEndModal for %s outcome with revealed hands and sends nextRound',
    (kind, expectedLabel) => {
      const room = createLobbyRoomFixture({ status: 'playing' });
      const view = createRoundEndViewFixture(kind);
      const onNextRound = vi.fn();

      mount(
        <RoundEndModal
          game={view}
          room={room}
          onNextRound={onNextRound}
        />,
      );

      const dialog = container.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain(expectedLabel);
      expect(dialog?.textContent).toContain(PT_BR.game.finalHandsTitle);
      expect(dialog?.textContent).toContain('18 pts');

      const nextBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(PT_BR.game.nextRound),
      ) as HTMLButtonElement;
      clickElement(nextBtn);
      expect(onNextRound).toHaveBeenCalledTimes(1);
    },
  );

  it('renders GameEndModal for target and abandoned outcomes and shows rematch only for host', () => {
    const room = createLobbyRoomFixture({ status: 'finished' });
    const targetView = createGameEndViewFixture('target');
    const onRematch = vi.fn();
    const onLeave = vi.fn();

    mount(
      <GameEndModal
        game={targetView}
        room={room}
        lastEvents={[
          {
            type: 'game-ended',
            winners: [0],
            finalScores: targetView.scores,
            reason: 'target',
          },
        ]}
        isHost={true}
        onRematch={onRematch}
        onLeaveRoom={onLeave}
      />,
    );

    expect(container.textContent).toContain(PT_BR.game.endedByTarget);
    expect(container.textContent).toContain('Você');

    const rematchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.game.rematch),
    ) as HTMLButtonElement;
    expect(rematchBtn).toBeDefined();
    clickElement(rematchBtn);
    expect(onRematch).toHaveBeenCalledTimes(1);

    // Non-host + abandoned
    const abandonedView = createGameEndViewFixture('abandoned');
    mount(
      <GameEndModal
        game={abandonedView}
        room={room}
        lastEvents={[
          {
            type: 'game-ended',
            winners: [],
            finalScores: abandonedView.scores,
            reason: 'abandoned',
          },
        ]}
        isHost={false}
        onRematch={onRematch}
        onLeaveRoom={onLeave}
      />,
    );

    expect(container.textContent).toContain(PT_BR.game.endedByAbandon);
    const nonHostRematch = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.game.rematch),
    );
    expect(nonHostRematch).toBeUndefined();
    expect(container.textContent).toContain(PT_BR.game.waitingHostRematch);

    const leaveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.common.leave),
    ) as HTMLButtonElement;
    clickElement(leaveBtn);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});

describe('C13 — Mobile polish (FPS badge, Wake Lock, Vibrate, Quality menu)', () => {
  it('renders FPS badge when showFps=true, triggers vibrate on turn alert, and manages Wake Lock', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const requestWakeLock = vi.fn().mockResolvedValue({
      released: false,
      release,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const vibrate = vi.fn();

    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestWakeLock },
    });
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: vibrate,
    });

    const { client, sent } = createSpyClient();
    const view = createMidGameViewFixture({ seq: 1, turnSeat: 1 });
    const store = setupPlayingStore(view, true);

    mount(<GameScreen client={client} store={store} showFps={true} />);

    // FPS badge rendered
    expect(container.querySelector('[data-testid="fps-badge"]')?.textContent).toContain('FPS');

    // Wake lock requested
    await act(async () => {
      await Promise.resolve();
    });
    expect(requestWakeLock).toHaveBeenCalledWith('screen');

    // Turn transitions to mySeat -> vibrate(80)
    act(() => {
      store.getState().setGame({ ...view, seq: 2, turnSeat: 0 });
    });
    expect(vibrate).toHaveBeenCalledWith(80);

    // Open Menu and test quality & leave room
    const menuBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.game.menuButton),
    ) as HTMLButtonElement;
    clickElement(menuBtn);

    const lowQualityBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.game.qualityLow),
    ) as HTMLButtonElement;
    clickElement(lowQualityBtn);
    expect(lowQualityBtn.getAttribute('aria-pressed')).toBe('true');

    const leaveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(PT_BR.common.leave),
    ) as HTMLButtonElement;
    clickElement(leaveBtn);
    expect(sent).toContainEqual({ v: PROTOCOL_VERSION, t: 'leave' });

    // Unmount releases wake lock
    act(() => {
      render(null, container);
    });
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('GW5 — Jogar por braço (bucho 4 braços, ambiguidade, lockedArms e MockServer)', () => {
  it('plays 1-arm piece directly, resolves 2+/4-arm ambiguity with ◀ ▶ ▲ ▼, and disables lockedArms via MockServer', async () => {
    const store = createAppStore(createMemoryStorage());
    const mock = new MockServer();
    const sent: ClientMessage[] = [];
    const origSend = mock.send.bind(mock);
    mock.send = (msg: ClientMessage) => {
      sent.push(msg);
      origSend(msg);
    };

    mock.onMessage((msg) => {
      if (msg.t === 'room') {
        store.getState().setRoom(msg);
      } else if (msg.t === 'game') {
        store.getState().setGame(msg);
      } else if (msg.t === 'event') {
        store.getState().setEvents(msg.seq, msg.events);
      }
    });

    const created = await mock.createRoom({ nickname: 'Você', modeId: 'cinco-pontos-familia' });
    store.getState().setSession({
      roomCode: created.roomCode,
      playerToken: created.playerToken,
      seat: created.seat,
      nickname: 'Você',
    });
    mock.connect(created.roomCode, created.playerToken);

    act(() => {
      mock.loadScenario('bucho-4-arms');
    });

    mount(<GameScreen client={mock} store={store} />);

    // In bucho-4-arms: openEnds = left:3, right:5, up:2 (locked), down:0; myHand = ['0-3','2-4','3-5','1-1']
    // Select '0-3': playable arms are ['left', 'down'], while 'up' is in lockedArms
    const tile03 = container.querySelector('[data-piece-id="0-3"]') as HTMLButtonElement;
    expect(tile03).not.toBeNull();
    clickElement(tile03);

    const leftBtn = container.querySelector('button[data-arm="left"]') as HTMLButtonElement;
    const downBtn = container.querySelector('button[data-arm="down"]') as HTMLButtonElement;
    const lockedUpBtn = container.querySelector('button[data-arm="up"]') as HTMLButtonElement;

    expect(leftBtn).not.toBeNull();
    expect(leftBtn.disabled).toBe(false);
    expect(leftBtn.classList.contains('hand-arm-btn')).toBe(true);
    expect(leftBtn.getAttribute('aria-label')).toBe(PT_BR.game.playLeftAria);

    expect(downBtn).not.toBeNull();
    expect(downBtn.disabled).toBe(false);
    expect(downBtn.textContent).toContain(PT_BR.game.playDownAction);
    expect(downBtn.getAttribute('aria-label')).toBe(PT_BR.game.playDownAria);

    // Locked arm is rendered disabled/gray with aria-disabled="true" and cannot trigger play
    expect(lockedUpBtn).not.toBeNull();
    expect(lockedUpBtn.disabled).toBe(true);
    expect(lockedUpBtn.getAttribute('aria-disabled')).toBe('true');
    expect(lockedUpBtn.classList.contains('hand-action-btn--locked')).toBe(true);
    clickElement(lockedUpBtn);
    expect(sent).toHaveLength(0);

    // Clicking ▼ (down) sends play({ pieceId: '0-3', arm: 'down' }) and MockServer places it on down arm
    clickElement(downBtn);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: '0-3',
      arm: 'down',
    });
    expect(store.getState().game?.board.arms.down.some((t) => t.pieceId === '0-3')).toBe(true);
  });

  it('plays 1-arm piece directly and renders all 4 directional buttons (◀ ▶ ▲ ▼) when 4 arms are playable', () => {
    const { client, sent } = createSpyClient();
    const view = createBuchoFourArmsViewFixture({ seq: 1 });
    // Remove locks and provide a 1-arm piece ('1-3' -> ['left']) and a 4-arm piece ('6-6' -> all 4 arms)
    view.board.lockedArms = [];
    view.myHand = ['1-3', '6-6'];
    view.aids.playable = [
      { pieceId: '1-3', arms: ['left'] },
      { pieceId: '6-6', arms: ['left', 'right', 'up', 'down'] },
    ];

    const store = setupPlayingStore(view);
    mount(<GameScreen client={client} store={store} />);

    // 1) Single-arm piece plays directly on second tap
    const tile13 = container.querySelector('[data-piece-id="1-3"]') as HTMLButtonElement;
    clickElement(tile13);
    clickElement(tile13);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: '1-3',
      arm: 'left',
    });

    // 2) 4-arm ambiguity shows ◀ ▶ ▲ ▼ and clicking ▲ sends arm: 'up'
    const tile66 = container.querySelector('[data-piece-id="6-6"]') as HTMLButtonElement;
    clickElement(tile66);

    const leftBtn = container.querySelector(`button[aria-label="${PT_BR.game.playLeftAria}"]`) as HTMLButtonElement;
    const rightBtn = container.querySelector(`button[aria-label="${PT_BR.game.playRightAria}"]`) as HTMLButtonElement;
    const upBtn = container.querySelector(`button[aria-label="${PT_BR.game.playUpAria}"]`) as HTMLButtonElement;
    const downBtn = container.querySelector(`button[aria-label="${PT_BR.game.playDownAria}"]`) as HTMLButtonElement;

    expect(leftBtn?.textContent).toContain('◀');
    expect(rightBtn?.textContent).toContain('▶');
    expect(upBtn?.textContent).toContain('▲');
    expect(downBtn?.textContent).toContain('▼');

    clickElement(upBtn);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: '6-6',
      arm: 'up',
    });
  });

  it('when aids.playable is omitted, exposes unlocked openEnds without rule-matching logic', () => {
    const { client, sent } = createSpyClient();
    const view = createBuchoFourArmsViewFixture({
      seq: 1,
      aids: { highlightPlayable: false },
    });
    // Ensure aids.playable is absent
    delete view.aids.playable;

    const store = setupPlayingStore(view);
    mount(<GameScreen client={client} store={store} />);

    // Even for '1-1' (which wouldn't match 3/5/2/0 by rules), front-end must NOT compute matching;
    // it lets the user pick any non-locked open arm and lets the server validate.
    const tile11 = container.querySelector('[data-piece-id="1-1"]') as HTMLButtonElement;
    clickElement(tile11);

    const leftBtn = container.querySelector('button[data-arm="left"]') as HTMLButtonElement;
    const rightBtn = container.querySelector('button[data-arm="right"]') as HTMLButtonElement;
    const downBtn = container.querySelector('button[data-arm="down"]') as HTMLButtonElement;
    const upBtn = container.querySelector('button[data-arm="up"]') as HTMLButtonElement;

    expect(leftBtn.disabled).toBe(false);
    expect(rightBtn.disabled).toBe(false);
    expect(downBtn.disabled).toBe(false);
    expect(upBtn.disabled).toBe(true);
    expect(upBtn.getAttribute('aria-disabled')).toBe('true');

    clickElement(downBtn);
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      t: 'play',
      pieceId: '1-1',
      arm: 'down',
    });
  });
});

describe('GW6 — Bônus na UI (toasts, stacking, detalhamento e cenários P1–P7)', () => {
  it('displays floating pt-BR bonus toasts for pass, all-others-pass, and win-with-double with recipient and accessibility attributes', () => {
    vi.useFakeTimers();

    const { client } = createSpyClient();
    const view = createMidGameViewFixture({ seq: 1 });
    const store = setupPlayingStore(view);
    mount(<GameScreen client={client} store={store} />);

    // 1) pass -> Ana · +20 Passe
    act(() => {
      store.getState().setEvents(2, [
        { type: 'bonus', seat: 1, team: null, kind: 'pass', points: 20 },
      ]);
    });

    const stack = container.querySelector('[data-testid="bonus-toast-stack"]');
    expect(stack).not.toBeNull();
    expect(stack?.getAttribute('role')).toBe('status');
    expect(stack?.getAttribute('aria-live')).toBe('polite');
    expect(stack?.textContent).toContain('Ana · +20 Passe');

    // 2) all-others-pass -> Você · +50 Todos passaram (stacked without overwriting)
    act(() => {
      store.getState().setEvents(3, [
        { type: 'bonus', seat: 0, team: null, kind: 'all-others-pass', points: 50 },
      ]);
    });

    // 3) win-with-double -> Você · +20 Bateu com carro
    act(() => {
      store.getState().setEvents(4, [
        { type: 'bonus', seat: 0, team: null, kind: 'win-with-double', points: 20 },
      ]);
    });

    const toasts = Array.from(container.querySelectorAll('[data-testid="bonus-toast"]'));
    expect(toasts.map((el) => el.textContent)).toEqual([
      'Ana · +20 Passe',
      'Você · +50 Todos passaram',
      'Você · +20 Bateu com carro',
    ]);

    // Auto-dismiss after timeout
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.querySelector('[data-testid="bonus-toast-stack"]')).toBeNull();
  });

  it('supports stacking multiple bonuses and play score on the same play and resolves pairs team label', () => {
    const { client } = createSpyClient();
    const view = createMidGameViewFixture({ seq: 1 });
    const store = setupPlayingStore(view);
    store.getState().setRoom(
      createLobbyRoomFixture({
        status: 'playing',
        config: {
          ...createLobbyRoomFixture().config,
          teamMode: 'pairs',
        },
        players: [
          { seat: 0, nickname: 'Você', connected: true, team: 0 },
          { seat: 1, nickname: 'Ana', connected: true, team: 1 },
          { seat: 2, nickname: 'Bruno', connected: true, team: 0 },
          { seat: 3, nickname: 'Carla', connected: true, team: 1 },
        ],
      }),
    );

    mount(<GameScreen client={client} store={store} />);

    act(() => {
      store.getState().setEvents(2, [
        { type: 'scored', seat: 0, team: 0, points: 15, ends: [5, 5] },
        { type: 'bonus', seat: 0, team: 0, kind: 'pass', points: 20 },
        { type: 'bonus', seat: 0, team: 0, kind: 'win-with-double', points: 20 },
      ]);
    });

    expect(container.querySelector('[data-testid="score-toast"]')?.textContent).toBe('+15');
    const bonusToasts = Array.from(container.querySelectorAll('[data-testid="bonus-toast"]'));
    expect(bonusToasts.map((el) => el.textContent)).toEqual([
      'Dupla A · +20 Passe',
      'Dupla A · +20 Bateu com carro',
    ]);
  });

  it('renders RoundEndModal breakdown (Jogadas × Bônus × Sobra) and bonusTotals in both GameScreen and standalone mode', () => {
    const { client } = createSpyClient();
    const playingView = createMidGameViewFixture({ seq: 1 });
    const store = setupPlayingStore(playingView);
    mount(<GameScreen client={client} store={store} />);

    // Accumulate mid-round scored events in the store across multiple turns
    act(() => {
      store.getState().setEvents(2, [
        { type: 'scored', seat: 0, team: null, points: 15, ends: [3, 2] },
      ]);
      store.getState().setEvents(3, [
        { type: 'scored', seat: 1, team: null, points: 10, ends: [5, 5] },
      ]);
      store.getState().setEvents(4, [
        { type: 'scored', seat: 0, team: null, points: 20, ends: [5, 5] },
      ]);
    });

    const bonusEndView = createBonusRoundEndViewFixture(5);
    act(() => {
      store.getState().setGame(bonusEndView);
    });

    const breakdown = container.querySelector('[data-testid="round-breakdown"]');
    expect(breakdown).not.toBeNull();
    const seat0Row = breakdown?.querySelector('[data-side-key="0"]');
    expect(seat0Row?.querySelector('[data-metric="plays"]')?.textContent).toContain('35');
    expect(seat0Row?.querySelector('[data-metric="bonus"]')?.textContent).toContain('70');
    expect(seat0Row?.querySelector('[data-metric="leftover"]')?.textContent).toContain('45');
    expect(seat0Row?.querySelector('[data-metric="total"]')?.textContent).toContain('150');

    const seat1Row = breakdown?.querySelector('[data-side-key="1"]');
    expect(seat1Row?.querySelector('[data-metric="plays"]')?.textContent).toContain('10');
    expect(seat1Row?.querySelector('[data-metric="bonus"]')?.textContent).toContain('20');
    expect(seat1Row?.querySelector('[data-metric="leftover"]')?.textContent).toContain('0');
    expect(seat1Row?.querySelector('[data-metric="total"]')?.textContent).toContain('30');

    const bonusSection = container.querySelector('[data-testid="round-bonus-totals"]');
    expect(bonusSection?.textContent).toContain('Você');
    expect(bonusSection?.textContent).toContain('+70 pts');
    expect(bonusSection?.textContent).toContain('Ana');
    expect(bonusSection?.textContent).toContain('+20 pts');

    // Next round resets accumulated roundScoredTotals
    act(() => {
      store.getState().setEvents(6, [{ type: 'round-started', round: 2, starterSeat: 1 }]);
    });
    expect(store.getState().roundScoredTotals).toEqual({});
  });

  it('shows clear 0-bonus indicator when bonusTotals is empty/absent and supports pairs mode labels in RoundEndModal', () => {
    const room = createLobbyRoomFixture({ status: 'playing' });
    const noBonusView = createRoundEndViewFixture('blocked', 12, { bonusTotals: {} });

    mount(
      <RoundEndModal
        game={noBonusView}
        room={room}
        roundScoredTotals={{ 1: 15 }}
        onNextRound={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-testid="round-bonus-empty"]')?.textContent).toContain(
      PT_BR.game.noBonusInRound,
    );
    const seat1Row = container.querySelector('[data-testid="round-breakdown"] [data-side-key="1"]');
    expect(seat1Row?.querySelector('[data-metric="plays"]')?.textContent).toContain('15');
    expect(seat1Row?.querySelector('[data-metric="bonus"]')?.textContent).toContain('0');
    expect(seat1Row?.querySelector('[data-metric="leftover"]')?.textContent).toContain('25');

    // Pairs mode P6 fixture
    const p6 = createBonusScenarioFixture('P6');
    const pairsRoom = createLobbyRoomFixture({
      status: 'playing',
      config: { ...room.config, teamMode: 'pairs' },
      players: [
        { seat: 0, nickname: 'Você', connected: true, team: 0 },
        { seat: 1, nickname: 'Ana', connected: true, team: 1 },
        { seat: 2, nickname: 'Bruno', connected: true, team: 0 },
        { seat: 3, nickname: 'Carla', connected: true, team: 1 },
      ],
    });
    mount(
      <RoundEndModal
        game={p6.view}
        room={pairsRoom}
        onNextRound={vi.fn()}
      />,
    );

    const bonusSection = container.querySelector('[data-testid="round-bonus-totals"]');
    expect(bonusSection?.textContent).toContain(PT_BR.game.teamA);
    expect(bonusSection?.textContent).toContain('+20 pts');
  });

  it('integrates MockServer P1–P7 and stacking bonus scenarios with GameScreen UI', async () => {
    for (const scenarioId of BONUS_SCENARIO_IDS) {
      const store = createAppStore(createMemoryStorage());
      const mock = new MockServer();
      mock.onMessage((msg) => {
        store.getState().applyServerMessage(msg);
      });

      const created = await mock.createRoom({ nickname: 'Você', modeId: 'cinco-pontos-familia' });
      store.getState().setSession({
        roomCode: created.roomCode,
        playerToken: created.playerToken,
        seat: created.seat,
        nickname: 'Você',
      });
      mock.connect(created.roomCode, created.playerToken);

      mount(<GameScreen client={mock} store={store} />);

      act(() => {
        mock.simulateBonusScenario(scenarioId);
      });

      expect(store.getState().game?.phase).toBe('round-over');
      expect(container.querySelector('[data-testid="round-breakdown"]')).not.toBeNull();
      if (scenarioId === 'P3b') {
        expect(container.querySelector('[data-testid="round-bonus-empty"]')).not.toBeNull();
      } else {
        const expectedBonuses = createBonusScenarioFixture(scenarioId).events.filter(
          (ev) => ev.type === 'bonus',
        );
        expect(container.querySelectorAll('[data-testid="bonus-toast"]')).toHaveLength(
          expectedBonuses.length,
        );
      }

      act(() => {
        render(null, container);
      });
    }
  });
});
