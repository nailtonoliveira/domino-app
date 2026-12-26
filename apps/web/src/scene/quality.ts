/** Rendering quality tiers supported by the 3D scene. */
export type QualityLevel = 'low' | 'medium' | 'high';

/** User-selectable quality mode (`'auto'` uses detection + FPS auto-downgrade). */
export type QualityMode = 'auto' | QualityLevel;

/** Shadow rendering strategy per quality tier. */
export type ShadowMode = 'blob' | 'pcf512' | 'pcfSoft1024';

/** Three.js material class used for pieces and table surfaces. */
export type MaterialKind = 'lambert' | 'standard';

/** Concrete rendering configuration associated with a `QualityLevel`. */
export interface QualityPreset {
  level: QualityLevel;
  dpr: number;
  shadows: ShadowMode;
  antialias: boolean;
  material: MaterialKind;
}

/** Optional environment probe inputs for `detectInitialQuality`. */
export interface QualityEnvironment {
  userAgent?: string;
  maxTouchPoints?: number;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  viewportWidth?: number;
}

/** Storage interface matching Web `Storage` (`localStorage`). */
export interface QualityStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Callback invoked when the active quality level or mode changes. */
export type QualityChangeListener = (level: QualityLevel, mode: QualityMode) => void;

/** Options for constructing a `QualityManager`. */
export interface QualityManagerOptions {
  storage?: QualityStorage | null;
  env?: QualityEnvironment;
  onChange?: QualityChangeListener;
}

export const QUALITY_STORAGE_KEY = 'domino.quality';

const AUTO_DOWNGRADE_FPS_THRESHOLD = 40;
const AUTO_DOWNGRADE_WINDOW_MS = 3000;
const MAX_SAMPLE_DT_MS = 1000;

export const QUALITY_PRESETS: Readonly<Record<QualityLevel, QualityPreset>> = Object.freeze({
  low: Object.freeze({
    level: 'low',
    dpr: 1,
    shadows: 'blob',
    antialias: false,
    material: 'lambert',
  }),
  medium: Object.freeze({
    level: 'medium',
    dpr: 1.5,
    shadows: 'pcf512',
    antialias: false,
    material: 'standard',
  }),
  high: Object.freeze({
    level: 'high',
    dpr: 2,
    shadows: 'pcfSoft1024',
    antialias: true,
    material: 'standard',
  }),
});

const MOBILE_UA_REGEX = /Mobi|Android|iPhone|iPad|iPod|Mobile/i;

function readBrowserEnv(): QualityEnvironment {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;

  return {
    userAgent: nav?.userAgent,
    maxTouchPoints: nav?.maxTouchPoints,
    hardwareConcurrency: nav?.hardwareConcurrency,
    deviceMemory: nav?.deviceMemory,
    viewportWidth: win?.innerWidth,
  };
}

/**
 * Detects an appropriate starting quality tier from device hints:
 * - Low CPU cores (`<= 4`) or low RAM (`<= 4 GB`) -> `'low'`
 * - Mobile devices -> `'medium'` on stronger hardware (`>= 6` cores & `> 4 GB` RAM), else `'low'`
 * - Desktop -> `'high'`
 */
export function detectInitialQuality(env?: QualityEnvironment): QualityLevel {
  const resolved = env ?? readBrowserEnv();
  const cores = resolved.hardwareConcurrency;
  const memory = resolved.deviceMemory;
  const ua = resolved.userAgent ?? '';
  const touchPoints = resolved.maxTouchPoints ?? 0;
  const viewportWidth = resolved.viewportWidth ?? 1024;

  const isLowHardware =
    (typeof cores === 'number' && cores <= 4) || (typeof memory === 'number' && memory <= 4);

  if (isLowHardware) {
    return 'low';
  }

  const isMobile =
    MOBILE_UA_REGEX.test(ua) || (touchPoints > 1 && viewportWidth < 1024);

  if (isMobile) {
    const isStrongerMobile =
      typeof cores === 'number' && cores >= 6 && (memory === undefined || memory > 4);
    return isStrongerMobile ? 'medium' : 'low';
  }

  return 'high';
}

function isValidMode(value: string | null): value is QualityMode {
  return value === 'auto' || value === 'low' || value === 'medium' || value === 'high';
}

