import type { Pip } from '@domino/protocol';
import { describe, expect, it } from 'vitest';
import {
  PIPS_ATLAS_HEIGHT,
  PIPS_ATLAS_WIDTH,
  createPipsAtlasTexture,
  getAtlasCellUv,
} from './pipsAtlas.js';

describe('pipsAtlas (4x2 procedural domino texture)', () => {
  it('uses a 512x256 canvas matching the 4x2 grid of 128x128 cells so row 1 is never blank', () => {
    expect(PIPS_ATLAS_WIDTH).toBe(512);
    expect(PIPS_ATLAS_HEIGHT).toBe(256);

    const texture = createPipsAtlasTexture();
    const image = texture.image as HTMLCanvasElement;
    expect(image.width).toBe(512);
    expect(image.height).toBe(256);
    texture.dispose();
  });

  it('maps cells 0..3 to top half (V in [0.5, 1]) and cells 4..7 to bottom half (V in [0, 0.5])', () => {
    for (const idx of [0, 1, 2, 3] as const) {
      const uv = getAtlasCellUv(idx as Pip);
      expect(uv.vMin).toBeGreaterThan(0.5);
      expect(uv.vMax).toBeLessThan(1.0);
      expect(uv.uMin).toBeGreaterThanOrEqual(0);
      expect(uv.uMax).toBeLessThanOrEqual(1);
    }

    for (const idx of [4, 5, 6, 7] as const) {
      const uv = getAtlasCellUv(idx);
      expect(uv.vMin).toBeGreaterThan(0.0);
      expect(uv.vMax).toBeLessThan(0.5);
      expect(uv.uMin).toBeGreaterThanOrEqual(0);
      expect(uv.uMax).toBeLessThanOrEqual(1);
    }
  });
});
