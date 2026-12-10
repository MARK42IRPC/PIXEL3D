import { describe, expect, it } from 'vitest';
import { rasterizeCurve, type CurveMode, type CurvePoint, type CurveProfile } from '../src/core/curve';

const path: CurvePoint[] = [[0, 0, 0], [24, 0, 0]];
const raster = (points: CurvePoint[], radius: number, profile: CurveProfile, mode: CurveMode = 'linear', closed = false) =>
  rasterizeCurve(points, mode, radius, undefined, undefined, closed, profile);
const yExtent = (cells: CurvePoint[], x: number) => Math.max(...cells.filter((c) => c[0] === x).map((c) => Math.abs(c[1])));

describe('swept curve profiles', () => {
  it('preserves spherical stamps by default, with flat normal-aligned caps for opt-in profiles', () => {
    const legacy = rasterizeCurve(path, 'linear', 2);
    const swept = raster(path, 2, { section: 'circle' });
    expect(legacy.cells).toContainEqual([-2, 0, 0]);
    expect(swept.cells.every(([x]) => x >= 0 && x <= 24)).toBe(true);
    expect(swept.cells).toContainEqual([0, 2, 0]);
    expect(swept.cells).not.toContainEqual([12, 2, 2]);
    expect(swept.cells).toHaveLength(25 * 13);
  });

  it('differs geometrically between circle, square, rectangle and ellipse', () => {
    const square = raster(path, 2, { section: 'square' }).cells;
    const rectangle = raster(path, 2, { section: 'rectangle', aspect: 0.5 }).cells;
    const ellipse = raster(path, 2, { section: 'ellipse', aspect: 0.5 }).cells;
    expect(square).toContainEqual([12, 2, 2]);
    expect(rectangle).toContainEqual([12, 1, 2]);
    expect(rectangle).not.toContainEqual([12, 2, 0]);
    expect(ellipse).not.toContainEqual([12, 1, 2]);
    expect(ellipse).toContainEqual([12, 1, 0]);
    expect(ellipse).toContainEqual([12, 0, 2]);
    expect(raster(path, 2, { section: 'square', aspect: 0.5 }).cells).toEqual(square);
  });

  it('interpolates against length rather than control-point index and honors each easing', () => {
    const uneven: CurvePoint[] = [[0, 0, 0], [2, 0, 0], [24, 0, 0]];
    for (const mode of ['linear', 'bezier', 'catmull-rom'] as const) {
      // Catmull–Rom can backtrack on this collinear path, but the halfway radius stays close to half.
      const linear = raster(uneven, 0, { endRadius: 6 }, mode).cells;
      expect(yExtent(linear, 2)).toBe(0);
      expect(yExtent(linear, 12)).toBe(3);
      expect(yExtent(linear, 24)).toBe(6);
    }
    for (const [interpolation, quarter, threeQuarters] of [
      ['linear', 1, 4], ['ease-in', 0, 3], ['ease-out', 2, 5], ['smoothstep', 0, 5],
    ] as const) {
      const { cells } = raster(path, 0, { endRadius: 6, interpolation });
      expect(yExtent(cells, 0)).toBe(0);
      expect(yExtent(cells, 6)).toBe(quarter);
      expect(yExtent(cells, 18)).toBe(threeQuarters);
      expect(yExtent(cells, 24)).toBe(6);
    }
  });

  it('orients the profile with the local tangent, including diagonal and vertical segments', () => {
    const diagonal = raster([[0, 0, 0], [12, 12, 0]], 2, { section: 'rectangle', aspect: 2 }).cells;
    expect(diagonal).toContainEqual([4, 8, 2]);
    expect(diagonal).not.toContainEqual([3, 9, 0]);
    expect(diagonal.every(([x, y]) => x + y >= 0 && x + y <= 24)).toBe(true);
    const vertical = raster([[0, 0, 0], [0, 6, 0]], 2, { section: 'rectangle', aspect: 0.5 }).cells;
    expect(vertical).toContainEqual([2, 3, 1]);
    expect(vertical).not.toContainEqual([1, 3, 2]);
  });

  it('accepts fixed closed profiles, mitered turns and mirrors, but rejects a closed taper', () => {
    const loop: CurvePoint[] = [[1, 0, 0], [13, 0, 0], [13, 0, 12], [1, 0, 12]];
    const fixed = raster(loop, 2, { section: 'rectangle', aspect: 0.5 }, 'linear', true);
    expect(fixed.limited).toBe(false);
    expect(fixed.cells).toContainEqual([1, 0, 6]);
    expect(fixed.cells).toContainEqual([15, 0, -2]);
    expect(fixed.cells).not.toContainEqual([7, 0, 6]);
    const spatialLoop: CurvePoint[] = [[0, 0, 0], [14, 0, 0], [14, 8, 10], [0, 2, 14]];
    for (const mode of ['bezier', 'catmull-rom'] as const) {
      const profile: CurveProfile = { section: 'ellipse', aspect: 0.5 };
      const round = raster(spatialLoop, 2, profile, mode, true);
      expect(round.limited).toBe(false);
      expect(round.cells.length).toBeGreaterThan(150);
      expect(raster([...spatialLoop, spatialLoop[0]], 2, profile, mode, true)).toEqual(round);
    }
    expect(raster(loop, 2, { endRadius: 2 }, 'linear', true)).toEqual({ cells: [], limited: true });
    const mirrored = rasterizeCurve([[3, 0, 0], [3, 0, 8]], 'linear', 1, { x: true, y: false, z: false }, undefined, false, { section: 'square' });
    expect(mirrored.cells).toContainEqual([4, 1, 4]);
    expect(mirrored.cells).toContainEqual([-4, 1, 4]);
  });

  it('keeps a three-dimensional taper to zero connected through voxel faces', () => {
    const { cells, limited } = raster([[0, 0, 0], [2, 8, 2], [6, 14, 3], [8, 18, 3]], 4, {
      endRadius: 0, interpolation: 'ease-out', section: 'ellipse', aspect: 0.5,
    }, 'catmull-rom');
    expect(limited).toBe(false);
    const remaining = new Set(cells.map((cell) => cell.join(',')));
    const visited: CurvePoint[] = [cells[0]];
    remaining.delete(cells[0].join(','));
    for (let index = 0; index < visited.length; index++) {
      for (let axis = 0; axis < 3; axis++) {
        for (const step of [-1, 1]) {
          const neighbor: CurvePoint = [...visited[index]];
          neighbor[axis] += step;
          if (remaining.delete(neighbor.join(','))) visited.push(neighbor);
        }
      }
    }
    expect(remaining.size).toBe(0);
  });

  it('returns no partial result for invalid profiles or when a sweep exceeds its budget', () => {
    expect(raster(path, 2, { endRadius: 7 })).toEqual({ cells: [], limited: true });
    expect(raster(path, 2, { section: 'ellipse', aspect: 2.1 })).toEqual({ cells: [], limited: true });
    expect(raster([[0, 0, 0], [240, 0, 0]], 6, { section: 'rectangle', aspect: 2 })).toEqual({ cells: [], limited: true });
  });
});
