import { ALL_PIECES, parsePiece, type Arm, type BoardView, type PieceId } from '@domino/protocol';
import { describe, expect, it } from 'vitest';
import { createBuchoFourArmsBoardFixture } from '../../net/mock/fixtures';
import {
  DEFAULT_BOARD_BOUNDS,
  layoutBoard,
  type BoardBounds,
  type BoardPieceTransform,
} from './board.js';
import {
  PIECE_LENGTH,
  PIECE_WIDTH,
  boardViewToChain,
  layoutChain,
} from './chain.js';

function assertNoOverlap(pieces: readonly BoardPieceTransform[]): void {
  const eps = 1e-5;
  for (let i = 0; i < pieces.length; i++) {
    const a = pieces[i]!;
    const aMinX = a.x - a.width / 2;
    const aMaxX = a.x + a.width / 2;
    const aMinZ = a.z - a.depth / 2;
    const aMaxZ = a.z + a.depth / 2;

    for (let j = i + 1; j < pieces.length; j++) {
      const b = pieces[j]!;
      const bMinX = b.x - b.width / 2;
      const bMaxX = b.x + b.width / 2;
      const bMinZ = b.z - b.depth / 2;
      const bMaxZ = b.z + b.depth / 2;

      const overlapX = aMinX < bMaxX - eps && aMaxX > bMinX + eps;
      const overlapZ = aMinZ < bMaxZ - eps && aMaxZ > bMinZ + eps;

      expect(
        overlapX && overlapZ,
        `Piece ${i} (${a.arm}:${a.pieceId}) overlaps ${j} (${b.arm}:${b.pieceId})`,
      ).toBe(false);
    }
  }
}

function assertInsideBounds(pieces: readonly BoardPieceTransform[], bounds: BoardBounds): void {
  const halfW = bounds.width / 2;
  const halfD = bounds.depth / 2;
  for (const p of pieces) {
    expect(p.x - p.width / 2).toBeGreaterThanOrEqual(-halfW - 1e-5);
    expect(p.x + p.width / 2).toBeLessThanOrEqual(halfW + 1e-5);
    expect(p.z - p.depth / 2).toBeGreaterThanOrEqual(-halfD - 1e-5);
    expect(p.z + p.depth / 2).toBeLessThanOrEqual(halfD + 1e-5);
  }
}

function assertAnchorsOutsidePieces(
  pieces: readonly BoardPieceTransform[],
  anchors: Array<{ x: number; z: number }>,
): void {
  for (const anchor of anchors) {
    const hitsPiece = pieces.some(
      (p) =>
        anchor.x > p.x - p.width / 2 + 1e-5 &&
        anchor.x < p.x + p.width / 2 - 1e-5 &&
        anchor.z > p.z - p.depth / 2 + 1e-5 &&
        anchor.z < p.z + p.depth / 2 - 1e-5,
    );
    expect(hitsPiece).toBe(false);
  }
}

/**
 * Returns the world direction `(dx, dz)` of `halfA` and `halfB` from a piece center,
 * matching `DominoPieceFactory` where local `-Z` is `halfA` and local `+Z` is `halfB`.
 */
function halfDirections(rotY: number): {
  aDirX: number;
  aDirZ: number;
  bDirX: number;
  bDirZ: number;
} {
  const sin = Math.sin(rotY);
  const cos = Math.cos(rotY);
  return {
    aDirX: -sin,
    aDirZ: -cos,
    bDirX: sin,
    bDirZ: cos,
  };
}

function buildValidArmFromSequence(startPip: number, sequence: readonly PieceId[]): {
  tiles: Array<{ pieceId: PieceId; flipped: boolean }>;
  endPip: number;
} {
  let pip = startPip;
  const tiles = sequence.map((pieceId) => {
    const [a, b] = parsePiece(pieceId);
    if (a !== pip && b !== pip) {
      throw new Error(`Invalid test sequence: ${pieceId} does not match ${pip}`);
    }
    const flipped = a !== pip;
    pip = flipped ? a : b;
    return { pieceId, flipped };
  });
  return { tiles, endPip: pip };
}

