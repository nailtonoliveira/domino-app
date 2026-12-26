import {
  type Arm,
  type GameEvent,
  type PieceId,
  type PlayerView,
  type Seat,
} from '@domino/protocol';
import {
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Raycaster,
  SRGBColorSpace,
  Vector2,
} from 'three';
import { TweenManager } from './anim/tween.js';
import {
  DEFAULT_BOARD_BOUNDS,
  layoutBoard,
  type BoardBounds,
  type BoardLayoutResult,
  type BoardPieceTransform,
} from './layout/board.js';
import { DominoPieceFactory, type DominoPieceInstance } from './piece.js';
import { QualityManager, type QualityLevel, type QualityMode } from './quality.js';
import { DominoRenderer } from './renderer.js';
import { DominoTable } from './table.js';

export interface GameSceneCallbacks {
  onSelectPiece?: (pieceId: PieceId | null) => void;
  onSelectArm?: (arm: Arm) => void;
  onPlayPiece?: (pieceId: PieceId, arm: Arm) => void;
  onFps?: (fps: number) => void;
  onContextLost?: (lost: boolean) => void;
  onQualityChange?: (level: QualityLevel) => void;
}

export const TABLE_BOUNDS: BoardBounds = { ...DEFAULT_BOARD_BOUNDS };

const ALL_ARMS: readonly Arm[] = ['left', 'right', 'up', 'down'];

const EMPTY_BOARD: PlayerView['board'] = {
  center: null,
  spinner: false,
  arms: { left: [], right: [], up: [], down: [] },
  openEnds: [],
  endsSum: null,
  lockedArms: [],
};

const TABLE_WIDTH = 20;
const TABLE_DEPTH = 14;
const CAMERA_TILT_RAD = 0.34;
const BASE_CAMERA_HEIGHT = 16;
const MIN_CAMERA_HEIGHT = 6;
const MAX_CAMERA_HEIGHT = 60;
const PLAY_TWEEN_DURATION_MS = 240;
const TAP_SLOP_PX = 10;

interface ActivePointer {
  x: number;
  y: number;
}

interface TapCandidate {
  pointerId: number;
  startX: number;
  startY: number;
  cancelled: boolean;
}

