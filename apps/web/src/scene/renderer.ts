import {
  Material,
  Object3D,
  PCFShadowMap,
  PCFSoftShadowMap,
  PerspectiveCamera,
  SRGBColorSpace,
  Scene,
  Texture,
  WebGLRenderer,
} from 'three';
import { QualityManager, type QualityLevel, type QualityPreset } from './quality.js';

/** Configuration options for `DominoRenderer`. */
export interface DominoRendererOptions {
  canvas: HTMLCanvasElement;
  qualityManager?: QualityManager;
  fov?: number;
  near?: number;
  far?: number;
  onFps?: (fps: number) => void;
  onContextLost?: (event: Event) => void;
  onContextRestored?: (event: Event) => void;
}

const FPS_REPORT_INTERVAL_MS = 500;
const MATERIAL_TEXTURE_KEYS = [
  'map',
  'alphaMap',
  'aoMap',
  'bumpMap',
  'emissiveMap',
  'envMap',
  'lightMap',
  'metalnessMap',
  'normalMap',
  'roughnessMap',
] as const;

function disposeMaterial(material: Material): void {
  const record = material as unknown as Record<string, unknown>;
  for (const key of MATERIAL_TEXTURE_KEYS) {
    const maybeTex = record[key];
    if (maybeTex instanceof Texture) {
      maybeTex.dispose();
    }
  }
  material.dispose();
}

function disposeObjectSubtree(root: Object3D): void {
  root.traverse((obj) => {
    const meshLike = obj as Object3D & {
      geometry?: { dispose: () => void };
      material?: Material | Material[];
    };
    if (meshLike.geometry && typeof meshLike.geometry.dispose === 'function') {
      meshLike.geometry.dispose();
    }
    if (Array.isArray(meshLike.material)) {
      for (const mat of meshLike.material) {
        disposeMaterial(mat);
      }
    } else if (meshLike.material) {
      disposeMaterial(meshLike.material);
    }
  });
}

/**
 * Wraps Three.js `WebGLRenderer`, `Scene`, and `PerspectiveCamera` with
 * on-demand rendering, visibility pause, DPR clamping, quality management,
 * WebGL context loss handling, and full GPU disposal.
 */
