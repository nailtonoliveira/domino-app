import type { QualityLevel } from '../quality.js';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface TweenTarget {
  position?: Vec3Like;
  rotation?: Vec3Like;
  scale?: Vec3Like;
}

export type EaseFn = (t: number) => number;

export interface TweenOptions {
  target: TweenTarget;
  durationMs: number;
  delayMs?: number;
  fromPosition?: Partial<Vec3Like>;
  toPosition?: Partial<Vec3Like>;
  fromRotation?: Partial<Vec3Like>;
  toRotation?: Partial<Vec3Like>;
  fromScale?: Partial<Vec3Like>;
  toScale?: Partial<Vec3Like>;
  /** Extra vertical parabolic lift (`sin(pi * t) * arcHeight`) applied to `position.y` during flight. */
  arcHeight?: number;
  ease?: EaseFn;
  onUpdate?: (progress: number) => void;
  onComplete?: () => void;
  /** Optional identifier used to replace or cancel related tweens. */
  tag?: string;
}

export interface TweenHandle {
  readonly id: number;
  readonly tag?: string;
  isActive(): boolean;
  cancel(): void;
}

export interface TweenManagerOptions {
  quality?: QualityLevel;
  reducedMotion?: boolean;
}

interface AxisTrack {
  target: Vec3Like;
  axis: 'x' | 'y' | 'z';
  start: number;
  end: number;
  isArcY: boolean;
}

interface ActiveTween {
  readonly id: number;
  readonly target: TweenTarget;
  readonly tag?: string;
  readonly tracks: AxisTrack[];
  readonly durationMs: number;
  readonly arcHeight: number;
  readonly ease: EaseFn;
  readonly onUpdate?: (progress: number) => void;
  readonly onComplete?: () => void;
  delayRemainingMs: number;
  elapsedMs: number;
  cancelled: boolean;
}

const AXES: readonly ('x' | 'y' | 'z')[] = ['x', 'y', 'z'];
const LOW_QUALITY_DURATION_SCALE = 0.55;

/** Standard cubic ease-out curve mapping `[0, 1]` -> `[0, 1]`. */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

/** Detects whether the user/OS prefers reduced motion via media query. */
export function detectReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function collectChannelTracks(
  tracks: AxisTrack[],
  targetProp: Vec3Like | undefined,
  fromProp: Partial<Vec3Like> | undefined,
  toProp: Partial<Vec3Like> | undefined,
  isPosition: boolean,
): void {
  if (!targetProp || !toProp) {
    return;
  }
  for (const axis of AXES) {
    const endVal = toProp[axis];
    if (endVal === undefined) {
      continue;
    }
    const startVal = fromProp?.[axis] ?? targetProp[axis];
    tracks.push({
      target: targetProp,
      axis,
      start: startVal,
      end: endVal,
      isArcY: isPosition && axis === 'y',
    });
  }
}

function applyEndState(tracks: readonly AxisTrack[]): void {
  for (const track of tracks) {
    track.target[track.axis] = track.end;
  }
}

function applyStartState(tracks: readonly AxisTrack[]): void {
  for (const track of tracks) {
    track.target[track.axis] = track.start;
  }
}

/**
 * Zero-dependency tween manager designed for on-demand Three.js rendering.
 *
 * `update(dtMs)` returns `true` while any tween remains active so callers
 * can drive `DominoRenderer.setAnimating(true)` only while animations run.
 */
export class TweenManager {
  private tweens: ActiveTween[] = [];
  private nextId = 1;
  private quality: QualityLevel;
  private reducedMotion: boolean;
  private readonly reducedMotionExplicit: boolean;
  private mediaQuery: MediaQueryList | null = null;
  private disposed = false;

  constructor(options: TweenManagerOptions = {}) {
    this.quality = options.quality ?? 'high';
    this.reducedMotionExplicit = options.reducedMotion !== undefined;
    this.reducedMotion = options.reducedMotion ?? detectReducedMotion();

    if (
      !this.reducedMotionExplicit &&
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function'
    ) {
      try {
        this.mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        if (typeof this.mediaQuery.addEventListener === 'function') {
          this.mediaQuery.addEventListener('change', this.handleMediaChange);
        }
      } catch {
        this.mediaQuery = null;
      }
    }
  }

  /** Updates quality tier (used to shorten tween durations on `'low'`). */
  setQuality(level: QualityLevel): void {
    this.quality = level;
  }

  /** Returns the active quality tier used for duration scaling. */
  getQuality(): QualityLevel {
    return this.quality;
  }

  /** Returns whether reduced-motion immediate completion is currently active. */
  isReducedMotion(): boolean {
    return this.reducedMotion;
  }

  /** Overrides reduced-motion behavior dynamically. */
  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  /** Returns `true` when at least one tween is currently running or delayed. */
  isActive(): boolean {
    return this.tweens.length > 0;
  }

  /** Returns the count of currently active tweens. */
  getActiveCount(): number {
    return this.tweens.length;
  }

