import { isDouble, type BoardView, type PieceId, type PlacedTile } from '@domino/protocol';

export interface PlacedPiece extends PlacedTile {
  side: 'start' | 'left' | 'right';
}

/** Converts a v2 `BoardView` (`center` + `arms`) into a linear chain for 2-arm layout. */
export function boardViewToChain(board: BoardView): PlacedPiece[] {
  if (!board.center) {
    return [];
  }
  const leftPieces: PlacedPiece[] = [...board.arms.left]
    .reverse()
    .map((tile) => ({ ...tile, side: 'left' as const }));
  const rightPieces: PlacedPiece[] = board.arms.right.map((tile) => ({
    ...tile,
    side: 'right' as const,
  }));
  return [...leftPieces, { ...board.center, side: 'start' as const }, ...rightPieces];
}

export const PIECE_WIDTH = 1;
export const PIECE_LENGTH = 2;
export const PIECE_GAP = 0.06;

/** Playable surface dimensions centered around `(0, 0)`. */
export interface TableBounds {
  width: number;
  depth: number;
  padding?: number;
}

/** 2D/Y-rotation placement for a single piece on the table. */
export interface ChainPieceTransform {
  pieceId: PieceId;
  x: number;
  z: number;
  rotY: number;
  flipped: boolean;
  isDouble: boolean;
  width: number;
  depth: number;
}

/** World anchor point for an open end of the chain. */
export interface ChainAnchor {
  x: number;
  z: number;
}

/** Bounding box of all placed pieces on the table. */
export interface ChainBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Output of the pure `layoutChain` algorithm. */
export interface ChainLayoutResult {
  pieces: ChainPieceTransform[];
  leftAnchor: ChainAnchor;
  rightAnchor: ChainAnchor;
  bounds: ChainBounds;
  recommendedZoom: number;
}

interface PlacedBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface ArmResult {
  transforms: ChainPieceTransform[];
  anchor: ChainAnchor;
}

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

