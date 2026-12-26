import { act } from 'preact/test-utils';
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../app/store';
import { createLobbyRoomFixture, createMidGameViewFixture } from '../net/mock/fixtures';
import type { GameClient } from '../net/types';

const updateViewSpy = vi.fn();
const disposeSpy = vi.fn();
const constructorSpy = vi.fn();

vi.mock('../scene/GameScene', () => ({
  GameScene: class MockGameScene {
    constructor(container: HTMLElement, callbacks?: unknown) {
      constructorSpy(container, callbacks);
    }
    updateView = updateViewSpy;
    handleEvents = vi.fn();
    setQualityMode = vi.fn();
    getQualityMode = () => 'auto' as const;
    getQualityLevel = () => 'medium' as const;
    recenterCamera = vi.fn();
    zoomBy = vi.fn();
    dispose = disposeSpy;
  },
}));

import { GameScreen } from './screens/GameScreen';

function createNoopClient(): GameClient {
  return {
    getHealth: vi.fn(),
    listModes: vi.fn(),
    getModeDetail: vi.fn(),
    createRoom: vi.fn(),
    getRoom: vi.fn(),
    joinRoom: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    send: vi.fn(),
    getConnectionState: () => 'connected',
    onMessage: () => () => undefined,
    onConnectionChange: () => () => undefined,
  };
}

describe('GameScreen 3D scene lifecycle regression', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    constructorSpy.mockClear();
    updateViewSpy.mockClear();
    disposeSpy.mockClear();
  });

  afterEach(() => {
    act(() => {
      render(null, container);
    });
    container.remove();
  });

  it('initializes GameScene and renders played pieces when game arrives after initial loading render', async () => {
    const store = createAppStore(null);
    store.getState().setSession({
      roomCode: 'ABC123',
      playerToken: 'tok-0',
      seat: 0,
      nickname: 'Você',
    });
    store.getState().setRoom(createLobbyRoomFixture({ status: 'playing' }));
    store.getState().setScreen('game');

    // Initial render while game is still null (mirrors room(status:'playing') arriving before game snapshot)
    act(() => {
      render(<GameScreen client={createNoopClient()} store={store} />, container);
    });
    expect(constructorSpy).not.toHaveBeenCalled();

    // Game snapshot arrives with pieces on the board
    const view = createMidGameViewFixture({ seq: 1 });
    act(() => {
      store.getState().setGame(view);
    });

    await vi.waitFor(() => {
      expect(constructorSpy).toHaveBeenCalledTimes(1);
    });
    expect(updateViewSpy).toHaveBeenCalledWith(view, null);

    // Subsequent play updates the 3D scene
    const nextView = {
      ...view,
      seq: 2,
      board: {
        ...view.board,
        arms: {
          ...view.board.arms,
          right: [
            ...view.board.arms.right,
            { pieceId: '3-5' as const, flipped: true },
          ],
        },
        openEnds: [
          { arm: 'left' as const, value: 3, double: false },
          { arm: 'right' as const, value: 3, double: false },
        ],
        endsSum: 6,
      },
    };
    act(() => {
      store.getState().setGame(nextView);
    });
    expect(updateViewSpy).toHaveBeenLastCalledWith(nextView, null);
  });
});
