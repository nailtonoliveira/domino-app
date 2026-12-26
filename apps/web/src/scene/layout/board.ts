import { isDouble, parsePiece, type Arm, type BoardView, type PieceId, type PlacedTile } from '@domino/protocol';
import {
  PIECE_GAP,
  PIECE_LENGTH,
  PIECE_WIDTH,
  boardViewToChain,
  layoutChain,
  type ChainPieceTransform,
  type TableBounds,
} from './chain.js';

export type BoardBounds = TableBounds;

export const DEFAULT_BOARD_BOUNDS: BoardBounds = {
  width: 18,
  depth: 12,
  padding: 0.25,
};

export type BoardPlacementSide = Arm | 'center';

/** 2D/Y-rotation placement for a single piece on the multi-arm table. */
export interface BoardPieceTransform extends ChainPieceTransform {
  arm: BoardPlacementSide;
}

/** World anchor point and outward orientation for one arm of the board. */
export interface ArmAnchor {
  arm: Arm;
  x: number;
  z: number;
  rotY: number;
  dirX: number;
  dirZ: number;
  open: boolean;
  locked: boolean;
}

/** Occupied bounding box of all placed pieces on the table. */
export interface BoardOccupiedBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  width: number;
  depth: number;
  centerX: number;
  centerZ: number;
}

/** Output of the pure `layoutBoard` multi-arm layout algorithm. */
export interface BoardLayoutResult {
  pieces: BoardPieceTransform[];
  armAnchors: Record<Arm, ArmAnchor>;
  bounds: BoardOccupiedBounds;
  recommendedZoom: number;
}

interface PlacedBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface ArmCursor {
  arm: Arm;
  dirX: number;
  dirZ: number;
  lastBox: PlacedBox;
  exposedPip: number | null;
}

const ALL_ARMS: readonly Arm[] = ['left', 'right', 'up', 'down'];

const INITIAL_ARM_DIRS: Record<Arm, { dirX: number; dirZ: number }> = {
  left: { dirX: -1, dirZ: 0 },
  right: { dirX: 1, dirZ: 0 },
  up: { dirX: 0, dirZ: -1 },
  down: { dirX: 0, dirZ: 1 },
};

function getDimensions(alongX: boolean, doublePiece: boolean): { width: number; depth: number } {
  if (alongX) {
    return doublePiece
      ? { width: PIECE_WIDTH, depth: PIECE_LENGTH }
      : { width: PIECE_LENGTH, depth: PIECE_WIDTH };
  }
  return doublePiece
    ? { width: PIECE_LENGTH, depth: PIECE_WIDTH }
    : { width: PIECE_WIDTH, depth: PIECE_LENGTH };
}

function toBox(x: number, z: number, width: number, depth: number): PlacedBox {
  return {
    minX: x - width / 2,
    maxX: x + width / 2,
    minZ: z - depth / 2,
    maxZ: z + depth / 2,
  };
}

function boxesOverlap(a: PlacedBox, b: PlacedBox): boolean {
  const eps = 1e-6;
  return (
    a.minX < b.maxX - eps &&
    a.maxX > b.minX + eps &&
    a.minZ < b.maxZ - eps &&
    a.maxZ > b.minZ + eps
  );
}

function overlapsAny(box: PlacedBox, placed: readonly PlacedBox[]): boolean {
  for (const existing of placed) {
    if (boxesOverlap(box, existing)) {
      return true;
    }
  }
  return false;
}

function pointInsideAnyBox(x: number, z: number, placed: readonly PlacedBox[]): boolean {
  const eps = 1e-6;
  for (const box of placed) {
    if (x > box.minX - eps && x < box.maxX + eps && z > box.minZ - eps && z < box.maxZ + eps) {
      return true;
    }
  }
  return false;
}