interface PendingPlayAnim {
  seat: Seat;
  arm: Arm;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createAnchorPadTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const half = size / 2;
    const glow = ctx.createRadialGradient(half, half, size * 0.08, half, half, half);
    glow.addColorStop(0, 'rgba(255, 224, 102, 0.72)');
    glow.addColorStop(0.58, 'rgba(212, 175, 55, 0.42)');
    glow.addColorStop(1, 'rgba(212, 175, 55, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, size, size);

    const pad = 16;
    const radius = 18;
    const rectSize = size - pad * 2;
    ctx.beginPath();
    ctx.moveTo(pad + radius, pad);
    ctx.lineTo(pad + rectSize - radius, pad);
    ctx.quadraticCurveTo(pad + rectSize, pad, pad + rectSize, pad + radius);
    ctx.lineTo(pad + rectSize, pad + rectSize - radius);
    ctx.quadraticCurveTo(
      pad + rectSize,
      pad + rectSize,
      pad + rectSize - radius,
      pad + rectSize,
    );
    ctx.lineTo(pad + radius, pad + rectSize);
    ctx.quadraticCurveTo(pad, pad + rectSize, pad, pad + rectSize - radius);
    ctx.lineTo(pad, pad + radius);
    ctx.quadraticCurveTo(pad, pad, pad + radius, pad);
    ctx.closePath();

    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(255, 232, 128, 0.95)';
    ctx.stroke();
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createLockedPadTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const half = size / 2;
    const glow = ctx.createRadialGradient(half, half, size * 0.1, half, half, half);
    glow.addColorStop(0, 'rgba(141, 153, 174, 0.34)');
    glow.addColorStop(0.7, 'rgba(108, 117, 125, 0.22)');
    glow.addColorStop(1, 'rgba(108, 117, 125, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, size, size);

    const pad = 18;
    const radius = 16;
    const rectSize = size - pad * 2;
    ctx.beginPath();
    ctx.moveTo(pad + radius, pad);
    ctx.lineTo(pad + rectSize - radius, pad);
    ctx.quadraticCurveTo(pad + rectSize, pad, pad + rectSize, pad + radius);
    ctx.lineTo(pad + rectSize, pad + rectSize - radius);
    ctx.quadraticCurveTo(
      pad + rectSize,
      pad + rectSize,
      pad + rectSize - radius,
      pad + rectSize,
    );
    ctx.lineTo(pad + radius, pad + rectSize);
    ctx.quadraticCurveTo(pad, pad + rectSize, pad, pad + rectSize - radius);
    ctx.lineTo(pad, pad + radius);
    ctx.quadraticCurveTo(pad, pad, pad + radius, pad);
    ctx.closePath();

    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(180, 190, 200, 0.78)';
    ctx.stroke();

    // Diagonal cross to clearly signal locked/disabled state without relying solely on color.
    const crossInset = 38;
    ctx.beginPath();
    ctx.moveTo(crossInset, crossInset);
    ctx.lineTo(size - crossInset, size - crossInset);
    ctx.moveTo(size - crossInset, crossInset);
    ctx.lineTo(crossInset, size - crossInset);
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(205, 212, 220, 0.85)';
    ctx.stroke();
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function resolvePlayableArms(view: PlayerView | null, selectedPiece: PieceId | null): Set<Arm> {
  const arms = new Set<Arm>();
  if (!view || !selectedPiece) {
    return arms;
  }
  if (view.phase !== 'playing' || view.turnSeat !== view.mySeat) {
    return arms;
  }
  if (!view.myHand.includes(selectedPiece)) {
    return arms;
  }

  const locked = new Set<Arm>(view.board.lockedArms);

  if (view.aids.playable) {
    const entry = view.aids.playable.find((item) => item.pieceId === selectedPiece);
    if (entry) {
      for (const arm of entry.arms) {
        if (!locked.has(arm)) {
          arms.add(arm);
        }
      }
    }
    return arms;
  }

  if (!view.board.center) {
    arms.add('left');
    return arms;
  }

  // When aids.playable is omitted (aid disabled), expose open non-locked arms and let the server validate.
  const candidateArms =
    view.board.openEnds.length > 0
      ? view.board.openEnds.map((openEnd) => openEnd.arm)
      : ALL_ARMS;
  for (const arm of candidateArms) {
    if (!locked.has(arm)) {
      arms.add(arm);
    }
  }
  return arms;
}

/**
 * Orchestrates the 3D domino table, board pieces, interactive left/right anchor
 * target pads, camera zoom/recentering, pointer/touch raycasting, and play tweens.
 */
export class GameScene {
  private readonly container: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ownsCanvas: boolean;
  private readonly callbacks: GameSceneCallbacks;

  private readonly qualityManager: QualityManager;
  private readonly renderer: DominoRenderer;
  private readonly table: DominoTable;
  private readonly pieceFactory: DominoPieceFactory;
  private readonly tweens: TweenManager;

  private readonly boardPieces = new Map<PieceId, DominoPieceInstance>();
  private readonly pieceTransforms = new Map<PieceId, BoardPieceTransform>();
  private readonly pendingPlayAnims = new Map<PieceId, PendingPlayAnim>();

  private readonly padGeometry: PlaneGeometry;
  private readonly padTexture: CanvasTexture;
  private readonly padMaterial: MeshBasicMaterial;
  private readonly padMeshes: Record<Arm, Mesh>;
  private readonly lockedPadTexture: CanvasTexture;
  private readonly lockedPadMaterial: MeshBasicMaterial;
  private readonly lockedPadMeshes: Record<Arm, Mesh>;

  private readonly raycaster = new Raycaster();
  private readonly pointerNdc = new Vector2();
  private readonly activePointers = new Map<number, ActivePointer>();
  private tapCandidate: TapCandidate | null = null;
  private lastPinchDistance: number | null = null;

  private readonly unsubscribeQuality: () => void;

  private currentView: PlayerView | null = null;
  private selectedPiece: PieceId | null = null;
  private lastLayout: BoardLayoutResult = layoutBoard(EMPTY_BOARD, TABLE_BOUNDS);
  private lastRound: number | null = null;
  private hasInitializedView = false;
  private userZoomed = false;

  private cameraHeight = BASE_CAMERA_HEIGHT;
  private cameraTargetX = 0;
  private cameraTargetZ = 0;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: GameSceneCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    if (container instanceof HTMLCanvasElement) {
      this.canvas = container;
      this.ownsCanvas = false;
    } else {
      this.canvas = document.createElement('canvas');
      this.canvas.style.width = '100%';
      this.canvas.style.height = '100%';
      this.canvas.style.display = 'block';
      this.canvas.style.touchAction = 'none';
      this.container.appendChild(this.canvas);
      this.ownsCanvas = true;
    }

    this.qualityManager = new QualityManager();
    const initialLevel = this.qualityManager.getLevel();

    this.renderer = new DominoRenderer({
      canvas: this.canvas,
      qualityManager: this.qualityManager,
      onFps: (fps) => this.callbacks.onFps?.(fps),
      onContextLost: () => this.callbacks.onContextLost?.(true),
      onContextRestored: () => this.callbacks.onContextLost?.(false),
    });

    this.table = new DominoTable({
      width: TABLE_WIDTH,
      depth: TABLE_DEPTH,
      quality: initialLevel,
    });
    this.renderer.scene.add(this.table.group);

    this.pieceFactory = new DominoPieceFactory(initialLevel);
    this.tweens = new TweenManager({ quality: initialLevel });

    this.padGeometry = new PlaneGeometry(1.35, 1.35);
    this.padGeometry.rotateX(-Math.PI / 2);
    this.padTexture = createAnchorPadTexture();
    this.padMaterial = new MeshBasicMaterial({
      map: this.padTexture,
      transparent: true,
      depthWrite: false,
    });

    this.lockedPadTexture = createLockedPadTexture();
    this.lockedPadMaterial = new MeshBasicMaterial({
      map: this.lockedPadTexture,
      transparent: true,
      depthWrite: false,
    });

    const createPadMesh = (name: string, material: MeshBasicMaterial, y: number): Mesh => {
      const mesh = new Mesh(this.padGeometry, material);
      mesh.name = name;
      mesh.visible = false;
      mesh.position.set(0, y, 0);
      return mesh;
    };

    this.padMeshes = {
      left: createPadMesh('anchor-pad-left', this.padMaterial, 0.025),
      right: createPadMesh('anchor-pad-right', this.padMaterial, 0.025),
      up: createPadMesh('anchor-pad-up', this.padMaterial, 0.025),
      down: createPadMesh('anchor-pad-down', this.padMaterial, 0.025),
    };

    this.lockedPadMeshes = {
      left: createPadMesh('locked-pad-left', this.lockedPadMaterial, 0.02),
      right: createPadMesh('locked-pad-right', this.lockedPadMaterial, 0.02),
      up: createPadMesh('locked-pad-up', this.lockedPadMaterial, 0.02),
      down: createPadMesh('locked-pad-down', this.lockedPadMaterial, 0.02),
    };

    this.renderer.scene.add(
      this.padMeshes.left,
      this.padMeshes.right,
      this.padMeshes.up,
      this.padMeshes.down,
      this.lockedPadMeshes.left,
      this.lockedPadMeshes.right,
      this.lockedPadMeshes.up,
      this.lockedPadMeshes.down,
    );

    this.unsubscribeQuality = this.qualityManager.onChange((level) => {
      if (this.disposed) {
        return;
      }
      this.table.setQuality(level);
      this.pieceFactory.setQuality(level);
      this.tweens.setQuality(level);
      this.callbacks.onQualityChange?.(level);
      this.renderer.requestRender();
    });

    this.renderer.setBeforeRender((dtMs) => {
      const stillAnimating = this.tweens.update(dtMs);
      if (!stillAnimating) {
        this.renderer.setAnimating(false);
        this.renderer.requestRender();
      }
    });

    this.attachInputListeners();
    this.recenterCamera();
  }

  /** Synchronizes the 3D board pieces and target anchor pads with the latest `PlayerView`. */
  updateView(view: PlayerView, selectedPiece: PieceId | null): void {
    if (this.disposed) {
      return;
    }

    const roundChanged = this.lastRound !== null && view.round !== this.lastRound;
    this.lastRound = view.round;
    this.currentView = view;
    this.selectedPiece = selectedPiece;

    if (roundChanged) {
      this.userZoomed = false;
      this.pendingPlayAnims.clear();
    }

    const layout = layoutBoard(view.board, TABLE_BOUNDS);
    this.lastLayout = layout;

    const nextIds = new Set<PieceId>();
    for (const transform of layout.pieces) {
      nextIds.add(transform.pieceId);
    }

    for (const [pieceId, instance] of this.boardPieces) {
      if (!nextIds.has(pieceId)) {
        this.tweens.cancelByTarget(instance.group);
        instance.dispose();
        this.boardPieces.delete(pieceId);
        this.pieceTransforms.delete(pieceId);
      }
    }

    for (const transform of layout.pieces) {
      let instance = this.boardPieces.get(transform.pieceId);
      const prevTransform = this.pieceTransforms.get(transform.pieceId);
      const isNewPiece = !instance;

      if (!instance) {
        instance = this.pieceFactory.createPiece(transform.pieceId);
        this.renderer.scene.add(instance.group);
        this.boardPieces.set(transform.pieceId, instance);
      }

      this.pieceTransforms.set(transform.pieceId, transform);

      const pendingAnim = this.pendingPlayAnims.get(transform.pieceId);
      if (pendingAnim) {
        this.pendingPlayAnims.delete(transform.pieceId);
        this.startPlayTween(instance, transform, pendingAnim.seat);
        continue;
      }

      const transformChanged =
        !prevTransform ||
        prevTransform.x !== transform.x ||
        prevTransform.z !== transform.z ||
        prevTransform.rotY !== transform.rotY;

      if (isNewPiece || transformChanged) {
        this.tweens.cancelByTarget(instance.group);
        instance.group.position.set(transform.x, 0, transform.z);
        instance.group.rotation.set(0, transform.rotY, 0);
        instance.group.scale.set(1, 1, 1);
      }
    }

    this.updateAnchorPads(view, selectedPiece, layout);

    if (!this.hasInitializedView || roundChanged || !this.userZoomed) {
      this.hasInitializedView = true;
      this.applyRecommendedFraming(layout);
    }

    this.renderer.requestRender();
  }

  /** Triggers short visual animations for domain events such as `'played'`. */
  handleEvents(events: readonly GameEvent[]): void {
    if (this.disposed) {
      return;
    }

    for (const event of events) {
      if (event.type === 'round-started') {
        this.pendingPlayAnims.clear();
        continue;
      }

      if (event.type === 'played') {
        const instance = this.boardPieces.get(event.pieceId);
        const transform = this.pieceTransforms.get(event.pieceId);
        if (instance && transform) {
          this.pendingPlayAnims.delete(event.pieceId);
          this.startPlayTween(instance, transform, event.seat);
        } else {
          this.pendingPlayAnims.set(event.pieceId, {
            seat: event.seat,
            arm: event.arm,
          });
        }
      }
    }
  }

  /** Sets the active quality mode (`'auto' | 'low' | 'medium' | 'high'`). */
  setQualityMode(mode: QualityMode): void {
    if (this.disposed) {
      return;
    }
    this.qualityManager.setMode(mode);
  }

  /** Returns the configured quality mode. */
  getQualityMode(): QualityMode {
    return this.qualityManager.getMode();
  }

  /** Returns the currently active resolved quality level. */
  getQualityLevel(): QualityLevel {
    return this.qualityManager.getLevel();
  }

  /** Recenters the camera over the active chain using `layout.recommendedZoom`. */
  recenterCamera(): void {
    if (this.disposed) {
      return;
    }
    this.userZoomed = false;
    this.applyRecommendedFraming(this.lastLayout);
    this.renderer.requestRender();
  }

  /** Adjusts camera zoom (`delta > 0` zooms in, `delta < 0` zooms out), clamped to safe bounds. */
  zoomBy(delta: number): void {
    if (this.disposed || !Number.isFinite(delta) || delta === 0) {
      return;
    }
    this.userZoomed = true;
    const clampedDelta = clamp(delta, -1.5, 1.5);
    this.cameraHeight = clamp(
      this.cameraHeight * Math.exp(-clampedDelta),
      MIN_CAMERA_HEIGHT,
      MAX_CAMERA_HEIGHT,
    );
    this.applyCameraTransform();
    this.renderer.requestRender();
  }

  /** Releases all DOM listeners, tweens, geometries, materials, textures, and WebGL resources. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.detachInputListeners();
    this.unsubscribeQuality();
    this.renderer.setBeforeRender(null);

    this.tweens.dispose();
    this.pendingPlayAnims.clear();

    for (const instance of this.boardPieces.values()) {
      instance.dispose();
    }
    this.boardPieces.clear();
    this.pieceTransforms.clear();

    for (const arm of ALL_ARMS) {
      this.padMeshes[arm].removeFromParent();
      this.lockedPadMeshes[arm].removeFromParent();
    }
    this.padGeometry.dispose();
    this.padMaterial.dispose();
    this.padTexture.dispose();
    this.lockedPadMaterial.dispose();
    this.lockedPadTexture.dispose();

    this.pieceFactory.dispose();
    this.table.dispose();
    this.renderer.dispose();

    if (this.ownsCanvas) {
      this.canvas.remove();
    }
  }

  private applyRecommendedFraming(layout: BoardLayoutResult): void {
    this.cameraTargetX = layout.bounds.centerX;
    this.cameraTargetZ = layout.bounds.centerZ;

    const aspect = Math.max(0.45, this.renderer.camera.aspect || 1);
    const portraitScale = aspect < 1 ? Math.min(2.1, 1 / aspect) : 1;
    const zoom = Math.max(0.25, layout.recommendedZoom);
    const heightFromZoom = (BASE_CAMERA_HEIGHT * portraitScale) / zoom;

    const fovRad = (this.renderer.camera.fov * Math.PI) / 180;
    const tanHalfVFov = Math.tan(fovRad / 2);
    const tanHalfHFov = tanHalfVFov * aspect;
    const cosTilt = Math.cos(CAMERA_TILT_RAD);

    const needWidth = Math.max(4, layout.bounds.width + 2.5);
    const needDepth = Math.max(4, layout.bounds.depth + 2.5);
    const heightForDepth = ((needDepth / 2) * cosTilt * cosTilt) / tanHalfVFov;
    const heightForWidth = ((needWidth / 2) * cosTilt) / tanHalfHFov;

    this.cameraHeight = clamp(
      Math.max(heightFromZoom, heightForDepth, heightForWidth),
      MIN_CAMERA_HEIGHT,
      MAX_CAMERA_HEIGHT,
    );

    this.applyCameraTransform();
  }

  private applyCameraTransform(): void {
    const zOffset = this.cameraHeight * Math.tan(CAMERA_TILT_RAD);
    this.renderer.camera.position.set(
      this.cameraTargetX,
      this.cameraHeight,
      this.cameraTargetZ + zOffset,
    );
    this.renderer.camera.lookAt(this.cameraTargetX, 0, this.cameraTargetZ);
  }

  private updateAnchorPads(
    view: PlayerView,
    selectedPiece: PieceId | null,
    layout: BoardLayoutResult,
  ): void {
    const playableArms = resolvePlayableArms(view, selectedPiece);
    const lockedArms = new Set<Arm>(view.board.center ? view.board.lockedArms : []);
    let anyPlayableVisible = false;

    for (const arm of ALL_ARMS) {
      const anchor = layout.armAnchors[arm];
      const isLocked = lockedArms.has(arm);
      const showPlayable = !isLocked && playableArms.has(arm);

      this.configurePad(this.padMeshes[arm], showPlayable, anchor.x, anchor.z, `pad:${arm}`, 0.025);
      this.configurePad(
        this.lockedPadMeshes[arm],
        isLocked,
        anchor.x,
        anchor.z,
        `locked-pad:${arm}`,
        0.02,
      );

      if (showPlayable) {
        anyPlayableVisible = true;
      }
    }

    if (!anyPlayableVisible) {
      this.canvas.style.cursor = 'default';
    }
  }

  private configurePad(
    mesh: Mesh,
    visible: boolean,
    x: number,
    z: number,
    tag: string,
    y: number,
  ): void {
    if (!visible) {
      this.tweens.cancel(tag);
      mesh.visible = false;
      mesh.scale.set(1, 1, 1);
      return;
    }

    const wasVisible = mesh.visible;
    mesh.position.set(x, y, z);
    mesh.visible = true;

    if (!wasVisible) {
      this.tweens.to({
        target: mesh,
        tag,
        durationMs: 160,
        fromScale: { x: 0.72, y: 1, z: 0.72 },
        toScale: { x: 1, y: 1, z: 1 },
      });
      this.syncAnimationState();
    }
  }

  private startPlayTween(
    instance: DominoPieceInstance,
    transform: BoardPieceTransform,
    seat: Seat,
  ): void {
    const isMyPlay = this.currentView !== null && seat === this.currentView.mySeat;
    const fromX = isMyPlay ? transform.x * 0.65 : transform.x;
    const fromZ = isMyPlay ? transform.z + 2.4 : transform.z - 1.4;

    this.tweens.cancelByTarget(instance.group);
    this.tweens.to({
      target: instance.group,
      tag: `piece:${transform.pieceId}`,
      durationMs: PLAY_TWEEN_DURATION_MS,
      fromPosition: { x: fromX, y: 2.0, z: fromZ },
      toPosition: { x: transform.x, y: 0, z: transform.z },
      fromRotation: { x: 0, y: transform.rotY, z: 0 },
      toRotation: { x: 0, y: transform.rotY, z: 0 },
      fromScale: { x: 1.08, y: 1.08, z: 1.08 },
      toScale: { x: 1, y: 1, z: 1 },
      arcHeight: 0.45,
      onComplete: () => {
        instance.group.position.set(transform.x, 0, transform.z);
        instance.group.rotation.set(0, transform.rotY, 0);
        instance.group.scale.set(1, 1, 1);
      },
    });

    this.syncAnimationState();
  }

  private syncAnimationState(): void {
    if (this.tweens.isActive()) {
      this.renderer.setAnimating(true);
    }
    this.renderer.requestRender();
  }

  private attachInputListeners(): void {
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  private detachInputListeners(): void {
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.removeEventListener('wheel', this.handleWheel);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) {
      return;
    }

    this.activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (this.activePointers.size === 1) {
      this.tapCandidate = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        cancelled: false,
      };
      this.lastPinchDistance = null;
    } else {
      if (this.tapCandidate) {
        this.tapCandidate.cancelled = true;
      }
      if (this.activePointers.size === 2) {
        this.lastPinchDistance = this.computePinchDistance();
      }
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed) {
      return;
    }

    if (this.activePointers.has(event.pointerId)) {
      this.activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

    if (
      this.tapCandidate &&
      this.tapCandidate.pointerId === event.pointerId &&
      !this.tapCandidate.cancelled
    ) {
      const moved = Math.hypot(
        event.clientX - this.tapCandidate.startX,
        event.clientY - this.tapCandidate.startY,
      );
      if (moved > TAP_SLOP_PX) {
        this.tapCandidate.cancelled = true;
      }
    }

    if (this.activePointers.size === 2) {
      const nextDist = this.computePinchDistance();
      if (nextDist !== null && this.lastPinchDistance !== null && this.lastPinchDistance > 0) {
        const ratio = nextDist / this.lastPinchDistance;
        if (Math.abs(ratio - 1) > 1e-3) {
          this.userZoomed = true;
          this.cameraHeight = clamp(
            this.cameraHeight / ratio,
            MIN_CAMERA_HEIGHT,
            MAX_CAMERA_HEIGHT,
          );
          this.applyCameraTransform();
          this.renderer.requestRender();
        }
      }
      this.lastPinchDistance = nextDist;
      return;
    }

    if (
      this.activePointers.size === 0 &&
      event.pointerType !== 'touch' &&
      ALL_ARMS.some((arm) => this.padMeshes[arm].visible)
    ) {
      const hitSide = this.pickAnchorPad(event.clientX, event.clientY);
      this.canvas.style.cursor = hitSide ? 'pointer' : 'default';
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.disposed) {
      return;
    }

    this.activePointers.delete(event.pointerId);
    if (this.activePointers.size < 2) {
      this.lastPinchDistance = null;
    }

    if (this.tapCandidate && this.tapCandidate.pointerId === event.pointerId) {
      const validTap = !this.tapCandidate.cancelled;
      this.tapCandidate = null;
      if (validTap) {
        this.handleTap(event.clientX, event.clientY);
      }
    }
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    this.activePointers.delete(event.pointerId);
    if (this.activePointers.size < 2) {
      this.lastPinchDistance = null;
    }
    if (this.tapCandidate && this.tapCandidate.pointerId === event.pointerId) {
      this.tapCandidate = null;
    }
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    if (this.disposed) {
      return;
    }
    event.preventDefault();
    if (event.deltaY === 0) {
      return;
    }
    const delta = -Math.sign(event.deltaY) * Math.min(0.25, Math.abs(event.deltaY) / 400);
    this.zoomBy(delta);
  };

  private computePinchDistance(): number | null {
    if (this.activePointers.size !== 2) {
      return null;
    }
    const iter = this.activePointers.values();
    const first = iter.next().value;
    const second = iter.next().value;
    if (!first || !second) {
      return null;
    }
    return Math.hypot(second.x - first.x, second.y - first.y);
  }

  private pickAnchorPad(clientX: number, clientY: number): Arm | null {
    const visiblePads: Mesh[] = [];
    for (const arm of ALL_ARMS) {
      if (this.padMeshes[arm].visible) {
        visiblePads.push(this.padMeshes[arm]);
      }
    }
    if (visiblePads.length === 0) {
      return null;
    }

    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.renderer.camera);

    const hits = this.raycaster.intersectObjects(visiblePads, false);
    const firstHit = hits[0];
    if (!firstHit) {
      return null;
    }
    return ALL_ARMS.find((arm) => this.padMeshes[arm] === firstHit.object) ?? null;
  }

  private handleTap(clientX: number, clientY: number): void {
    const hitSide = this.pickAnchorPad(clientX, clientY);
    if (hitSide && this.selectedPiece !== null) {
      this.callbacks.onSelectArm?.(hitSide);
      this.callbacks.onPlayPiece?.(this.selectedPiece, hitSide);
      return;
    }

    if (this.selectedPiece !== null) {
      this.callbacks.onSelectPiece?.(null);
    }
  }
}