function buildValidFourArmBoard(skewed = false): BoardView {
  const sequences: Record<Arm, PieceId[]> = skewed
    ? {
        left: [
          '0-6', '0-0', '0-1', '1-1', '1-2', '2-3', '3-4', '4-5', '5-6',
          '4-6', '4-4', '1-4', '1-5', '5-5', '2-5',
        ],
        right: ['1-6', '1-3', '3-3', '3-5', '0-5', '0-2', '2-2', '2-4'],
        up: ['2-6'],
        down: ['3-6', '0-3', '0-4'],
      }
    : {
        left: ['0-6', '0-0', '0-1', '1-1', '1-2', '2-3', '3-4', '4-5', '5-6'],
        right: ['1-6', '1-3', '3-5', '0-5', '0-2', '2-2', '2-4'],
        up: ['2-6', '2-5', '5-5', '1-5', '1-4', '4-4'],
        down: ['3-6', '3-3', '0-3', '0-4', '4-6'],
      };

  const builtLeft = buildValidArmFromSequence(6, sequences.left);
  const builtRight = buildValidArmFromSequence(6, sequences.right);
  const builtUp = buildValidArmFromSequence(6, sequences.up);
  const builtDown = buildValidArmFromSequence(6, sequences.down);

  const allIds = [
    '6-6',
    ...sequences.left,
    ...sequences.right,
    ...sequences.up,
    ...sequences.down,
  ];
  expect(new Set(allIds).size).toBe(ALL_PIECES.length);

  return {
    center: { pieceId: '6-6', flipped: false },
    spinner: true,
    arms: {
      left: builtLeft.tiles,
      right: builtRight.tiles,
      up: builtUp.tiles,
      down: builtDown.tiles,
    },
    openEnds: [
      { arm: 'left', value: builtLeft.endPip, double: false },
      { arm: 'right', value: builtRight.endPip, double: false },
      { arm: 'up', value: builtUp.endPip, double: true },
      { arm: 'down', value: builtDown.endPip, double: false },
    ],
    endsSum: 10,
    lockedArms: [],
  };
}

function buildValidTwoArmBoard(targetCount: number): BoardView {
  const leftSeq: PieceId[] = [
    '0-6', '0-0', '0-1', '1-1', '1-2', '2-2', '2-3', '3-3', '3-4', '4-4', '4-5', '5-5', '5-6',
  ];
  const rightSeq: PieceId[] = [
    '1-6', '1-3', '3-5', '0-5', '0-2', '2-4', '4-6', '2-6', '2-5', '1-5', '1-4', '0-4', '0-3', '3-6',
  ];

  const remaining = Math.max(0, targetCount - 1);
  const leftCount = Math.min(leftSeq.length, Math.floor(remaining / 2));
  const rightCount = Math.min(rightSeq.length, remaining - leftCount);

  const builtLeft = buildValidArmFromSequence(6, leftSeq.slice(0, leftCount));
  const builtRight = buildValidArmFromSequence(6, rightSeq.slice(0, rightCount));

  return {
    center: { pieceId: '6-6', flipped: false },
    spinner: false,
    arms: {
      left: builtLeft.tiles,
      right: builtRight.tiles,
      up: [],
      down: [],
    },
    openEnds: [
      { arm: 'left', value: builtLeft.endPip, double: false },
      { arm: 'right', value: builtRight.endPip, double: false },
    ],
    endsSum: builtLeft.endPip + builtRight.endPip,
    lockedArms: [],
  };
}