function insideLimits(box: PlacedBox, limitX: number, limitZ: number): boolean {
  const eps = 1e-6;
  return (
    box.minX >= -limitX - eps &&
    box.maxX <= limitX + eps &&
    box.minZ >= -limitZ - eps &&
    box.maxZ <= limitZ + eps
  );
}

function clampCenter(value: number, halfSpan: number, limit: number): number {
  const minCenter = -limit + halfSpan;
  const maxCenter = limit - halfSpan;
  if (minCenter > maxCenter) {
    return 0;
  }
  return Math.max(minCenter, Math.min(maxCenter, value));
}

function centerExposedPip(center: PlacedTile, arm: Arm): number | null {
  const [a, b] = parsePiece(center.pieceId);
  if (a === b) {
    return a;
  }
  if (arm === 'left') {
    return center.flipped ? b : a;
  }
  if (arm === 'right') {
    return center.flipped ? a : b;
  }
  return null;
}

/**
 * Resolves whether `halfA` faces inward toward the previous piece (`innerIsA`)
 * and returns the next exposed pip on the outer end.
 * Matching `exposedPip` handles both v2 rules-engine semantics and legacy fixtures.
 */
function resolveArmOrientation(
  tile: PlacedTile,
  exposedPip: number | null,
): { innerIsA: boolean; nextExposedPip: number } {
  const [a, b] = parsePiece(tile.pieceId);
  if (a === b) {
    return { innerIsA: true, nextExposedPip: a };
  }
  if (exposedPip !== null && a === exposedPip) {
    return { innerIsA: true, nextExposedPip: b };
  }
  if (exposedPip !== null && b === exposedPip) {
    return { innerIsA: false, nextExposedPip: a };
  }
  const innerIsA = !tile.flipped;
  return { innerIsA, nextExposedPip: innerIsA ? b : a };
}

/**
 * Computes Three.js Y-rotation where local `-Z` is `halfA` and local `+Z` is `halfB`.
 * When `outDir = (outDirX, outDirZ)` points away from center, `base` aligns `+Z` outward.
 */
function computeOutwardRotY(
  outDirX: number,
  outDirZ: number,
  innerIsA: boolean,
  doublePiece: boolean,
): number {
  const base = Math.atan2(outDirX, outDirZ);
  if (doublePiece) {
    return base + Math.PI / 2;
  }
  return innerIsA ? base : base + Math.PI;
}

function computeCenterRotY(flipped: boolean, doublePiece: boolean): number {
  const base = Math.atan2(1, 0);
  if (doublePiece) {
    return base + Math.PI / 2;
  }
  return flipped ? base + Math.PI : base;
}

