import type { PieceId } from '@domino/protocol';
import type { JSX } from 'preact';

const PIP_LAYOUT: Record<number, readonly number[]> = {
  0: [],
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

const CELLS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

export function parsePieceNumbers(pieceId: PieceId): [number, number] {
  const [rawA, rawB] = pieceId.split('-');
  return [Number(rawA), Number(rawB)];
}

export interface DominoTileProps {
  pieceId: PieceId;
  compact?: boolean;
  ariaHidden?: boolean;
  ariaLabel?: string;
}

function PipGrid({ value }: { value: number }): JSX.Element {
  const active = PIP_LAYOUT[value] ?? [];
  return (
    <span class="domino-half" aria-hidden="true">
      {CELLS.map((cell) => (
        <span
          key={cell}
          class={active.includes(cell) ? 'domino-pip' : 'domino-pip-slot'}
        />
      ))}
    </span>
  );
}

/**
 * Pure visual domino tile rendered with crisp CSS 3x3 pip grids for each half.
 */
export function DominoTile({
  pieceId,
  compact = false,
  ariaHidden = true,
  ariaLabel,
}: DominoTileProps): JSX.Element {
  const [top, bottom] = parsePieceNumbers(pieceId);
  return (
    <span
      class={`domino-face${compact ? ' domino-face--compact' : ''}`}
      aria-hidden={ariaHidden ? 'true' : undefined}
      aria-label={!ariaHidden ? (ariaLabel ?? `${top}-${bottom}`) : undefined}
    >
      <PipGrid value={top} />
      <span class="domino-divider" aria-hidden="true" />
      <PipGrid value={bottom} />
    </span>
  );
}
