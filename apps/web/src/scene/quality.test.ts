import { describe, expect, it, vi } from 'vitest';
import {
  QUALITY_PRESETS,
  QUALITY_STORAGE_KEY,
  QualityManager,
  detectInitialQuality,
  type QualityStorage,
} from './quality.js';

function createMemoryStorage(initial: Record<string, string> = {}): QualityStorage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

describe('quality presets and detection', () => {
  it('defines expected presets for low, medium, and high', () => {
    expect(QUALITY_PRESETS.low).toEqual({
      level: 'low',
      dpr: 1,
      shadows: 'blob',
      antialias: false,
      material: 'lambert',
    });
    expect(QUALITY_PRESETS.medium).toEqual({
      level: 'medium',
      dpr: 1.5,
      shadows: 'pcf512',
      antialias: false,
      material: 'standard',
    });
    expect(QUALITY_PRESETS.high).toEqual({
      level: 'high',
      dpr: 2,
      shadows: 'pcfSoft1024',
      antialias: true,
      material: 'standard',
    });
  });

  it('detects low on mobile or low-core/low-memory devices and high on desktop', () => {
    expect(
      detectInitialQuality({
        userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 5) Mobile',
        hardwareConcurrency: 4,
        deviceMemory: 4,
      }),
    ).toBe('low');

    expect(
      detectInitialQuality({
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        hardwareConcurrency: 4,
        deviceMemory: 16,
      }),
    ).toBe('low');

    expect(
      detectInitialQuality({
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        hardwareConcurrency: 8,
        deviceMemory: 4,
      }),
    ).toBe('low');

    expect(
      detectInitialQuality({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile',
        hardwareConcurrency: 6,
        deviceMemory: 6,
      }),
    ).toBe('medium');

    expect(
      detectInitialQuality({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        hardwareConcurrency: 8,
        deviceMemory: 16,
      }),
    ).toBe('high');
  });
});

describe('QualityManager', () => {
  it('auto-downgrades one tier at a time after >= 3000 ms below 40 FPS and never auto-upgrades', () => {
    const storage = createMemoryStorage();
    const onChange = vi.fn();

    const manager = new QualityManager({
      storage,
      env: {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        hardwareConcurrency: 8,
        deviceMemory: 16,
      },
      onChange,
    });

    expect(manager.getMode()).toBe('auto');
    expect(manager.getLevel()).toBe('high');

    // 2.8 seconds at 25 FPS (40ms/frame * 70 = 2800ms) -> not yet 3000ms.
    for (let i = 0; i < 70; i++) {
      manager.recordFrame(40);
    }
    expect(manager.getLevel()).toBe('high');
    expect(onChange).not.toHaveBeenCalled();

    // 5 more frames at 40ms pushes window to 3000ms -> downgrades high -> medium.
    for (let i = 0; i < 5; i++) {
      manager.recordFrame(40);
    }
    expect(manager.getLevel()).toBe('medium');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('medium', 'auto');

    // Sustained 25 FPS for another 3000ms -> downgrades medium -> low.
    for (let i = 0; i < 75; i++) {
      manager.recordFrame(40);
    }
    expect(manager.getLevel()).toBe('low');
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith('low', 'auto');

    // Sustained 60 FPS for 5 seconds -> never auto-upgrades in same session.
    for (let i = 0; i < 300; i++) {
      manager.recordFrame(1000 / 60);
    }
    expect(manager.getLevel()).toBe('low');
    expect(manager.getCurrentFps()).toBeCloseTo(60, 0);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('supports manual override, does not auto-downgrade when manual, and persists mode in localStorage', () => {
    const storage = createMemoryStorage();
    const manager = new QualityManager({
      storage,
      env: {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        hardwareConcurrency: 8,
        deviceMemory: 16,
      },
    });

    manager.setMode('medium');
    expect(storage.getItem(QUALITY_STORAGE_KEY)).toBe('medium');
    expect(manager.getMode()).toBe('medium');
    expect(manager.getLevel()).toBe('medium');

    // Low FPS should NOT auto-downgrade a manual override.
    for (let i = 0; i < 100; i++) {
      manager.recordFrame(50);
    }
    expect(manager.getLevel()).toBe('medium');

    // New instance restores persisted mode from storage.
    const restored = new QualityManager({
      storage,
      env: {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
        hardwareConcurrency: 8,
        deviceMemory: 16,
      },
    });
    expect(restored.getMode()).toBe('medium');
    expect(restored.getLevel()).toBe('medium');
  });
});