function computeOccupiedBounds(pieces: readonly BoardPieceTransform[]): BoardOccupiedBounds {
  if (pieces.length === 0) {
    return {
      minX: 0,
      maxX: 0,
      minZ: 0,
      maxZ: 0,
      width: 0,
      depth: 0,
      centerX: 0,
      centerZ: 0,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pieces) {
    minX = Math.min(minX, p.x - p.width / 2);
    maxX = Math.max(maxX, p.x + p.width / 2);
    minZ = Math.min(minZ, p.z - p.depth / 2);
    maxZ = Math.max(maxZ, p.z + p.depth / 2);
  }

  return {
    minX,
    maxX,
    minZ,
    maxZ,
    width: maxX - minX,
    depth: maxZ - minZ,
    centerX: (minX + maxX) * 0.5,
    centerZ: (minZ + maxZ) * 0.5,
  };
}

function computeRecommendedZoom(bounds: BoardOccupiedBounds, tableBounds: TableBounds): number {
  const spanX = Math.max(PIECE_LENGTH * 2, bounds.width + 2.5);
  const spanZ = Math.max(PIECE_LENGTH * 2, bounds.depth + 2.5);
  const fill = Math.max(spanX / tableBounds.width, spanZ / tableBounds.depth);
  return Math.min(1.5, Math.max(0.25, 0.88 / fill));
}

function buildStraightCandidate(
  prevBox: PlacedBox,
  dirX: number,
  dirZ: number,
  width: number,
  depth: number,
): { x: number; z: number; box: PlacedBox } {
  const centerX = (prevBox.minX + prevBox.maxX) * 0.5;
  const centerZ = (prevBox.minZ + prevBox.maxZ) * 0.5;

  const x =
    dirX === 1
      ? prevBox.maxX + PIECE_GAP + width / 2
      : dirX === -1
        ? prevBox.minX - PIECE_GAP - width / 2
        : centerX;

  const z =
    dirZ === 1
      ? prevBox.maxZ + PIECE_GAP + depth / 2
      : dirZ === -1
        ? prevBox.minZ - PIECE_GAP - depth / 2
        : centerZ;

  return { x, z, box: toBox(x, z, width, depth) };
}

function buildCornerCandidate(
  prevBox: PlacedBox,
  oldDirX: number,
  oldDirZ: number,
  newDirX: number,
  newDirZ: number,
  width: number,
  depth: number,
  limitX: number,
  limitZ: number,
): { x: number; z: number; box: PlacedBox } {
  const rawX =
    newDirX === 1
      ? prevBox.maxX + PIECE_GAP + width / 2
      : newDirX === -1
        ? prevBox.minX - PIECE_GAP - width / 2
        : oldDirX === 1
          ? prevBox.maxX - width / 2
          : oldDirX === -1
            ? prevBox.minX + width / 2
            : (prevBox.minX + prevBox.maxX) * 0.5;

  const rawZ =
    newDirZ === 1
      ? prevBox.maxZ + PIECE_GAP + depth / 2
      : newDirZ === -1
        ? prevBox.minZ - PIECE_GAP - depth / 2
        : oldDirZ === 1
          ? prevBox.maxZ - depth / 2
          : oldDirZ === -1
            ? prevBox.minZ + depth / 2
            : (prevBox.minZ + prevBox.maxZ) * 0.5;

  const x = newDirX === 0 ? clampCenter(rawX, width / 2, limitX) : rawX;
  const z = newDirZ === 0 ? clampCenter(rawZ, depth / 2, limitZ) : rawZ;

  return { x, z, box: toBox(x, z, width, depth) };
}

function findNonOverlappingInDirection(
  startX: number,
  startZ: number,
  dirX: number,
  dirZ: number,
  width: number,
  depth: number,
  placedBoxes: readonly PlacedBox[],
  limitX: number | null,
  limitZ: number | null,
): { x: number; z: number; box: PlacedBox } | null {
  let x = startX;
  let z = startZ;

  for (let attempt = 0; attempt < 40; attempt++) {
    const box = toBox(x, z, width, depth);
    if (limitX !== null && limitZ !== null && !insideLimits(box, limitX, limitZ)) {
      return null;
    }
    const blocker = placedBoxes.find((existing) => boxesOverlap(box, existing));
    if (!blocker) {
      return { x, z, box };
    }

    if (dirX === 1) {
      x = blocker.maxX + PIECE_GAP + width / 2;
    } else if (dirX === -1) {
      x = blocker.minX - PIECE_GAP - width / 2;
    } else if (dirZ === 1) {
      z = blocker.maxZ + PIECE_GAP + depth / 2;
    } else {
      z = blocker.minZ - PIECE_GAP - depth / 2;
    }
  }

  return null;
}

function placeArmTile(
  cursor: ArmCursor,
  tile: PlacedTile,
  limitX: number,
  limitZ: number,
  placedBoxes: PlacedBox[],
): BoardPieceTransform {
  const doublePiece = isDouble(tile.pieceId);
  const { innerIsA, nextExposedPip } = resolveArmOrientation(tile, cursor.exposedPip);

  const tryPlace = (
    dirX: number,
    dirZ: number,
    enforceLimits: boolean,
  ): { x: number; z: number; box: PlacedBox; width: number; depth: number } | null => {
    const { width, depth } = getDimensions(dirX !== 0, doublePiece);
    const isTurn = dirX !== cursor.dirX || dirZ !== cursor.dirZ;

    if (!isTurn) {
      const straight = buildStraightCandidate(cursor.lastBox, dirX, dirZ, width, depth);
      if (
        (!enforceLimits || insideLimits(straight.box, limitX, limitZ)) &&
        !overlapsAny(straight.box, placedBoxes)
      ) {
        return { ...straight, width, depth };
      }
      return null;
    }

    const corner = buildCornerCandidate(
      cursor.lastBox,
      cursor.dirX,
      cursor.dirZ,
      dirX,
      dirZ,
      width,
      depth,
      enforceLimits ? limitX : Infinity,
      enforceLimits ? limitZ : Infinity,
    );

    const resolved = findNonOverlappingInDirection(
      corner.x,
      corner.z,
      dirX,
      dirZ,
      width,
      depth,
      placedBoxes,
      enforceLimits ? limitX : null,
      enforceLimits ? limitZ : null,
    );
    if (!resolved) {
      return null;
    }
    return { ...resolved, width, depth };
  };

  // CW turn (-dirZ, dirX) keeps each arm spiraling within its own quadrant.
  const cwX = -cursor.dirZ;
  const cwZ = cursor.dirX;
  const ccwX = cursor.dirZ;
  const ccwZ = -cursor.dirX;

  const candidateDirs: Array<[number, number, boolean]> = [
    [cursor.dirX, cursor.dirZ, true],
    [cwX, cwZ, true],
    [ccwX, ccwZ, true],
    [cwX, cwZ, false],
    [cursor.dirX, cursor.dirZ, false],
    [ccwX, ccwZ, false],
  ];

  let chosenDirX = cursor.dirX;
  let chosenDirZ = cursor.dirZ;
  let placed: { x: number; z: number; box: PlacedBox; width: number; depth: number } | null = null;

  for (const [dirX, dirZ, enforceLimits] of candidateDirs) {
    const attempt = tryPlace(dirX, dirZ, enforceLimits);
    if (attempt) {
      chosenDirX = dirX;
      chosenDirZ = dirZ;
      placed = attempt;
      break;
    }
  }

  if (!placed) {
    const { width, depth } = getDimensions(cursor.dirX !== 0, doublePiece);
    const straight = buildStraightCandidate(cursor.lastBox, cursor.dirX, cursor.dirZ, width, depth);
    const cleared = findNonOverlappingInDirection(
      straight.x,
      straight.z,
      cursor.dirX,
      cursor.dirZ,
      width,
      depth,
      placedBoxes,
      null,
      null,
    );
    placed = cleared ? { ...cleared, width, depth } : { ...straight, width, depth };
  }

  cursor.dirX = chosenDirX;
  cursor.dirZ = chosenDirZ;
  cursor.lastBox = placed.box;
  cursor.exposedPip = nextExposedPip;
  placedBoxes.push(placed.box);

  return {
    pieceId: tile.pieceId,
    arm: cursor.arm,
    x: placed.x,
    z: placed.z,
    rotY: computeOutwardRotY(chosenDirX, chosenDirZ, innerIsA, doublePiece),
    flipped: tile.flipped,
    isDouble: doublePiece,
    width: placed.width,
    depth: placed.depth,
  };
}

function buildArmAnchor(
  arm: Arm,
  lastBox: PlacedBox,
  dirX: number,
  dirZ: number,
  placedBoxes: readonly PlacedBox[],
  board: BoardView,
): ArmAnchor {
  const offset = PIECE_GAP + PIECE_WIDTH / 2;
  const centerX = (lastBox.minX + lastBox.maxX) * 0.5;
  const centerZ = (lastBox.minZ + lastBox.maxZ) * 0.5;

  let x =
    dirX === 1
      ? lastBox.maxX + offset
      : dirX === -1
        ? lastBox.minX - offset
        : centerX;
  let z =
    dirZ === 1
      ? lastBox.maxZ + offset
      : dirZ === -1
        ? lastBox.minZ - offset
        : centerZ;

  for (let step = 0; step < 12; step++) {
    if (!pointInsideAnyBox(x, z, placedBoxes)) {
      break;
    }
    x += dirX * (PIECE_WIDTH / 2 + PIECE_GAP);
    z += dirZ * (PIECE_WIDTH / 2 + PIECE_GAP);
  }

  const open = board.openEnds.some((end) => end.arm === arm);
  const locked = board.lockedArms.includes(arm);

  return {
    arm,
    x,
    z,
    rotY: Math.atan2(dirX, dirZ),
    dirX,
    dirZ,
    open,
    locked,
  };
}

function layoutTwoArmBoard(board: BoardView, tableBounds: TableBounds): BoardLayoutResult {
  const chainResult = layoutChain(boardViewToChain(board), tableBounds);
  const leftCount = board.arms.left.length;

  // Map chain transforms back to arm labels and align pip orientation cleanly.
  const pieces: BoardPieceTransform[] = [];
  const placedBoxes: PlacedBox[] = [];

  const centerIdx = leftCount;
  const centerTransform = chainResult.pieces[centerIdx];
  const centerTile = board.center!;

  const leftTransforms = chainResult.pieces.slice(0, centerIdx);
  const rightTransforms = chainResult.pieces.slice(centerIdx + 1);

  const orientedLeft: BoardPieceTransform[] = new Array<BoardPieceTransform>(leftTransforms.length);
  let leftExposed = centerExposedPip(centerTile, 'left');
  for (let i = leftTransforms.length - 1; i >= 0; i--) {
    const t = leftTransforms[i]!;
    const { innerIsA, nextExposedPip } = resolveArmOrientation(
      { pieceId: t.pieceId, flipped: t.flipped },
      leftExposed,
    );
    leftExposed = nextExposedPip;
    const prevX = i === leftTransforms.length - 1 ? centerTransform!.x : leftTransforms[i + 1]!.x;
    const prevZ = i === leftTransforms.length - 1 ? centerTransform!.z : leftTransforms[i + 1]!.z;
    const dx = t.x - prevX;
    const dz = t.z - prevZ;
    const outDirX = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) || -1 : 0;
    const outDirZ = Math.abs(dz) > Math.abs(dx) ? Math.sign(dz) || -1 : 0;
    orientedLeft[i] = {
      ...t,
      arm: 'left',
      rotY: computeOutwardRotY(outDirX, outDirZ, innerIsA, t.isDouble),
    };
  }

  const orientedRight: BoardPieceTransform[] = [];
  let rightExposed = centerExposedPip(centerTile, 'right');
  for (let i = 0; i < rightTransforms.length; i++) {
    const t = rightTransforms[i]!;
    const { innerIsA, nextExposedPip } = resolveArmOrientation(
      { pieceId: t.pieceId, flipped: t.flipped },
      rightExposed,
    );
    rightExposed = nextExposedPip;
    const prevX = i === 0 ? centerTransform!.x : rightTransforms[i - 1]!.x;
    const prevZ = i === 0 ? centerTransform!.z : rightTransforms[i - 1]!.z;
    const dx = t.x - prevX;
    const dz = t.z - prevZ;
    const outDirX = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) || 1 : 0;
    const outDirZ = Math.abs(dz) > Math.abs(dx) ? Math.sign(dz) || 1 : 0;
    orientedRight.push({
      ...t,
      arm: 'right',
      rotY: computeOutwardRotY(outDirX, outDirZ, innerIsA, t.isDouble),
    });
  }

  pieces.push(...orientedLeft);
  if (centerTransform) {
    pieces.push({ ...centerTransform, arm: 'center' });
  }
  pieces.push(...orientedRight);

  for (const p of pieces) {
    placedBoxes.push(toBox(p.x, p.z, p.width, p.depth));
  }

  const centerBox = centerTransform
    ? toBox(centerTransform.x, centerTransform.z, centerTransform.width, centerTransform.depth)
    : toBox(0, 0, PIECE_LENGTH, PIECE_WIDTH);

  const lastLeftBox = orientedLeft[0]
    ? toBox(orientedLeft[0].x, orientedLeft[0].z, orientedLeft[0].width, orientedLeft[0].depth)
    : centerBox;
  const lastRight = orientedRight[orientedRight.length - 1];
  const lastRightBox = lastRight
    ? toBox(lastRight.x, lastRight.z, lastRight.width, lastRight.depth)
    : centerBox;

  const leftDirX =
    orientedLeft.length > 0
      ? Math.sign(chainResult.leftAnchor.x - (lastLeftBox.minX + lastLeftBox.maxX) * 0.5) || -1
      : -1;
  const rightDirX =
    orientedRight.length > 0
      ? Math.sign(chainResult.rightAnchor.x - (lastRightBox.minX + lastRightBox.maxX) * 0.5) || 1
      : 1;

  const upAnchor = buildArmAnchor('up', centerBox, 0, -1, placedBoxes, board);
  const downAnchor = buildArmAnchor('down', centerBox, 0, 1, placedBoxes, board);

  const occupied = computeOccupiedBounds(pieces);
  const recommendedZoom = Math.min(
    chainResult.recommendedZoom,
    computeRecommendedZoom(occupied, tableBounds),
  );

  return {
    pieces,
    armAnchors: {
      left: {
        arm: 'left',
        x: chainResult.leftAnchor.x,
        z: chainResult.leftAnchor.z,
        rotY: Math.atan2(leftDirX, 0),
        dirX: leftDirX,
        dirZ: 0,
        open: board.openEnds.some((end) => end.arm === 'left'),
        locked: board.lockedArms.includes('left'),
      },
      right: {
        arm: 'right',
        x: chainResult.rightAnchor.x,
        z: chainResult.rightAnchor.z,
        rotY: Math.atan2(rightDirX, 0),
        dirX: rightDirX,
        dirZ: 0,
        open: board.openEnds.some((end) => end.arm === 'right'),
        locked: board.lockedArms.includes('right'),
      },
      up: upAnchor,
      down: downAnchor,
    },
    bounds: occupied,
    recommendedZoom,
  };
}