function computeRotY(
  chainDirX: number,
  chainDirZ: number,
  flipped: boolean,
  doublePiece: boolean,
): number {
  const base = Math.atan2(chainDirX, chainDirZ);
  if (doublePiece) {
    return base + Math.PI / 2;
  }
  return flipped ? base + Math.PI : base;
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

function findStartIndex(chain: readonly PlacedPiece[]): number {
  const explicit = chain.findIndex((p) => p.side === 'start');
  return explicit >= 0 ? explicit : 0;
}

function walkArm(
  armPieces: readonly PlacedPiece[],
  armSign: 1 | -1,
  startBox: PlacedBox,
  limitX: number,
  limitZ: number,
): ArmResult {
  // armSign = +1 -> right arm (starts +X, bends +Z)
  // armSign = -1 -> left arm (starts -X, bends -Z)
  let dirX: 1 | -1 = armSign;
  const turnDirZ: 1 | -1 = armSign;

  let cursorEdgeX = armSign === 1 ? startBox.maxX : startBox.minX;
  let rowZ = 0;
  let rowMinZ = startBox.minZ;
  let rowMaxZ = startBox.maxZ;
  let lastBox: PlacedBox = startBox;

  const placedBoxes: PlacedBox[] = [startBox];
  const transforms: ChainPieceTransform[] = [];

  for (const piece of armPieces) {
    const doublePiece = isDouble(piece.pieceId);
    const { width: hw, depth: hd } = getDimensions(true, doublePiece);

    const candidateX = cursorEdgeX + dirX * (PIECE_GAP + hw / 2);
    const fitsHorizontal =
      dirX === 1 ? candidateX + hw / 2 <= limitX : candidateX - hw / 2 >= -limitX;

    if (fitsHorizontal) {
      const box = toBox(candidateX, rowZ, hw, hd);
      const chainDirX = armSign === 1 ? dirX : -dirX;
      const rotY = computeRotY(chainDirX, 0, piece.flipped, doublePiece);

      transforms.push({
        pieceId: piece.pieceId,
        x: candidateX,
        z: rowZ,
        rotY,
        flipped: piece.flipped,
        isDouble: doublePiece,
        width: hw,
        depth: hd,
      });
      placedBoxes.push(box);
      lastBox = box;
      cursorEdgeX = candidateX + dirX * (hw / 2);
      rowMinZ = Math.min(rowMinZ, box.minZ);
      rowMaxZ = Math.max(rowMaxZ, box.maxZ);
      continue;
    }

    // Approach table edge -> bend 90 deg toward turnDirZ, then reverse dirX for the next row.
    const { width: vw, depth: vd } = getDimensions(false, doublePiece);
    const cornerX = cursorEdgeX - dirX * (vw / 2);
    const clampedCornerX = Math.max(-limitX + vw / 2, Math.min(limitX - vw / 2, cornerX));

    let cornerZ =
      turnDirZ === 1
        ? rowMaxZ + PIECE_GAP + vd / 2
        : rowMinZ - PIECE_GAP - vd / 2;

    // Keep within vertical limit if possible.
    if (turnDirZ === 1 && cornerZ + vd / 2 > limitZ) {
      cornerZ = limitZ - vd / 2;
    } else if (turnDirZ === -1 && cornerZ - vd / 2 < -limitZ) {
      cornerZ = -limitZ + vd / 2;
    }

    let cornerBox = toBox(clampedCornerX, cornerZ, vw, vd);
    if (overlapsAny(cornerBox, placedBoxes)) {
      // Fallback step strictly past previous row without exceeding limits if possible.
      cornerZ =
        turnDirZ === 1
          ? rowMaxZ + PIECE_GAP + vd / 2
          : rowMinZ - PIECE_GAP - vd / 2;
      cornerBox = toBox(clampedCornerX, cornerZ, vw, vd);
    }

    const chainDirZ = armSign === 1 ? turnDirZ : -turnDirZ;
    const rotY = computeRotY(0, chainDirZ, piece.flipped, doublePiece);

    transforms.push({
      pieceId: piece.pieceId,
      x: clampedCornerX,
      z: cornerZ,
      rotY,
      flipped: piece.flipped,
      isDouble: doublePiece,
      width: vw,
      depth: vd,
    });
    placedBoxes.push(cornerBox);
    lastBox = cornerBox;

    // Reverse horizontal travel direction on the new row aligned near the corner's far Z edge.
    const nextDirX: 1 | -1 = dirX === 1 ? -1 : 1;
    const minSafeRowZ =
      turnDirZ === 1
        ? rowMaxZ + PIECE_GAP + PIECE_LENGTH / 2
        : rowMinZ - PIECE_GAP - PIECE_LENGTH / 2;

    const alignedRowZ =
      turnDirZ === 1
        ? Math.max(cornerBox.maxZ - PIECE_WIDTH / 2, minSafeRowZ)
        : Math.min(cornerBox.minZ + PIECE_WIDTH / 2, minSafeRowZ);

    const cappedRowZ =
      turnDirZ === 1
        ? Math.min(alignedRowZ, limitZ - PIECE_WIDTH / 2)
        : Math.max(alignedRowZ, -limitZ + PIECE_WIDTH / 2);

    dirX = nextDirX;
    rowZ = cappedRowZ;
    cursorEdgeX = dirX === 1 ? cornerBox.maxX : cornerBox.minX;
    rowMinZ = Math.min(cornerBox.minZ, rowZ - PIECE_WIDTH / 2);
    rowMaxZ = Math.max(cornerBox.maxZ, rowZ + PIECE_WIDTH / 2);
  }

  const anchorOffset = PIECE_GAP + PIECE_WIDTH / 2;
  const lastTransform = transforms[transforms.length - 1];
  let anchor: ChainAnchor;
  if (!lastTransform) {
    anchor = {
      x: armSign === 1 ? startBox.maxX + anchorOffset : startBox.minX - anchorOffset,
      z: 0,
    };
  } else {
    // Check whether the last placed piece was a corner piece (aligned vertically) or horizontal.
    const wasCornerPiece = lastBox.maxZ - lastBox.minZ > PIECE_WIDTH + 0.01 && !lastTransform.isDouble;
    if (wasCornerPiece && armPieces.length > 0) {
      anchor = {
        x: (dirX === 1 ? lastBox.maxX + anchorOffset : lastBox.minX - anchorOffset),
        z: rowZ,
      };
    } else {
      anchor = {
        x: dirX === 1 ? lastBox.maxX + anchorOffset : lastBox.minX - anchorOffset,
        z: (lastBox.minZ + lastBox.maxZ) * 0.5,
      };
    }
  }

  return { transforms, anchor };
}

/**
 * Pure, deterministic domino chain layout algorithm.
 *
 * Places the `'start'` piece at `(0, 0)` and walks the left and right arms
 * independently so appending to one end never moves pieces on the other end.
 * Bends cleanly inside `tableBounds` without piece bounding-box overlaps.
 */
export function layoutChain(
  chain: readonly PlacedPiece[],
  tableBounds: TableBounds,
): ChainLayoutResult {
  if (chain.length === 0) {
    return {
      pieces: [],
      leftAnchor: { x: -(PIECE_WIDTH / 2 + PIECE_GAP), z: 0 },
      rightAnchor: { x: PIECE_WIDTH / 2 + PIECE_GAP, z: 0 },
      bounds: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 },
      recommendedZoom: 1,
    };
  }

  const padding = tableBounds.padding ?? 0.25;
  const limitX = Math.max(PIECE_LENGTH, tableBounds.width / 2 - padding);
  const limitZ = Math.max(PIECE_LENGTH, tableBounds.depth / 2 - padding);

  const startIdx = findStartIndex(chain);
  const startPlaced = chain[startIdx]!;
  const startIsDouble = isDouble(startPlaced.pieceId);
  const startDims = getDimensions(true, startIsDouble);
  const startRotY = computeRotY(1, 0, startPlaced.flipped, startIsDouble);

  const startTransform: ChainPieceTransform = {
    pieceId: startPlaced.pieceId,
    x: 0,
    z: 0,
    rotY: startRotY,
    flipped: startPlaced.flipped,
    isDouble: startIsDouble,
    width: startDims.width,
    depth: startDims.depth,
  };
  const startBox = toBox(0, 0, startDims.width, startDims.depth);

  // Left arm grows outward from startIdx - 1 down to 0.
  const leftOutwardOrder: PlacedPiece[] = [];
  for (let i = startIdx - 1; i >= 0; i--) {
    leftOutwardOrder.push(chain[i]!);
  }
  const leftResult = walkArm(leftOutwardOrder, -1, startBox, limitX, limitZ);

  // Right arm grows outward from startIdx + 1 up to chain.length - 1.
  const rightOutwardOrder = chain.slice(startIdx + 1);
  const rightResult = walkArm(rightOutwardOrder, 1, startBox, limitX, limitZ);

  // Reassemble in exact `chain` order (`chain[0]` .. `chain[chain.length - 1]`).
  const pieces: ChainPieceTransform[] = [
    ...leftResult.transforms.reverse(),
    startTransform,
    ...rightResult.transforms,
  ];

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

  const spanX = Math.max(PIECE_LENGTH * 2, maxX - minX + 2.5);
  const spanZ = Math.max(PIECE_LENGTH * 2, maxZ - minZ + 2.5);
  const fill = Math.max(spanX / tableBounds.width, spanZ / tableBounds.depth);
  const recommendedZoom = Math.min(1.5, Math.max(0.4, 0.88 / fill));

  return {
    pieces,
    leftAnchor: leftResult.anchor,
    rightAnchor: rightResult.anchor,
    bounds: { minX, maxX, minZ, maxZ },
    recommendedZoom,
  };
}
