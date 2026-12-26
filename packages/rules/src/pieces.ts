import type { PieceId, Pip, Rng } from './types.js';

const PIPS: readonly Pip[] = [0, 1, 2, 3, 4, 5, 6];

function isPip(value: number): value is Pip {
  return Number.isInteger(value) && value >= 0 && value <= 6;
}

/** Returns the canonical PieceId `"a-b"` with `a <= b`. */
export function pieceId(a: Pip, b: Pip): PieceId {
  return (a <= b ? `${a}-${b}` : `${b}-${a}`) as PieceId;
}

/** Canonical immutable set of all 28 double-six domino pieces (`0-0` .. `6-6`). */
export const ALL_PIECES: readonly PieceId[] = Object.freeze(
  PIPS.flatMap((a) => PIPS.filter((b): b is Pip => b >= a).map((b) => pieceId(a, b))),
);

/** Returns a fresh mutable array containing all 28 double-six domino pieces. */
export function createDeck(): PieceId[] {
  return [...ALL_PIECES];
}

/** Parses a canonical PieceId `"a-b"` into its two pip values `[a, b]`. */
export function parsePiece(id: PieceId): [Pip, Pip] {
  const parts = id.split('-');
  if (parts.length !== 2) {
    throw new Error(`Invalid PieceId: ${id}`);
  }
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  if (!isPip(a) || !isPip(b)) {
    throw new Error(`Invalid PieceId: ${id}`);
  }
  return [a, b];
}

/** Returns true when both ends of the piece have the same pip value. */
export function isDouble(id: PieceId): boolean {
  const [a, b] = parsePiece(id);
  return a === b;
}

/** Returns the sum of pips on both ends of the piece. */
export function pips(id: PieceId): number {
  const [a, b] = parsePiece(id);
  return a + b;
}

/** Deterministic 32-bit PRNG (Mulberry32) for reproducible tests and simulations. */
export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Non-mutating Fisher-Yates shuffle using an injectable RNG. */
export function shuffle<T>(items: readonly T[], rng: Rng = Math.random): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const rawIndex = Math.floor(rng() * (i + 1));
    const j = Math.min(i, Math.max(0, rawIndex));
    const tmp = result[i] as T;
    result[i] = result[j] as T;
    result[j] = tmp;
  }
  return result;
}