/**
 * Pure, deterministic multi-arm domino board layout algorithm.
 *
 * Places `board.center` at `(0, 0)` and grows `left` (`-X`), `right` (`+X`),
 * `up` (`-Z`), and `down` (`+Z`) with perpendicular doubles and collision-free
 * 90-degree bends inside `bounds`. Tables with empty `up`/`down` arms preserve
 * horizontal snake compatibility with `layoutChain`.
 */
export function layoutBoard(
  board: BoardView,
  bounds: BoardBounds = DEFAULT_BOARD_BOUNDS,
): BoardLayoutResult {
  if (!board.center) {
    return {
      pieces: [],
      armAnchors: {
        left: {
          arm: 'left',
          x: 0,
          z: 0,
          rotY: Math.atan2(-1, 0),
          dirX: -1,
          dirZ: 0,
          open: true,
          locked: false,
        },
        right: {
          arm: 'right',
          x: PIECE_WIDTH / 2 + PIECE_GAP,
          z: 0,
          rotY: Math.atan2(1, 0),
          dirX: 1,
          dirZ: 0,
          open: false,
          locked: false,
        },
        up: {
          arm: 'up',
          x: 0,
          z: -(PIECE_WIDTH / 2 + PIECE_GAP),
          rotY: Math.atan2(0, -1),
          dirX: 0,
          dirZ: -1,
          open: false,
          locked: false,
        },
        down: {
          arm: 'down',
          x: 0,
          z: PIECE_WIDTH / 2 + PIECE_GAP,
          rotY: Math.atan2(0, 1),
          dirX: 0,
          dirZ: 1,
          open: false,
          locked: false,
        },
      },
      bounds: {
        minX: 0,
        maxX: 0,
        minZ: 0,
        maxZ: 0,
        width: 0,
        depth: 0,
        centerX: 0,
        centerZ: 0,
      },
      recommendedZoom: 1,
    };
  }

  // Preserve exact horizontal snake compatibility when lateral arms are unused.
  if (board.arms.up.length === 0 && board.arms.down.length === 0) {
    return layoutTwoArmBoard(board, bounds);
  }

  const padding = bounds.padding ?? 0.25;
  const limitX = Math.max(PIECE_LENGTH, bounds.width / 2 - padding);
  const limitZ = Math.max(PIECE_LENGTH, bounds.depth / 2 - padding);

  const centerIsDouble = isDouble(board.center.pieceId);
  const centerDims = getDimensions(true, centerIsDouble);
  const centerTransform: BoardPieceTransform = {
    pieceId: board.center.pieceId,
    arm: 'center',
    x: 0,
    z: 0,
    rotY: computeCenterRotY(board.center.flipped, centerIsDouble),
    flipped: board.center.flipped,
    isDouble: centerIsDouble,
    width: centerDims.width,
    depth: centerDims.depth,
  };
  const centerBox = toBox(0, 0, centerDims.width, centerDims.depth);

  const placedBoxes: PlacedBox[] = [centerBox];
  const pieces: BoardPieceTransform[] = [centerTransform];

  const cursors: Record<Arm, ArmCursor> = {
    left: {
      arm: 'left',
      ...INITIAL_ARM_DIRS.left,
      lastBox: centerBox,
      exposedPip: centerExposedPip(board.center, 'left'),
    },
    right: {
      arm: 'right',
      ...INITIAL_ARM_DIRS.right,
      lastBox: centerBox,
      exposedPip: centerExposedPip(board.center, 'right'),
    },
    up: {
      arm: 'up',
      ...INITIAL_ARM_DIRS.up,
      lastBox: centerBox,
      exposedPip: centerExposedPip(board.center, 'up'),
    },
    down: {
      arm: 'down',
      ...INITIAL_ARM_DIRS.down,
      lastBox: centerBox,
      exposedPip: centerExposedPip(board.center, 'down'),
    },
  };

  const maxArmLen = Math.max(
    board.arms.left.length,
    board.arms.right.length,
    board.arms.up.length,
    board.arms.down.length,
  );

  // Interleave step-by-step so every arm's inner stem near center is placed before outer wraps.
  for (let step = 0; step < maxArmLen; step++) {
    for (const arm of ALL_ARMS) {
      const tile = board.arms[arm][step];
      if (!tile) {
        continue;
      }
      pieces.push(placeArmTile(cursors[arm], tile, limitX, limitZ, placedBoxes));
    }
  }

  const armAnchors: Record<Arm, ArmAnchor> = {
    left: buildArmAnchor('left', cursors.left.lastBox, cursors.left.dirX, cursors.left.dirZ, placedBoxes, board),
    right: buildArmAnchor('right', cursors.right.lastBox, cursors.right.dirX, cursors.right.dirZ, placedBoxes, board),
    up: buildArmAnchor('up', cursors.up.lastBox, cursors.up.dirX, cursors.up.dirZ, placedBoxes, board),
    down: buildArmAnchor('down', cursors.down.lastBox, cursors.down.dirX, cursors.down.dirZ, placedBoxes, board),
  };

  const occupied = computeOccupiedBounds(pieces);
  const recommendedZoom = computeRecommendedZoom(occupied, bounds);

  return {
    pieces,
    armAnchors,
    bounds: occupied,
    recommendedZoom,
  };
}

export type { PieceId };
