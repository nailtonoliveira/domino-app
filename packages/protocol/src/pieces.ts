import type { PieceId, Pip } from '@domino/rules';

const PIPS: readonly Pip[] = [0, 1, 2, 3, 4, 5, 6];
const SINGLE_PIP_REGEX = /^[0-6]$/;

function toCanonicalPieceId(a: Pip, b: Pip): PieceId {
  return (a <= b ? `${a}-${b}` : `${b}-${a}`) as PieceId;
}

/** Canonical immutable set of all 28 double-six domino pieces (`0-0` .. `6-6`). */
export const ALL_PIECES: readonly PieceId[] = Object.freeze(
  PIPS.flatMap((a) => PIPS.filter((b): b is Pip => b >= a).map((b) => toCanonicalPieceId(a, b))),
);

/** Parses a `PieceId` `"a-b"` into its two pip values `[a, b]`. */
export function parsePiece(id: PieceId): [Pip, Pip] {
  if (typeof id !== 'string') {
    throw new Error(`Invalid PieceId: ${String(id)}`);
  }
  const parts = id.split('-');
  if (parts.length !== 2) {
    throw new Error(`Invalid PieceId: ${id}`);
  }
  const [rawA, rawB] = parts;
  if (!rawA || !rawB || !SINGLE_PIP_REGEX.test(rawA) || !SINGLE_PIP_REGEX.test(rawB)) {
    throw new Error(`Invalid PieceId: ${id}`);
  }
  return [Number(rawA) as Pip, Number(rawB) as Pip];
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