function defaultStorage(): QualityStorage | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    // Storage access may throw in restricted browsing contexts.
  }
  return null;
}

function downgradeOnce(level: QualityLevel): QualityLevel {
  if (level === 'high') {
    return 'medium';
  }
  if (level === 'medium') {
    return 'low';
  }
  return 'low';
}

/**
 * Manages rendering quality mode, `localStorage` persistence, rolling FPS
 * measurement, and one-way session auto-downgrades when FPS drops below 40.
 */
export class QualityManager {
  private readonly storage: QualityStorage | null;
  private readonly env?: QualityEnvironment;
  private readonly listeners = new Set<QualityChangeListener>();

  private mode: QualityMode;
  private level: QualityLevel;

  private samples: number[] = [];
  private windowMs = 0;

  constructor(options: QualityManagerOptions = {}) {
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.env = options.env;

    if (options.onChange) {
      this.listeners.add(options.onChange);
    }

    const persisted = this.readPersistedMode();
    this.mode = persisted ?? 'auto';
    this.level = this.mode === 'auto' ? detectInitialQuality(this.env) : this.mode;
  }

  /** Returns the configured mode (`'auto'` or a fixed tier). */
  getMode(): QualityMode {
    return this.mode;
  }

  /** Returns the currently active `QualityLevel`. */
  getLevel(): QualityLevel {
    return this.level;
  }

  /** Returns the `QualityPreset` for the currently active level. */
  getPreset(): QualityPreset {
    return QUALITY_PRESETS[this.level];
  }

  /** Updates the mode, persists it to `localStorage`, and notifies listeners if changed. */
  setMode(mode: QualityMode): void {
    const nextLevel = mode === 'auto' ? detectInitialQuality(this.env) : mode;
    const changed = this.mode !== mode || this.level !== nextLevel;

    this.mode = mode;
    this.level = nextLevel;
    this.resetSamples();
    this.persistMode(mode);

    if (changed) {
      this.notify();
    }
  }

  /** Subscribes to quality level/mode changes; returns an unsubscribe callback. */
  onChange(listener: QualityChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Records a rendered frame duration in milliseconds and updates the rolling
   * FPS average. In `'auto'` mode, downgrades 1 tier after >= 3000 ms below 40 FPS.
   */
  recordFrame(dtMs: number): QualityLevel {
    if (!Number.isFinite(dtMs) || dtMs <= 0) {
      return this.level;
    }

    const clampedDt = Math.min(dtMs, MAX_SAMPLE_DT_MS);
    this.samples.push(clampedDt);
    this.windowMs += clampedDt;

    while (this.samples.length > 1) {
      const oldest = this.samples[0];
      if (oldest === undefined || this.windowMs - oldest < AUTO_DOWNGRADE_WINDOW_MS) {
        break;
      }
      this.samples.shift();
      this.windowMs -= oldest;
    }

    if (
      this.mode === 'auto' &&
      this.level !== 'low' &&
      this.windowMs >= AUTO_DOWNGRADE_WINDOW_MS
    ) {
      const avgFps = this.getCurrentFps();
      if (avgFps < AUTO_DOWNGRADE_FPS_THRESHOLD) {
        const nextLevel = downgradeOnce(this.level);
        if (nextLevel !== this.level) {
          this.level = nextLevel;
          this.resetSamples();
          this.notify();
        }
      }
    }

    return this.level;
  }

  /** Returns the current rolling average FPS (`0` when no frames recorded). */
  getCurrentFps(): number {
    if (this.samples.length === 0 || this.windowMs <= 0) {
      return 0;
    }
    return (this.samples.length * 1000) / this.windowMs;
  }

  private resetSamples(): void {
    this.samples = [];
    this.windowMs = 0;
  }

  private readPersistedMode(): QualityMode | null {
    if (!this.storage) {
      return null;
    }
    try {
      const raw = this.storage.getItem(QUALITY_STORAGE_KEY);
      return isValidMode(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  private persistMode(mode: QualityMode): void {
    if (!this.storage) {
      return;
    }
    try {
      this.storage.setItem(QUALITY_STORAGE_KEY, mode);
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.level, this.mode);
    }
  }
}
