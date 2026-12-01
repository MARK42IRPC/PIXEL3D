import { describe, expect, it } from 'vitest';
import {
  BRUSH_ANCHORS,
  BRUSH_SHAPES,
  DEFAULT_BRUSH,
  brushCellCount,
  brushCells,
  BRUSH_DIRECTIONS,
  brushDirectionIndex,
  brushExtents,
  brushSizeLimit,
  brushSummary,
  clampBrushSize,
  resolveBrushAxis,
  resolveBrushDirection,
  signedAxisLabel,
  type BrushAxis,
} from '../src/core/brush';

describe('brush geometry', () => {
  it('places a single cell at the anchor and nowhere else', () => {
    expect(brushCells('single', 'center', 8, 1, [2, 3, 4])).toEqual([[2, 3, 4]]);
    expect(brushCellCount('single', 8, 1)).toBe(1);
  });

  it('builds a line along the resolved axis only', () => {
    const cells = brushCells('line', 'corner', 4, 0, [0, 0, 0]);
    expect(cells).toHaveLength(4);
    expect(cells.every(([, y, z]) => y === 0 && z === 0)).toBe(true);
    expect(cells.map(([x]) => x)).toEqual([0, 1, 2, 3]);
  });

  it('builds a plane spanning the two axes across the stamp axis', () => {
    const cells = brushCells('plane', 'corner', 3, 1, [0, 0, 0]);
    expect(cells).toHaveLength(9);
    expect(cells.every(([, y]) => y === 0)).toBe(true);
  });

  it('builds a cube of the requested edge length', () => {
    const cells = brushCells('cube', 'corner', 3, 1, [0, 0, 0]);
    expect(cells).toHaveLength(27);
    expect(new Set(cells.map((cell) => cell.join(','))).size).toBe(27);
  });

  it('builds a solid sphere that never exceeds its bounding box', () => {
    const size = 7;
    const cells = brushCells('sphere', 'corner', size, 1, [0, 0, 0]);
    expect(cells.length).toBeGreaterThan(100);
    expect(cells.length).toBeLessThan(size ** 3);
    for (const [x, y, z] of cells) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(z).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(size);
      expect(y).toBeLessThan(size);
      expect(z).toBeLessThan(size);
    }
  });

  it('centres the stamp on the anchor cell in center mode', () => {
    const extent = brushExtents('cube', 5, 1);
    const cells = brushCells('cube', 'center', 5, 1, [10, 20, 30]);
    const xs = cells.map(([x]) => x);
    const ys = cells.map(([, y]) => y);
    expect(Math.min(...xs)).toBe(10 - Math.floor((extent[0] - 1) / 2));
    expect(Math.max(...ys)).toBe(20 + Math.ceil((extent[1] - 1) / 2));
  });

  it('grows a line away from the anchor for every anchor mode', () => {
    for (const anchor of BRUSH_ANCHORS) {
      const cells = brushCells('line', anchor, 5, 1, [0, 0, 0]);
      expect(cells).toHaveLength(5);
      expect(cells.every(([x, , z]) => x === 0 && z === 0)).toBe(true);
    }
    const corner = brushCells('line', 'corner', 5, 1, [0, 0, 0]).map(([, y]) => y);
    const centre = brushCells('line', 'center', 5, 1, [0, 0, 0]).map(([, y]) => y);
    expect(Math.min(...corner)).toBe(0);
    expect(Math.min(...centre)).toBeLessThan(0);
  });

  it('resolves the axis from the aimed face normal unless overridden', () => {
    expect(resolveBrushAxis({ axis: null }, [0, 1, 0])).toBe(1);
    expect(resolveBrushAxis({ axis: null }, [1, 0, 0])).toBe(0);
    expect(resolveBrushAxis({ axis: null }, [0, 0, -1])).toBe(2);
    expect(resolveBrushAxis({ axis: null }, [0, 0, 0])).toBe(1);
    expect(resolveBrushAxis({ axis: 0 }, [0, 1, 0])).toBe(0);
  });

  it('takes the sign of the aimed normal so stamps grow away from the face', () => {
    const up = resolveBrushDirection({ axis: null, axisSign: 1 }, [0, 1, 0]);
    expect(up).toEqual({ axis: 1, sign: 1 });
    const down = resolveBrushDirection({ axis: null, axisSign: 1 }, [0, -1, 0]);
    expect(down).toEqual({ axis: 1, sign: -1 });
    expect(resolveBrushDirection({ axis: null, axisSign: 1 }, [-1, 0, 0]))
      .toEqual({ axis: 0, sign: -1 });
    expect(resolveBrushDirection({ axis: null, axisSign: 1 }, [0, 0, 1]))
      .toEqual({ axis: 2, sign: 1 });
    // A locked axis keeps its own sign regardless of the face.
    expect(resolveBrushDirection({ axis: 1, axisSign: -1 }, [0, 1, 0]))
      .toEqual({ axis: 1, sign: -1 });
  });

  it('grows a line towards negative coordinates when the sign is negative', () => {
    const positive = brushCells('line', 'corner', 4, 1, [0, 0, 0], 1);
    const negative = brushCells('line', 'corner', 4, 1, [0, 0, 0], -1);
    expect(positive.map(([, y]) => y)).toEqual([0, 1, 2, 3]);
    expect(negative.map(([, y]) => y)).toEqual([0, -1, -2, -3]);
    // Same cell budget either way.
    expect(negative).toHaveLength(positive.length);
  });

  it('mirrors the stamp around the anchor cell for negative signs', () => {
    const centrePositive = brushCells('cube', 'center', 5, 0, [10, 20, 30], 1);
    const centreNegative = brushCells('cube', 'center', 5, 0, [10, 20, 30], -1);
    expect(Math.min(...centreNegative.map(([x]) => x))).toBe(10 - Math.ceil((5 - 1) / 2));
    expect(Math.max(...centrePositive.map(([x]) => x))).toBe(10 + Math.ceil((5 - 1) / 2));
    expect(centreNegative).toHaveLength(centrePositive.length);

    const cornerNegative = brushCells('line', 'corner', 3, 2, [0, 0, 0], -1);
    expect(cornerNegative.map(([, , z]) => z)).toEqual([0, -1, -2]);
  });

  it('leaves a sphere and plane untouched by the sign', () => {
    const spherePositive = brushCells('sphere', 'center', 5, 1, [0, 0, 0], 1);
    const sphereNegative = brushCells('sphere', 'center', 5, 1, [0, 0, 0], -1);
    expect(sphereNegative).toHaveLength(spherePositive.length);
    expect(sphereNegative.map((cell) => cell.join(',')).sort())
      .toEqual(spherePositive.map((cell) => cell.join(',')).sort());

    // A plane is one cell thick along its axis, so flipping is a no-op.
    const plane = brushCells('plane', 'center', 4, 2, [0, 0, 0], -1);
    expect(plane.every(([, , z]) => z === 0)).toBe(true);
  });

  it('cycles direction from "follow normal" through every signed axis', () => {
    expect(BRUSH_DIRECTIONS).toHaveLength(7);
    expect(BRUSH_DIRECTIONS[0]).toEqual({ axis: null, sign: 1 });
    expect(BRUSH_DIRECTIONS.map((option) => signedAxisLabel(option.axis ?? 0, option.sign)))
      .toEqual(['+X', '+X', '-X', '+Y', '-Y', '+Z', '-Z']);
    expect(brushDirectionIndex(null, 1)).toBe(0);
    expect(brushDirectionIndex(1, -1)).toBe(4);
  });

  it('clamps sizes per shape instead of growing without bound', () => {
    expect(clampBrushSize('single', 99)).toBe(1);
    expect(clampBrushSize('cube', 999)).toBe(brushSizeLimit('cube'));
    expect(clampBrushSize('line', 0)).toBe(1);
    expect(clampBrushSize('sphere', Number.NaN)).toBeLessThanOrEqual(brushSizeLimit('sphere'));
  });

  it('agrees between the cell count and the materialised cells', () => {
    for (const shape of BRUSH_SHAPES) {
      for (const axis of [0, 1, 2] as BrushAxis[]) {
        const size = shape === 'cube' || shape === 'sphere' ? 5 : 6;
        expect(brushCellCount(shape, size, axis)).toBe(
          brushCells(shape, 'center', size, axis, [0, 0, 0]).length,
        );
      }
    }
  });

  it('summarises the active tool for the HUD', () => {
    expect(brushSummary(DEFAULT_BRUSH, 1)).toBe('单点');
    expect(brushSummary({ ...DEFAULT_BRUSH, shape: 'line', size: 8 }, 2)).toContain('轴 +Z');
    expect(brushSummary({ ...DEFAULT_BRUSH, shape: 'line', size: 8 }, 2, -1)).toContain('轴 -Z');
    expect(brushSummary({ ...DEFAULT_BRUSH, shape: 'sphere' }, 1)).toContain('球体');
  });
});