describe('layoutBoard', () => {
  it('returns empty pieces, zeroed bounds, and a central anchor for an empty board', () => {
    const emptyBoard: BoardView = {
      center: null,
      spinner: false,
      arms: { left: [], right: [], up: [], down: [] },
      openEnds: [],
      endsSum: null,
      lockedArms: [],
    };

    const result = layoutBoard(emptyBoard, DEFAULT_BOARD_BOUNDS);
    expect(result.pieces).toEqual([]);
    expect(result.bounds).toEqual({
      minX: 0,
      maxX: 0,
      minZ: 0,
      maxZ: 0,
      width: 0,
      depth: 0,
      centerX: 0,
      centerZ: 0,
    });
    expect(result.recommendedZoom).toBe(1);
    expect(result.armAnchors.left).toMatchObject({ x: 0, z: 0, open: true, locked: false });
    expect(result.armAnchors.right.x).toBeGreaterThan(0);
    expect(result.armAnchors.up.z).toBeLessThan(0);
    expect(result.armAnchors.down.z).toBeGreaterThan(0);
  });

  it('lays out MockServer bucho 4-arm fixture with perpendicular center double, correct pip orientation, and zero overlap', () => {
    const buchoBoard = createBuchoFourArmsBoardFixture();
    const result = layoutBoard(buchoBoard, DEFAULT_BOARD_BOUNDS);

    expect(result.pieces).toHaveLength(5);
    assertNoOverlap(result.pieces);
    assertInsideBounds(result.pieces, DEFAULT_BOARD_BOUNDS);

    const byArm = new Map(result.pieces.map((p) => [p.arm, p]));
    const center = byArm.get('center')!;
    const left = byArm.get('left')!;
    const right = byArm.get('right')!;
    const up = byArm.get('up')!;
    const down = byArm.get('down')!;

    // Center 6-6 is perpendicular to the horizontal axis.
    expect(center).toMatchObject({
      pieceId: '6-6',
      x: 0,
      z: 0,
      isDouble: true,
      width: PIECE_WIDTH,
      depth: PIECE_LENGTH,
    });

    // Arms grow in -X (left), +X (right), -Z (up), +Z (down).
    expect(left.x).toBeLessThan(0);
    expect(left.z).toBeCloseTo(0);
    expect(right.x).toBeGreaterThan(0);
    expect(right.z).toBeCloseTo(0);
    expect(up.x).toBeCloseTo(0);
    expect(up.z).toBeLessThan(0);
    expect(down.x).toBeCloseTo(0);
    expect(down.z).toBeGreaterThan(0);

    // Verify pip halves: connecting pip (6) points inward toward center (0, 0),
    // and open pip points outward away from center.
    // left: 3-6 -> b=6 points +X (inward), a=3 points -X (outward)
    const leftDirs = halfDirections(left.rotY);
    expect(leftDirs.bDirX).toBeGreaterThan(0.9);
    expect(leftDirs.aDirX).toBeLessThan(-0.9);

    // right: 5-6 -> b=6 points -X (inward), a=5 points +X (outward)
    const rightDirs = halfDirections(right.rotY);
    expect(rightDirs.bDirX).toBeLessThan(-0.9);
    expect(rightDirs.aDirX).toBeGreaterThan(0.9);

    // up: 2-6 -> b=6 points +Z (inward), a=2 points -Z (outward)
    const upDirs = halfDirections(up.rotY);
    expect(upDirs.bDirZ).toBeGreaterThan(0.9);
    expect(upDirs.aDirZ).toBeLessThan(-0.9);

    // down: 0-6 -> b=6 points -Z (inward), a=0 points +Z (outward)
    const downDirs = halfDirections(down.rotY);
    expect(downDirs.bDirZ).toBeLessThan(-0.9);
    expect(downDirs.aDirZ).toBeGreaterThan(0.9);

    // Arm anchors capture open/locked metadata and sit outside every piece.
    expect(result.armAnchors.left).toMatchObject({ open: true, locked: false });
    expect(result.armAnchors.right).toMatchObject({ open: true, locked: false });
    expect(result.armAnchors.up).toMatchObject({ open: true, locked: true });
    expect(result.armAnchors.down).toMatchObject({ open: true, locked: false });
    expect(result.armAnchors.left.x).toBeLessThan(left.x - left.width / 2);
    expect(result.armAnchors.right.x).toBeGreaterThan(right.x + right.width / 2);
    expect(result.armAnchors.up.z).toBeLessThan(up.z - up.depth / 2);
    expect(result.armAnchors.down.z).toBeGreaterThan(down.z + down.depth / 2);
    assertAnchorsOutsidePieces(result.pieces, Object.values(result.armAnchors));
  });

  it('bends long arms deterministically at 90 degrees without overlapping center or other arms', () => {
    const longArmsBoard: BoardView = {
      center: { pieceId: '6-6', flipped: false },
      spinner: true,
      arms: {
        left: [
          { pieceId: '5-6', flipped: true },
          { pieceId: '5-5', flipped: false },
          { pieceId: '4-5', flipped: true },
          { pieceId: '3-4', flipped: true },
          { pieceId: '2-3', flipped: true },
          { pieceId: '1-2', flipped: true },
        ],
        right: [
          { pieceId: '0-6', flipped: true },
          { pieceId: '0-4', flipped: false },
          { pieceId: '4-4', flipped: false },
          { pieceId: '2-4', flipped: true },
          { pieceId: '2-2', flipped: false },
          { pieceId: '1-2', flipped: false },
        ],
        up: [
          { pieceId: '1-6', flipped: true },
          { pieceId: '1-5', flipped: false },
          { pieceId: '3-5', flipped: true },
          { pieceId: '3-3', flipped: false },
          { pieceId: '0-3', flipped: true },
        ],
        down: [
          { pieceId: '2-6', flipped: true },
          { pieceId: '0-2', flipped: true },
          { pieceId: '0-0', flipped: false },
          { pieceId: '0-1', flipped: false },
          { pieceId: '1-1', flipped: false },
        ],
      },
      openEnds: [
        { arm: 'left', value: 1, double: false },
        { arm: 'right', value: 1, double: false },
        { arm: 'up', value: 0, double: false },
        { arm: 'down', value: 1, double: true },
      ],
      endsSum: 4,
      lockedArms: [],
    };

    const result = layoutBoard(longArmsBoard, DEFAULT_BOARD_BOUNDS);
    expect(result.pieces).toHaveLength(23);
    assertNoOverlap(result.pieces);
    assertInsideBounds(result.pieces, DEFAULT_BOARD_BOUNDS);
    assertAnchorsOutsidePieces(result.pieces, Object.values(result.armAnchors));

    // Verify arms bent off their initial straight axes.
    const upBent = result.pieces.some((p) => p.arm === 'up' && Math.abs(p.x) > 0.5);
    const downBent = result.pieces.some((p) => p.arm === 'down' && Math.abs(p.x) > 0.5);
    const leftBent = result.pieces.some((p) => p.arm === 'left' && Math.abs(p.z) > 0.5);
    const rightBent = result.pieces.some((p) => p.arm === 'right' && Math.abs(p.z) > 0.5);
    expect(upBent).toBe(true);
    expect(downBent).toBe(true);
    expect(leftBent).toBe(true);
    expect(rightBent).toBe(true);

    // Every double on any arm has perpendicular aspect ratio (1x2 or 2x1 depending on segment axis).
    for (const p of result.pieces) {
      if (p.isDouble) {
        const isPerp =
          (p.width === PIECE_WIDTH && p.depth === PIECE_LENGTH) ||
          (p.width === PIECE_LENGTH && p.depth === PIECE_WIDTH);
        expect(isPerp).toBe(true);
      }
    }
  });

  it('handles extreme 28-piece boards across 4 arms (balanced and skewed) and 28-piece 2-arm boards with zero overlap', () => {
    const fourArm28 = buildValidFourArmBoard(false);
    const res4 = layoutBoard(fourArm28, DEFAULT_BOARD_BOUNDS);
    expect(res4.pieces).toHaveLength(28);
    assertNoOverlap(res4.pieces);
    assertInsideBounds(res4.pieces, DEFAULT_BOARD_BOUNDS);
    assertAnchorsOutsidePieces(res4.pieces, Object.values(res4.armAnchors));
    expect(res4.bounds.width).toBeCloseTo(res4.bounds.maxX - res4.bounds.minX);
    expect(res4.bounds.depth).toBeCloseTo(res4.bounds.maxZ - res4.bounds.minZ);
    expect(res4.recommendedZoom).toBeGreaterThan(0);
    expect(res4.recommendedZoom).toBeLessThanOrEqual(1);

    const fourArmSkewed28 = buildValidFourArmBoard(true);
    const res4Skewed = layoutBoard(fourArmSkewed28, DEFAULT_BOARD_BOUNDS);
    expect(res4Skewed.pieces).toHaveLength(28);
    assertNoOverlap(res4Skewed.pieces);
    assertAnchorsOutsidePieces(res4Skewed.pieces, Object.values(res4Skewed.armAnchors));
    expect(res4Skewed.recommendedZoom).toBeGreaterThan(0);
    // Zoom fits the occupied bounding box inside table bounds when scaled by recommendedZoom.
    expect(res4Skewed.bounds.width * res4Skewed.recommendedZoom).toBeLessThanOrEqual(
      DEFAULT_BOARD_BOUNDS.width,
    );
    expect(res4Skewed.bounds.depth * res4Skewed.recommendedZoom).toBeLessThanOrEqual(
      DEFAULT_BOARD_BOUNDS.depth,
    );

    const twoArm28 = buildValidTwoArmBoard(28);
    const res2 = layoutBoard(twoArm28, DEFAULT_BOARD_BOUNDS);
    expect(res2.pieces).toHaveLength(28);
    assertNoOverlap(res2.pieces);
    assertInsideBounds(res2.pieces, DEFAULT_BOARD_BOUNDS);
    assertAnchorsOutsidePieces(res2.pieces, [res2.armAnchors.left, res2.armAnchors.right]);
    expect(res2.recommendedZoom).toBeGreaterThan(0);
    expect(res2.recommendedZoom).toBeLessThanOrEqual(1);
  });

  it('preserves horizontal snake positions of layoutChain when up and down arms are empty', () => {
    const twoArm10 = buildValidTwoArmBoard(10);
    const chainRes = layoutChain(boardViewToChain(twoArm10), DEFAULT_BOARD_BOUNDS);
    const boardRes = layoutBoard(twoArm10, DEFAULT_BOARD_BOUNDS);

    expect(boardRes.pieces).toHaveLength(chainRes.pieces.length);
    for (let i = 0; i < chainRes.pieces.length; i++) {
      expect(boardRes.pieces[i]!.pieceId).toBe(chainRes.pieces[i]!.pieceId);
      expect(boardRes.pieces[i]!.x).toBeCloseTo(chainRes.pieces[i]!.x);
      expect(boardRes.pieces[i]!.z).toBeCloseTo(chainRes.pieces[i]!.z);
      expect(boardRes.pieces[i]!.width).toBe(chainRes.pieces[i]!.width);
      expect(boardRes.pieces[i]!.depth).toBe(chainRes.pieces[i]!.depth);
    }

    expect(boardRes.armAnchors.left.x).toBeCloseTo(chainRes.leftAnchor.x);
    expect(boardRes.armAnchors.left.z).toBeCloseTo(chainRes.leftAnchor.z);
    expect(boardRes.armAnchors.right.x).toBeCloseTo(chainRes.rightAnchor.x);
    expect(boardRes.armAnchors.right.z).toBeCloseTo(chainRes.rightAnchor.z);
  });
});
