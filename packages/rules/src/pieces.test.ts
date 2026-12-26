import { describe, expect, it } from 'vitest';
import {
  ALL_PIECES,
  createDeck,
  isDouble,
  mulberry32,
  parsePiece,
  pieceId,
  pips,
  shuffle,
} from './pieces.js';
import type { PieceId, Pip } from './types.js';

describe('pieces & rng (A1)', () => {
  it('generates 28 unique canonical double-six pieces', () => {
    expect(ALL_PIECES).toHaveLength(28);
    expect(new Set(ALL_PIECES).size).toBe(28);

    for (const id of ALL_PIECES) {
      const [a, b] = parsePiece(id);
      expect(a).toBeLessThanOrEqual(b);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(6);
      expect(pieceId(a, b)).toBe(id);
    }

    const totalPips = ALL_PIECES.reduce((sum, id) => sum + pips(id), 0);
    expect(totalPips).toBe(168);
  });

  it('createDeck returns a fresh mutable copy of ALL_PIECES', () => {
    const deck = createDeck();
    expect(deck).toEqual(ALL_PIECES);
    expect(deck).not.toBe(ALL_PIECES);

    deck.pop();
    expect(deck).toHaveLength(27);
    expect(ALL_PIECES).toHaveLength(28);
  });

  it('pieceId normalizes order so a <= b', () => {
    expect(pieceId(0, 0)).toBe('0-0');
    expect(pieceId(6, 6)).toBe('6-6');
    expect(pieceId(2, 5)).toBe('2-5');
    expect(pieceId(5, 2)).toBe('2-5');
    expect(pieceId(6, 0)).toBe('0-6');
  });

  it('parsePiece, isDouble, and pips handle doubles, non-doubles, and invalid ids', () => {
    expect(parsePiece('0-0')).toEqual([0, 0]);
    expect(parsePiece('3-5')).toEqual([3, 5]);
    expect(parsePiece('6-6')).toEqual([6, 6]);

    expect(isDouble('0-0')).toBe(true);
    expect(isDouble('6-6')).toBe(true);
    expect(isDouble('3-5')).toBe(false);

    expect(pips('0-0')).toBe(0);
    expect(pips('6-6')).toBe(12);
    expect(pips('3-5')).toBe(8);

    expect(() => parsePiece('7-0' as PieceId)).toThrow();
    expect(() => parsePiece('bad' as PieceId)).toThrow();
  });

  it('mulberry32 produces deterministic floats in [0, 1)', () => {
    const rngA = mulberry32(12345);
    const rngB = mulberry32(12345);
    const rngC = mulberry32(54321);

    const seqA = Array.from({ length: 10 }, () => rngA());
    const seqB = Array.from({ length: 10 }, () => rngB());
    const seqC = Array.from({ length: 10 }, () => rngC());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const value of seqA) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('shuffle is deterministic with seeded rng, non-mutating, and preserves elements', () => {
    const original = createDeck();
    const snapshot = [...original];

    const shuffledA = shuffle(original, mulberry32(42));
    const shuffledB = shuffle(original, mulberry32(42));
    const shuffledC = shuffle(original, mulberry32(99));

    expect(original).toEqual(snapshot);
    expect(shuffledA).not.toBe(original);
    expect(shuffledA).toEqual(shuffledB);
    expect(shuffledA).not.toEqual(shuffledC);
    expect(shuffledA).not.toEqual(original);
    expect(shuffledA).toHaveLength(28);
    expect(new Set(shuffledA)).toEqual(new Set(ALL_PIECES));
  });

  it('shuffle handles empty, single-element, and boundary rng values', () => {
    expect(shuffle([], mulberry32(1))).toEqual([]);
    expect(shuffle(['0-0' as PieceId], mulberry32(1))).toEqual(['0-0']);

    const items: Pip[] = [0, 1, 2, 3];
    expect(shuffle(items, () => 0.999999)).toHaveLength(4);
    expect(shuffle(items, () => 0)).toEqual([1, 2, 3, 0]);
  });
});