export class DominoRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly quality: QualityManager;

  private readonly onFps?: (fps: number) => void;
  private readonly onContextLostCallback?: (event: Event) => void;
  private readonly onContextRestoredCallback?: (event: Event) => void;
  private readonly unsubscribeQuality: () => void;

  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private beforeRenderCallback: ((dtMs: number) => void) | null = null;

  private dirty = true;
  private animating = false;
  private paused = false;
  private contextLost = false;
  private disposed = false;

  private lastFrameTimeMs: number | null = null;
  private lastFpsReportMs = 0;

  constructor(options: DominoRendererOptions) {
    this.canvas = options.canvas;
    this.quality = options.qualityManager ?? new QualityManager();
    this.onFps = options.onFps;
    this.onContextLostCallback = options.onContextLost;
    this.onContextRestoredCallback = options.onContextRestored;

    const preset = this.quality.getPreset();
    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      antialias: preset.antialias,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.applyPreset(preset);

    this.scene = new Scene();
    const initialWidth = Math.max(1, this.canvas.clientWidth || this.canvas.width || 300);
    const initialHeight = Math.max(1, this.canvas.clientHeight || this.canvas.height || 150);
    this.camera = new PerspectiveCamera(
      options.fov ?? 45,
      initialWidth / initialHeight,
      options.near ?? 0.1,
      options.far ?? 150,
    );

    this.paused = typeof document !== 'undefined' && document.visibilityState === 'hidden';

    this.unsubscribeQuality = this.quality.onChange((level) => {
      this.handleQualityChange(level);
    });

    this.attachListeners();
    this.resize(initialWidth, initialHeight);
  }

  /** Registers an optional callback executed before each rendered frame. */
  setBeforeRender(callback: ((dtMs: number) => void) | null): void {
    this.beforeRenderCallback = callback;
  }

  /** Marks the scene dirty and schedules a single on-demand frame render. */
  requestRender(): void {
    if (this.disposed) {
      return;
    }
    this.dirty = true;
    this.scheduleFrame();
  }

  /** Enables or disables continuous animation frames (still pauses when tab hidden). */
  setAnimating(active: boolean): void {
    if (this.disposed) {
      return;
    }
    this.animating = active;
    if (active) {
      this.scheduleFrame();
    }
  }

  /** Resizes the renderer and camera aspect ratio, clamping DPR to the quality preset. */
  resize(width?: number, height?: number): void {
    if (this.disposed) {
      return;
    }
    const targetWidth = Math.max(1, Math.floor(width ?? (this.canvas.clientWidth || 1)));
    const targetHeight = Math.max(1, Math.floor(height ?? (this.canvas.clientHeight || 1)));

    const deviceDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const clampedDpr = Math.min(deviceDpr, this.quality.getPreset().dpr);

    this.renderer.setPixelRatio(clampedDpr);
    this.renderer.setSize(targetWidth, targetHeight, false);

    this.camera.aspect = targetWidth / targetHeight;
    this.camera.updateProjectionMatrix();

    this.requestRender();
  }

  /** Releases all scene GPU resources, renderer context, observers, and DOM listeners. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.cancelScheduledFrame();
    this.unsubscribeQuality();
    this.detachListeners();

    disposeObjectSubtree(this.scene);
    this.scene.clear();
    this.renderer.dispose();
  }

  private applyPreset(preset: QualityPreset): void {
    if (preset.shadows === 'blob') {
      this.renderer.shadowMap.enabled = false;
    } else if (preset.shadows === 'pcf512') {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = PCFShadowMap;
    } else {
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = PCFSoftShadowMap;
    }
  }

  private handleQualityChange(_level: QualityLevel): void {
    if (this.disposed) {
      return;
    }
    this.applyPreset(this.quality.getPreset());
    this.resize();
    this.requestRender();
  }

  private scheduleFrame(): void {
    if (this.disposed || this.paused || this.contextLost || this.rafId !== null) {
      return;
    }
    if (!this.dirty && !this.animating) {
      return;
    }
    this.rafId = requestAnimationFrame(this.tick);
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.lastFrameTimeMs = null;
  }

  private readonly tick = (nowMs: number): void => {
    this.rafId = null;
    if (this.disposed || this.paused || this.contextLost) {
      this.lastFrameTimeMs = null;
      return;
    }

    const dtMs = this.lastFrameTimeMs !== null ? Math.max(0, nowMs - this.lastFrameTimeMs) : 0;
    const isConsecutiveFrame = this.lastFrameTimeMs !== null;
    this.lastFrameTimeMs = nowMs;

    if (isConsecutiveFrame && dtMs > 0) {
      this.quality.recordFrame(dtMs);
      if (this.onFps && nowMs - this.lastFpsReportMs >= FPS_REPORT_INTERVAL_MS) {
        this.lastFpsReportMs = nowMs;
        this.onFps(Math.round(this.quality.getCurrentFps()));
      }
    }

    if (this.beforeRenderCallback) {
      this.beforeRenderCallback(dtMs);
    }

    if (this.dirty || this.animating) {
      this.dirty = false;
      this.renderer.render(this.scene, this.camera);
    }

    if (this.animating || this.dirty) {
      this.scheduleFrame();
    } else {
      this.lastFrameTimeMs = null;
    }
  };

  private readonly handleResize = (): void => {
    this.resize();
  };

  private readonly handleVisibilityChange = (): void => {
    if (typeof document === 'undefined') {
      return;
    }
    this.paused = document.visibilityState === 'hidden';
    if (this.paused) {
      this.cancelScheduledFrame();
    } else {
      this.lastFrameTimeMs = null;
      this.requestRender();
    }
  };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.cancelScheduledFrame();
    this.onContextLostCallback?.(event);
  };

  private readonly handleContextRestored = (event: Event): void => {
    this.contextLost = false;
    this.applyPreset(this.quality.getPreset());
    this.resize();
    this.onContextRestoredCallback?.(event);
    this.requestRender();
  };

  private attachListeners(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.handleResize);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.canvas);
    }
  }

  private detachListeners(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleResize);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }
}
