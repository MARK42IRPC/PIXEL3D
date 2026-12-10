import { describe, expect, it } from 'vitest';
import { rasterizeTriangle } from '../src/core/triangle';
import type { CurvePoint } from '../src/core/curve';
import { VoxelBuilder } from '../src/agent/builder';
import { executeBatch, OP_CATALOG } from '../src/agent/ops';
import { NATURE_PALETTE } from '../src/agent/presets';

const flat: CurvePoint[] = [[0, 4, 0], [8, 4, 0], [0, 4, 8]];
const key = (p: CurvePoint) => p.join(',');

describe('triangle solid rasterization', () => {
  it('fills the face without filling its enclosing rectangle', () => {
    const { cells } = rasterizeTriangle(flat, 1);
    for (const vertex of flat) expect(cells).toContainEqual(vertex);
    expect(cells).toContainEqual([2, 4, 2]);
    expect(cells).not.toContainEqual([7, 4, 7]);
    expect(new Set(cells.map(([, y]) => y))).toEqual(new Set([4]));
  });

  it('uses an integer layer count and is unchanged by vertex winding and origin', () => {
    for (const thickness of [1, 2, 3, 12]) {
      const raster = rasterizeTriangle(flat, thickness);
      expect(new Set(raster.cells.map(([, y]) => y)).size).toBe(thickness);
      const a = raster.cells.map(key).sort();
      for (const vertices of [[flat[1], flat[0], flat[2]], [flat[2], flat[0], flat[1]]]) {
        expect(rasterizeTriangle(vertices, thickness).cells.map(key).sort()).toEqual(a);
      }
    }
  });

  it('keeps an arbitrary tilted triangle face-connected', () => {
    const tilted: CurvePoint[] = [[-7, 1, 2], [11, 5, -7], [-4, 16, -1]];
    const { cells } = rasterizeTriangle(tilted, 1);
    for (const vertex of tilted) expect(cells).toContainEqual(vertex);
    const remaining = new Set(cells.map(key));
    const stack = [cells[0]];
    remaining.delete(key(cells[0]));
    while (stack.length) {
      const p = stack.pop()!;
      for (const axis of [0, 1, 2]) for (const step of [-1, 1]) {
        const candidate = [...p] as CurvePoint;
        candidate[axis] += step;
        if (remaining.delete(key(candidate))) stack.push(candidate);
      }
    }
    expect(remaining.size).toBe(0);
  });

  it('rejects co-linear or oversize triangles without partial output and deduplicates mirrors', () => {
    expect(rasterizeTriangle([[0, 0, 0], [1, 2, 3], [2, 4, 6]], 1)).toEqual({ cells: [], limited: false, degenerate: true });
    expect(rasterizeTriangle([[0, 0, 0], [1000, 0, 0], [0, 0, 1000]], 1)).toEqual({ cells: [], limited: true, degenerate: false });
    const result = rasterizeTriangle(flat, 1, (x, y, z) => [[x, y, z], [-x, y, z]]);
    expect(result.cells).toContainEqual([-1, 4, 1]);
    expect(new Set(result.cells.map(key)).size).toBe(result.cells.length);
  });
});

it('publishes and applies triangle batches with fill, protection, clear and atomic rollback', () => {
  const b = new VoxelBuilder();
  b.registerMaterials(NATURE_PALETTE);
  b.set(2, 4, 2, 'sand');
  const op = { op: 'triangle', points: flat, mat: 'stone' };
  expect(OP_CATALOG.find(({ op }) => op === 'triangle')?.parameters.properties.thickness).toMatchObject({ minimum: 1, maximum: 12 });
  expect(executeBatch(b, [op, { ...op, points: [flat[0], flat[1], flat[1]] }]).ok).toBe(false);
  expect(b.world.voxelCount).toBe(1);
  expect(executeBatch(b, [{ ...op, mode: 'fill' }]).ok).toBe(true);
  expect(b.nameAt(2, 4, 2)).toBe('sand');
  b.protect({ min: [1, 4, 1], max: [1, 4, 1] });
  expect(executeBatch(b, [{ op: 'triangle', points: flat, mode: 'clear' }]).ok).toBe(true);
  expect(b.world.voxelCount).toBe(1);
  expect(b.nameAt(1, 4, 1)).toBe('stone');
});
