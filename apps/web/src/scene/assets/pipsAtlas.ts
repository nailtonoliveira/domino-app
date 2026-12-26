import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';
import type { Pip } from '@domino/protocol';

/** UV bounding rectangle inside the pips atlas (`[0, 1]` range). */
export interface AtlasCellUv {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

/**
 * Single procedural 512x256 atlas divided into a 4x2 grid of 128x128 cells:
 * - Cells 0..6: pip faces `0..6`
 * - Cell 7: solid ivory domino body (`#F5F5F5`) with subtle border (`#D4C9B5`)
 */
export const PIPS_ATLAS_WIDTH = 512;
export const PIPS_ATLAS_HEIGHT = 256;
/** @deprecated Use `PIPS_ATLAS_WIDTH` / `PIPS_ATLAS_HEIGHT`. Kept for backwards compatibility. */
export const PIPS_ATLAS_SIZE = PIPS_ATLAS_WIDTH;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;
const CELL_PX = PIPS_ATLAS_WIDTH / ATLAS_COLS; // 128 (4*128=512 width, 2*128=256 height)

const IVORY_HEX = '#F5F5F5';
const BORDER_HEX = '#D4C9B5';
const DIVIDER_HEX = '#BFB39E';
const PIP_HEX = '#1A1A1A';

type NormalizedCoord = readonly [number, number];

const PIP_LAYOUTS: Record<Pip, readonly NormalizedCoord[]> = {
  0: [],
  1: [[0.5, 0.5]],
  2: [
    [0.27, 0.27],
    [0.73, 0.73],
  ],
  3: [
    [0.26, 0.26],
    [0.5, 0.5],
    [0.74, 0.74],
  ],
  4: [
    [0.27, 0.27],
    [0.73, 0.27],
    [0.27, 0.73],
    [0.73, 0.73],
  ],
  5: [
    [0.26, 0.26],
    [0.74, 0.26],
    [0.5, 0.5],
    [0.26, 0.74],
    [0.74, 0.74],
  ],
  6: [
    [0.28, 0.22],
    [0.72, 0.22],
    [0.28, 0.5],
    [0.72, 0.5],
    [0.28, 0.78],
    [0.72, 0.78],
  ],
};

function drawPipCell(ctx: CanvasRenderingContext2D, col: number, row: number, pip: Pip): void {
  const x0 = col * CELL_PX;
  const y0 = row * CELL_PX;

  ctx.fillStyle = IVORY_HEX;
  ctx.fillRect(x0, y0, CELL_PX, CELL_PX);

  // Subtle warm edge framing on outer sides of the square face.
  ctx.strokeStyle = BORDER_HEX;
  ctx.lineWidth = 3;
  ctx.strokeRect(x0 + 1.5, y0 + 1.5, CELL_PX - 3, CELL_PX - 3);

  // Center seam half-divider along the bottom edge of each cell (two halves meet at z = 0).
  ctx.fillStyle = DIVIDER_HEX;
  ctx.fillRect(x0 + 8, y0 + CELL_PX - 4, CELL_PX - 16, 4);

  const pipRadius = pip === 1 ? CELL_PX * 0.115 : CELL_PX * 0.095;
  ctx.fillStyle = PIP_HEX;

  for (const [nx, ny] of PIP_LAYOUTS[pip]) {
    const px = x0 + nx * CELL_PX;
    const py = y0 + ny * CELL_PX;
    ctx.beginPath();
    ctx.arc(px, py, pipRadius, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawBodyCell(ctx: CanvasRenderingContext2D, col: number, row: number): void {
  const x0 = col * CELL_PX;
  const y0 = row * CELL_PX;

  ctx.fillStyle = IVORY_HEX;
  ctx.fillRect(x0, y0, CELL_PX, CELL_PX);

  // Subtle vertical edge tone for ivory sides.
  ctx.strokeStyle = BORDER_HEX;
  ctx.lineWidth = 4;
  ctx.strokeRect(x0 + 2, y0 + 2, CELL_PX - 4, CELL_PX - 4);
}

/** Returns the inset UV rectangle for cell index `0..6` (pip face) or `7` (ivory body). */
export function getAtlasCellUv(cellIndex: Pip | 7): AtlasCellUv {
  const col = cellIndex % ATLAS_COLS;
  const row = Math.floor(cellIndex / ATLAS_COLS);
  const padU = 1.5 / PIPS_ATLAS_WIDTH;
  const padV = 1.5 / PIPS_ATLAS_HEIGHT;

  const uMin = col / ATLAS_COLS + padU;
  const uMax = (col + 1) / ATLAS_COLS - padU;
  // Canvas Y=0 is top (Three.js flipY=true maps row 0 [0..128] to V in [0.5, 1.0] and row 1 [128..256] to V in [0.0, 0.5]).
  const vMax = 1 - row / ATLAS_ROWS - padV;
  const vMin = 1 - (row + 1) / ATLAS_ROWS + padV;

  return { uMin, uMax, vMin, vMax };
}

/** Creates the single procedural `CanvasTexture` containing pip faces `0..6` and ivory body cell `7`. */
export function createPipsAtlasTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = PIPS_ATLAS_WIDTH;
  canvas.height = PIPS_ATLAS_HEIGHT;

  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = IVORY_HEX;
    ctx.fillRect(0, 0, PIPS_ATLAS_WIDTH, PIPS_ATLAS_HEIGHT);
    for (let p = 0 as Pip; p <= 6; p = (p + 1) as Pip) {
      const col = p % ATLAS_COLS;
      const row = Math.floor(p / ATLAS_COLS);
      drawPipCell(ctx, col, row, p);
    }
    drawBodyCell(ctx, 3, 1);
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
