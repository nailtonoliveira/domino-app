import { afterEach, describe, expect, it, vi } from 'vitest';
import { TweenManager, easeOutCubic, type TweenTarget } from './tween.js';

function createTarget(): Required<TweenTarget> {
  return {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  };
}

describe('TweenManager', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('interpolates position, rotation, and scale with cubic ease-out and completes cleanly', () => {
    const manager = new TweenManager({ quality: 'high', reducedMotion: false });
    const target = createTarget();
    const onComplete = vi.fn();
    const onUpdate = vi.fn();

    const handle = manager.to({
      target,
      durationMs: 200,
      fromPosition: { x: 0, y: 2, z: 4 },
      toPosition: { x: 10, y: 0, z: 0 },
      fromRotation: { y: 0 },
      toRotation: { y: Math.PI / 2 },
      fromScale: { x: 1.2, y: 1.2, z: 1.2 },
      toScale: { x: 1, y: 1, z: 1 },
      onUpdate,
      onComplete,
    });

    expect(handle.isActive()).toBe(true);
    expect(manager.isActive()).toBe(true);
    expect(target.position).toEqual({ x: 0, y: 2, z: 4 });

    // Halfway in time (t = 0.5 -> easeOutCubic(0.5) = 0.875)
    expect(manager.update(100)).toBe(true);
    const expectedEase = easeOutCubic(0.5);
    expect(expectedEase).toBeCloseTo(0.875, 5);
    expect(target.position.x).toBeCloseTo(10 * expectedEase, 5);
    expect(target.position.y).toBeCloseTo(2 * (1 - expectedEase), 5);
    expect(target.position.z).toBeCloseTo(4 * (1 - expectedEase), 5);
    expect(target.rotation.y).toBeCloseTo((Math.PI / 2) * expectedEase, 5);
    expect(target.scale.x).toBeCloseTo(1.2 - 0.2 * expectedEase, 5);
    expect(onComplete).not.toHaveBeenCalled();

    // Finish remaining 100 ms
    expect(manager.update(100)).toBe(false);
    expect(handle.isActive()).toBe(false);
    expect(manager.isActive()).toBe(false);
    expect(target.position).toEqual({ x: 10, y: 0, z: 0 });
    expect(target.rotation.y).toBeCloseTo(Math.PI / 2, 6);
    expect(target.scale).toEqual({ x: 1, y: 1, z: 1 });
    expect(onUpdate).toHaveBeenLastCalledWith(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('applies arcHeight during flight and snaps exactly to destination at completion', () => {
    const manager = new TweenManager({ quality: 'high', reducedMotion: false });
    const target = createTarget();

    manager.to({
      target,
      durationMs: 200,
      fromPosition: { x: 0, y: 0, z: 0 },
      toPosition: { x: 4, y: 0, z: 0 },
      arcHeight: 1.5,
    });

    expect(manager.update(100)).toBe(true);
    expect(target.position.y).toBeCloseTo(1.5, 5);

    expect(manager.update(100)).toBe(false);
    expect(target.position).toEqual({ x: 4, y: 0, z: 0 });
  });

  it('cancels active tweens without calling onComplete and stops returning true', () => {
    const manager = new TweenManager({ quality: 'high', reducedMotion: false });
    const target = createTarget();
    const onComplete = vi.fn();

    const handle = manager.to({
      target,
      tag: 'piece:6-6',
      durationMs: 300,
      toPosition: { x: 6, y: 0, z: 2 },
      onComplete,
    });

    expect(manager.update(100)).toBe(true);
    const midX = target.position.x;
    expect(midX).toBeGreaterThan(0);
    expect(midX).toBeLessThan(6);

    handle.cancel();
    expect(handle.isActive()).toBe(false);
    expect(manager.isActive()).toBe(false);
    expect(manager.update(500)).toBe(false);
    expect(target.position.x).toBe(midX);
    expect(onComplete).not.toHaveBeenCalled();

    // Also verify cancel by tag
    const onSecondComplete = vi.fn();
    manager.to({
      target,
      tag: 'piece:3-5',
      durationMs: 200,
      toPosition: { x: 9 },
      onComplete: onSecondComplete,
    });
    expect(manager.isActive()).toBe(true);
    manager.cancel('piece:3-5');
    expect(manager.isActive()).toBe(false);
    expect(onSecondComplete).not.toHaveBeenCalled();
  });

  it('shortens tween duration when quality is low', () => {
    const manager = new TweenManager({ quality: 'low', reducedMotion: false });
    const target = createTarget();
    const onComplete = vi.fn();

    manager.to({
      target,
      durationMs: 200,
      toPosition: { x: 10 },
      onComplete,
    });

    // At 0.55 scale, 200 ms becomes 110 ms, so 120 ms should complete it.
    expect(manager.update(120)).toBe(false);
    expect(target.position.x).toBe(10);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('finishes immediately when prefers-reduced-motion is active', () => {
    const matchMediaMock = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('matchMedia', matchMediaMock);

    const manager = new TweenManager({ quality: 'high' });
    const target = createTarget();
    const onComplete = vi.fn();

    const handle = manager.to({
      target,
      durationMs: 300,
      fromPosition: { x: 0, y: 3, z: 0 },
      toPosition: { x: 8, y: 0, z: -2 },
      toRotation: { y: Math.PI },
      toScale: { x: 1.5, y: 1.5, z: 1.5 },
      onComplete,
    });

    expect(manager.isReducedMotion()).toBe(true);
    expect(handle.isActive()).toBe(false);
    expect(manager.isActive()).toBe(false);
    expect(manager.update(16)).toBe(false);
    expect(target.position).toEqual({ x: 8, y: 0, z: -2 });
    expect(target.rotation.y).toBeCloseTo(Math.PI, 6);
    expect(target.scale).toEqual({ x: 1.5, y: 1.5, z: 1.5 });
    expect(onComplete).toHaveBeenCalledTimes(1);

    manager.dispose();
  });
});
