import type { Mesh } from 'three';
import { PerspectiveCamera, Scene } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBuchoFourArmsViewFixture } from '../net/mock/fixtures';

let mockScene: Scene;
let mockCamera: PerspectiveCamera;

vi.mock('./renderer.js', () => ({
  DominoRenderer: class MockDominoRenderer {
    readonly canvas: HTMLCanvasElement;
    readonly scene: Scene;
    readonly camera: PerspectiveCamera;

    constructor(opts: { canvas: HTMLCanvasElement }) {
      this.canvas = opts.canvas;
      this.scene = mockScene;
      this.camera = mockCamera;
    }

    setBeforeRender = vi.fn();
    setAnimating = vi.fn();
    requestRender = vi.fn(() => {
      mockScene.updateMatrixWorld(true);
      mockCamera.updateMatrixWorld(true);
    });
    dispose = vi.fn();
  },
}));

vi.mock('./table.js', async () => {
  const { Group } = await import('three');
  return {
    DominoTable: class MockDominoTable {
      readonly group = new Group();
      setQuality = vi.fn();
      dispose = vi.fn();
    },
  };
});

vi.mock('./piece.js', async () => {
  const { Group } = await import('three');
  return {
    DominoPieceFactory: class MockDominoPieceFactory {
      createPiece = () => ({
        group: new Group(),
        dispose: vi.fn(),
      });
      setQuality = vi.fn();
      dispose = vi.fn();
    },
  };
});

import { GameScene } from './GameScene';

describe('GameScene — 3D arm pads & lockedArms', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    mockScene = new Scene();
    mockCamera = new PerspectiveCamera(45, 16 / 9, 0.1, 200);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('highlights playable arm pads, renders distinct gray lockedArms indicators, and fires onSelectArm/onPlayPiece on tap', () => {
    const onSelectArm = vi.fn();
    const onPlayPiece = vi.fn();
    const sceneController = new GameScene(container, {
      onSelectArm,
      onPlayPiece,
    });

    const canvas = container.querySelector('canvas')!;
    canvas.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    const view = createBuchoFourArmsViewFixture({ seq: 1 });
    // '0-3' has playable arms ['left', 'down']; 'up' is locked in board.lockedArms
    sceneController.updateView(view, '0-3');

    const padLeft = mockScene.getObjectByName('anchor-pad-left') as Mesh;
    const padRight = mockScene.getObjectByName('anchor-pad-right') as Mesh;
    const padUp = mockScene.getObjectByName('anchor-pad-up') as Mesh;
    const padDown = mockScene.getObjectByName('anchor-pad-down') as Mesh;

    const lockedLeft = mockScene.getObjectByName('locked-pad-left') as Mesh;
    const lockedUp = mockScene.getObjectByName('locked-pad-up') as Mesh;
    const lockedDown = mockScene.getObjectByName('locked-pad-down') as Mesh;

    expect(padLeft.visible).toBe(true);
    expect(padDown.visible).toBe(true);
    expect(padRight.visible).toBe(false);
    expect(padUp.visible).toBe(false);

    // Locked arm shows distinct gray/disabled mesh (different material from playable pad)
    expect(lockedUp.visible).toBe(true);
    expect(lockedLeft.visible).toBe(false);
    expect(lockedDown.visible).toBe(false);
    expect(lockedUp.material).not.toBe(padLeft.material);

    // Project padDown world position to client coordinates and dispatch pointer tap
    const downScreen = padDown.position.clone().project(mockCamera);
    const downClientX = ((downScreen.x + 1) / 2) * 800;
    const downClientY = ((-downScreen.y + 1) / 2) * 600;

    const makePointerEvent = (type: string, pointerId: number, clientX: number, clientY: number) =>
      Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY }), { pointerId });

    canvas.dispatchEvent(makePointerEvent('pointerdown', 1, downClientX, downClientY));
    canvas.dispatchEvent(makePointerEvent('pointerup', 1, downClientX, downClientY));

    expect(onSelectArm).toHaveBeenCalledWith('down');
    expect(onPlayPiece).toHaveBeenCalledWith('0-3', 'down');

    // Tapping lockedUp must NOT trigger play or selectArm
    onSelectArm.mockClear();
    onPlayPiece.mockClear();
    const upScreen = lockedUp.position.clone().project(mockCamera);
    const upClientX = ((upScreen.x + 1) / 2) * 800;
    const upClientY = ((-upScreen.y + 1) / 2) * 600;

    canvas.dispatchEvent(makePointerEvent('pointerdown', 2, upClientX, upClientY));
    canvas.dispatchEvent(makePointerEvent('pointerup', 2, upClientX, upClientY));

    expect(onSelectArm).not.toHaveBeenCalled();
    expect(onPlayPiece).not.toHaveBeenCalled();

    sceneController.dispose();
  });

  it('does not infer piece-matching rules when aids.playable is omitted', () => {
    const sceneController = new GameScene(container);
    const view = createBuchoFourArmsViewFixture({
      seq: 2,
      aids: { highlightPlayable: false },
    });
    delete view.aids.playable;

    // '1-1' matches none of openEnds by Domino rules, yet without aids.playable
    // GameScene must expose all unlocked openEnds ('left', 'right', 'down') and keep 'up' locked.
    sceneController.updateView(view, '1-1');

    expect((mockScene.getObjectByName('anchor-pad-left') as Mesh).visible).toBe(true);
    expect((mockScene.getObjectByName('anchor-pad-right') as Mesh).visible).toBe(true);
    expect((mockScene.getObjectByName('anchor-pad-down') as Mesh).visible).toBe(true);
    expect((mockScene.getObjectByName('anchor-pad-up') as Mesh).visible).toBe(false);
    expect((mockScene.getObjectByName('locked-pad-up') as Mesh).visible).toBe(true);

    sceneController.dispose();
  });
});
