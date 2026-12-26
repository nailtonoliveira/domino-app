import { ALL_PIECES, emptyBoard, placePiece, type PieceId, type PlacedPiece } from '@domino/rules';
import { describe, expect, it } from 'vitest';
import {
  PIECE_LENGTH,
  PIECE_WIDTH,
  layoutChain,
  type ChainPieceTransform,
  type TableBounds,
} from './chain.js';

const DEFAULT_BOUNDS: TableBounds = { width: 18, depth: 12 };

function assertNoOverlap(pieces: readonly ChainPieceTransform[]): void {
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

      expect(overlapX && overlapZ, `Piece ${i} (${a.pieceId}) overlaps ${j} (${b.pieceId})`).toBe(
        false,
      );
    }
  }
}

function assertInsideTable(pieces: readonly ChainPieceTransform[], bounds: TableBounds): void {
  const halfW = bounds.width / 2;
  const halfD = bounds.depth / 2;
  for (const p of pieces) {
    expect(p.x - p.width / 2).toBeGreaterThanOrEqual(-halfW - 1e-5);
    expect(p.x + p.width / 2).toBeLessThanOrEqual(halfW + 1e-5);
    expect(p.z - p.depth / 2).toBeGreaterThanOrEqual(-halfD - 1e-5);
    expect(p.z + p.depth / 2).toBeLessThanOrEqual(halfD + 1e-5);
  }
}

function buildValidChain(targetCount: number): PlacedPiece[] {
  let board = emptyBoard();
  const remaining = new Set<PieceId>(ALL_PIECES);

  const first: PieceId = '6-6';
  remaining.delete(first);
  const startRes = placePiece(board, first, 'start');
  if (!startRes.ok) {
    throw new Error(startRes.error.message);
  }
  board = startRes.board;

  while (board.chain.length < targetCount && remaining.size > 0) {
    const ends = board.ends!;
    let placedOne = false;

    for (const candidate of remaining) {
      const [a, b] = candidate.split('-').map(Number) as [number, number];
      // Alternate ends so both arms grow realistically.
      const preferRight = board.chain.length % 2 === 1;
      const sides: Array<'left' | 'right'> = preferRight ? ['right', 'left'] : ['left', 'right'];

      for (const side of sides) {
        const targetPip = side === 'left' ? ends[0] : ends[1];
        if (a === targetPip || b === targetPip) {
          const res = placePiece(board, candidate, side);
          if (res.ok) {
            board = res.board;
            remaining.delete(candidate);
            placedOne = true;
            break;
          }
        }
      }
      if (placedOne) {
        break;
      }
    }

    if (!placedOne) {
      break;
    }
  }

  return board.chain;
}

describe('layoutChain', () => {
  it('returns empty pieces for an empty chain', () => {
    const result = layoutChain([], DEFAULT_BOUNDS);
    expect(result.pieces).toEqual([]);
    expect(result.leftAnchor).not.toEqual(result.rightAnchor);
    expect(result.recommendedZoom).toBeGreaterThan(0);
  });

  it('places a single normal piece and a single double piece correctly at (0, 0)', () => {
    const normalRes = layoutChain(
      [{ pieceId: '3-5', flipped: false, side: 'start' }],
      DEFAULT_BOUNDS,
    );
    expect(normalRes.pieces).toHaveLength(1);
    expect(normalRes.pieces[0]).toMatchObject({
      pieceId: '3-5',
      x: 0,
      z: 0,
      isDouble: false,
      width: PIECE_LENGTH,
      depth: PIECE_WIDTH,
    });
    expect(normalRes.leftAnchor.x).toBeLessThan(normalRes.bounds.minX);
    expect(normalRes.rightAnchor.x).toBeGreaterThan(normalRes.bounds.maxX);

    const doubleRes = layoutChain(
      [{ pieceId: '6-6', flipped: false, side: 'start' }],
      DEFAULT_BOUNDS,
    );
    expect(doubleRes.pieces).toHaveLength(1);
    expect(doubleRes.pieces[0]).toMatchObject({
      pieceId: '6-6',
      x: 0,
      z: 0,
      isDouble: true,
      width: PIECE_WIDTH,
      depth: PIECE_LENGTH,
    });
    expect(doubleRes.leftAnchor.x).toBeLessThan(doubleRes.bounds.minX);
    expect(doubleRes.rightAnchor.x).toBeGreaterThan(doubleRes.bounds.maxX);
  });

  it('handles all-doubles and mixed chains without AABB overlap', () => {
    const allDoubles: PlacedPiece[] = [
      { pieceId: '0-0', flipped: false, side: 'left' },
      { pieceId: '1-1', flipped: false, side: 'left' },
      { pieceId: '2-2', flipped: false, side: 'left' },
      { pieceId: '6-6', flipped: false, side: 'start' },
      { pieceId: '5-5', flipped: false, side: 'right' },
      { pieceId: '4-4', flipped: false, side: 'right' },
      { pieceId: '3-3', flipped: false, side: 'right' },
    ];

    const res = layoutChain(allDoubles, { width: 10, depth: 10 });
    expect(res.pieces).toHaveLength(7);
    assertNoOverlap(res.pieces);
    assertInsideTable(res.pieces, { width: 10, depth: 10 });
    expect(res.leftAnchor).not.toEqual(res.rightAnchor);
  });

  it('keeps existing pieces stable when appending to the opposite end', () => {
    const chainA: PlacedPiece[] = [
      { pieceId: '4-6', flipped: false, side: 'left' },
      { pieceId: '6-6', flipped: false, side: 'start' },
      { pieceId: '5-6', flipped: true, side: 'right' },
    ];
    const chainB: PlacedPiece[] = [
      ...chainA,
      { pieceId: '2-5', flipped: true, side: 'right' },
    ];

    const resA = layoutChain(chainA, DEFAULT_BOUNDS);
    const resB = layoutChain(chainB, DEFAULT_BOUNDS);

    expect(resB.pieces[0]).toEqual(resA.pieces[0]);
    expect(resB.pieces[1]).toEqual(resA.pieces[1]);
    expect(resB.pieces[2]).toEqual(resA.pieces[2]);
  });

  it('lays out 10-piece and full 28-piece chains strictly inside tableBounds with zero AABB overlap', () => {
    const chain10 = buildValidChain(10);
    expect(chain10).toHaveLength(10);
    const res10 = layoutChain(chain10, DEFAULT_BOUNDS);
    assertNoOverlap(res10.pieces);
    assertInsideTable(res10.pieces, DEFAULT_BOUNDS);

    const chain28 = buildValidChain(28);
    expect(chain28).toHaveLength(28);
    const res28 = layoutChain(chain28, DEFAULT_BOUNDS);
    expect(res28.pieces).toHaveLength(28);
    assertNoOverlap(res28.pieces);
    assertInsideTable(res28.pieces, DEFAULT_BOUNDS);

    expect(res28.leftAnchor).not.toEqual(res28.rightAnchor);
    expect(res28.recommendedZoom).toBeGreaterThan(0);
    expect(res28.recommendedZoom).toBeLessThanOrEqual(res10.recommendedZoom);

    // Anchors must lie strictly outside every placed piece's bounding box.
    for (const anchor of [res28.leftAnchor, res28.rightAnchor]) {
      const hitsPiece = res28.pieces.some(
        (p) =>
          anchor.x > p.x - p.width / 2 &&
          anchor.x < p.x + p.width / 2 &&
          anchor.z > p.z - p.depth / 2 &&
          anchor.z < p.z + p.depth / 2,
      );
      expect(hitsPiece).toBe(false);
    }
  });
});