  /** Starts a new tween (or finishes immediately under reduced motion / zero duration). */
  to(options: TweenOptions): TweenHandle {
    if (this.disposed) {
      return {
        id: -1,
        tag: options.tag,
        isActive: () => false,
        cancel: () => {},
      };
    }

    if (options.tag !== undefined) {
      this.cancel(options.tag);
    }

    const id = this.nextId++;
    const tracks: AxisTrack[] = [];
    collectChannelTracks(tracks, options.target.position, options.fromPosition, options.toPosition, true);
    collectChannelTracks(tracks, options.target.rotation, options.fromRotation, options.toRotation, false);
    collectChannelTracks(tracks, options.target.scale, options.fromScale, options.toScale, false);

    if (this.reducedMotion || options.durationMs <= 0) {
      applyEndState(tracks);
      options.onUpdate?.(1);
      options.onComplete?.();
      return {
        id,
        tag: options.tag,
        isActive: () => false,
        cancel: () => {},
      };
    }

    applyStartState(tracks);

    const durationScale = this.quality === 'low' ? LOW_QUALITY_DURATION_SCALE : 1;
    const durationMs = Math.max(1, options.durationMs * durationScale);
    const delayRemainingMs = Math.max(0, (options.delayMs ?? 0) * durationScale);

    const tween: ActiveTween = {
      id,
      target: options.target,
      tag: options.tag,
      tracks,
      durationMs,
      arcHeight: options.arcHeight ?? 0,
      ease: options.ease ?? easeOutCubic,
      onUpdate: options.onUpdate,
      onComplete: options.onComplete,
      delayRemainingMs,
      elapsedMs: 0,
      cancelled: false,
    };

    this.tweens.push(tween);

    return {
      id,
      tag: options.tag,
      isActive: () => !tween.cancelled && this.tweens.includes(tween),
      cancel: () => {
        this.cancel(id);
      },
    };
  }

  /** Cancels a tween by numeric handle ID or string tag. */
  cancel(idOrTag: number | string): void {
    const remaining: ActiveTween[] = [];
    for (const tween of this.tweens) {
      const matches = typeof idOrTag === 'number' ? tween.id === idOrTag : tween.tag === idOrTag;
      if (matches) {
        tween.cancelled = true;
      } else {
        remaining.push(tween);
      }
    }
    this.tweens = remaining;
  }

  /** Cancels all active tweens targeting the given object. */
  cancelByTarget(target: TweenTarget): void {
    const remaining: ActiveTween[] = [];
    for (const tween of this.tweens) {
      if (tween.target === target) {
        tween.cancelled = true;
      } else {
        remaining.push(tween);
      }
    }
    this.tweens = remaining;
  }

  /** Cancels all active tweens without invoking completion callbacks. */
  cancelAll(): void {
    for (const tween of this.tweens) {
      tween.cancelled = true;
    }
    this.tweens = [];
  }

  /**
   * Advances all active tweens by `dtMs`.
   * Returns `true` while any tween remains active, `false` when idle.
   */
  update(dtMs: number): boolean {
    if (this.tweens.length === 0) {
      return false;
    }

    const delta = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;

    if (this.reducedMotion) {
      const toFinish = this.tweens;
      this.tweens = [];
      for (const tween of toFinish) {
        if (tween.cancelled) {
          continue;
        }
        applyEndState(tween.tracks);
        tween.onUpdate?.(1);
        tween.onComplete?.();
      }
      return this.tweens.length > 0;
    }

    const remaining: ActiveTween[] = [];
    const completedCallbacks: Array<() => void> = [];

    for (const tween of this.tweens) {
      if (tween.cancelled) {
        continue;
      }

      if (tween.delayRemainingMs > 0) {
        if (delta <= tween.delayRemainingMs) {
          tween.delayRemainingMs -= delta;
          remaining.push(tween);
          continue;
        }
        const leftover = delta - tween.delayRemainingMs;
        tween.delayRemainingMs = 0;
        tween.elapsedMs += leftover;
      } else {
        tween.elapsedMs += delta;
      }

      const rawT = Math.min(1, tween.elapsedMs / tween.durationMs);
      const easedT = tween.ease(rawT);

      if (rawT >= 1) {
        applyEndState(tween.tracks);
        tween.onUpdate?.(1);
        if (tween.onComplete) {
          completedCallbacks.push(tween.onComplete);
        }
      } else {
        for (const track of tween.tracks) {
          let value = track.start + (track.end - track.start) * easedT;
          if (track.isArcY && tween.arcHeight !== 0) {
            value += Math.sin(Math.PI * rawT) * tween.arcHeight;
          }
          track.target[track.axis] = value;
        }
        tween.onUpdate?.(easedT);
        remaining.push(tween);
      }
    }

    this.tweens = remaining;

    for (const cb of completedCallbacks) {
      cb();
    }

    return this.tweens.length > 0;
  }

  /** Cancels all tweens and removes media-query listeners. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.cancelAll();
    if (this.mediaQuery && typeof this.mediaQuery.removeEventListener === 'function') {
      this.mediaQuery.removeEventListener('change', this.handleMediaChange);
    }
    this.mediaQuery = null;
  }

  private readonly handleMediaChange = (event: MediaQueryListEvent): void => {
    this.reducedMotion = event.matches;
  };
}
