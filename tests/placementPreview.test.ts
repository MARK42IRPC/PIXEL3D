import { describe, expect, it } from 'vitest';
import {
  buildPlacementPreview,
  DEFAULT_PREVIEW_SETTINGS,
  getVisiblePlacementEdges,
  type PlacementCell,
} from '../src/core/placementPreview';

const ghost = DEFAULT_PREVIEW_SETTINGS;
const wire = { ...ghost, mode: 'wireframe' as const };

function triangleNormals(positions: Float32Array): number[][] {
  const normals: number[][] = [];
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i + 3] - positions[i];
    const ay = positions[i + 4] - positions[i + 1];
    const az = positions[i + 5] - positions[i + 2];
    const bx = positions[i + 6] - positions[i];
    const by = positions[i + 7] - positions[i + 1];
    const bz = positions[i + 8] - positions[i + 2];
    normals.push([ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]);
  }
  return normals;
}

function area(positions: Float32Array): number {
  return triangleNormals(positions).reduce((sum, normal) => sum + Math.hypot(...normal) / 2, 0);
}

function segments(positions: Float32Array): number[][] {
  const result: number[][] = [];
  for (let i = 0; i < positions.length; i += 6) result.push(Array.from(positions.subarray(i, i + 6)));
  return result;
}

function block(width: number, height: number, depth: number): PlacementCell[] {
  const cells: PlacementCell[] = [];
  for (let z = 0; z < depth; z++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) cells.push([x, y, z]);
    }
  }
  return cells;
}

describe('placement preview geometry', () => {
  it('defaults to culled ghost mode and handles an empty preview', () => {
    expect(ghost).toEqual({ mode: 'ghost', cullInternal: true, cullBackFaces: true });
    for (const settings of [ghost, wire]) {
      const { faces, edges } = buildPlacementPreview([], settings);
      expect(faces).toHaveLength(0);
      expect(edges.positions).toHaveLength(0);
      expect(getVisiblePlacementEdges(edges, [0, 0, 0])).toHaveLength(0);
    }
  });

  it('deduplicates cells and winds every ghost face outward in place', () => {
    const { faces, edges } = buildPlacementPreview([[-3, 2, -5], [-3, 2, -5]], ghost);
    expect(edges.positions).toHaveLength(0);
    expect(faces).toHaveLength(12 * 9);
    const center = [-2.5, 2.5, -4.5];
    for (const [triangle, normal] of triangleNormals(faces).entries()) {
      const axis = normal.findIndex((value) => value !== 0);
      expect(axis).toBeGreaterThanOrEqual(0);
      expect(normal[axis] * (faces[triangle * 9 + axis] - center[axis])).toBe(0.5);
    }
  });

  it('removes shared ghost faces or keeps both opposing triangles as requested', () => {
    const cells = block(2, 1, 1);
    const outer = buildPlacementPreview(cells, ghost).faces;
    expect(outer).toHaveLength(12 * 9);
    expect(area(outer)).toBe(10);
    const full = buildPlacementPreview(cells, { ...ghost, cullInternal: false }).faces;
    expect(area(full)).toBe(12);
    const internalNormals = triangleNormals(full).flatMap((normal, i) => {
      const offset = i * 9;
      return full[offset] === 1 && full[offset + 3] === 1 && full[offset + 6] === 1 ? [normal[0]] : [];
    });
    expect(internalNormals.sort()).toEqual([-1, -1, 1, 1]);
  });

  it('keeps the opening in a ring and does not bridge disconnected cells', () => {
    const cells = block(3, 1, 3).filter(([x, , z]) => x !== 1 || z !== 1);
    const { faces } = buildPlacementPreview(cells, ghost);
    expect(area(faces)).toBe(32);
    for (let i = 0; i < faces.length; i += 9) {
      if (faces[i + 1] !== faces[i + 4] || faces[i + 1] !== faces[i + 7]) continue;
      const [x0, x1, x2] = [faces[i], faces[i + 3], faces[i + 6]];
      const [z0, z1, z2] = [faces[i + 2], faces[i + 5], faces[i + 8]];
      expect(Math.max(x0, x1, x2) <= 1 || Math.min(x0, x1, x2) >= 2
        || Math.max(z0, z1, z2) <= 1 || Math.min(z0, z1, z2) >= 2).toBe(true);
    }
    const ring = buildPlacementPreview(cells, wire).edges;
    expect(segments(ring.positions)).toContainEqual([1, 1, 1, 2, 1, 1]);
    const distant: PlacementCell[] = [[-100000, 0, 0], [100000, 0, 0]];
    expect(area(buildPlacementPreview(distant, ghost).faces)).toBe(12);
    expect(buildPlacementPreview(distant, wire).edges.normalMasks).toHaveLength(24);
  });

  it('merges coplanar wire seams into the twelve box edges and can expose the small-cell grid', () => {
    const cells = block(2, 1, 1);
    const { faces, edges } = buildPlacementPreview(cells, wire);
    expect(faces).toHaveLength(0);
    expect(edges.normalMasks).toHaveLength(12);
    const contour = segments(edges.positions);
    expect(contour).toContainEqual([0, 1, 1, 2, 1, 1]);
    expect(contour).not.toContainEqual([1, 0, 1, 1, 1, 1]);
    const grid = buildPlacementPreview(cells, { ...wire, cullInternal: false }).edges;
    const gridSegments = segments(grid.positions);
    expect(gridSegments).toHaveLength(20);
    expect(new Set(gridSegments.map((segment) => segment.join(','))).size).toBe(20);
    expect(gridSegments).toContainEqual([1, 0, 1, 1, 1, 1]);
  });

  it('deduplicates an edge shared by diagonal cells without losing incident normals', () => {
    const { edges } = buildPlacementPreview([[0, 0, 0], [1, 1, 0]], wire);
    const lines = segments(edges.positions);
    expect(lines).toHaveLength(23);
    const shared = lines.findIndex((segment) => segment.join(',') === '1,1,0,1,1,1');
    expect(edges.normalMasks[shared]).toBe(0b001111);
  });

  it('filters each edge against its incident face planes without rebuilding', () => {
    const cull = buildPlacementPreview([[0, 0, 0]], wire).edges;
    const all = buildPlacementPreview([[0, 0, 0]], { ...wire, cullBackFaces: false }).edges;
    const target = new Float32Array(cull.positions.length);
    const positiveX = getVisiblePlacementEdges(cull, [2, 0.5, 0.5], true, target);
    expect(positiveX.buffer).toBe(target.buffer);
    expect(segments(positiveX)).toHaveLength(4);
    expect(segments(positiveX).every((segment) => segment[0] === 1 && segment[3] === 1)).toBe(true);
    const negativeX = getVisiblePlacementEdges(cull, [-2, 0.5, 0.5], true, target);
    expect(segments(negativeX)).toHaveLength(4);
    expect(segments(negativeX).every((segment) => segment[0] === 0 && segment[3] === 0)).toBe(true);
    expect(segments(getVisiblePlacementEdges(cull, [2, 2, 2]))).toHaveLength(9);
    expect(getVisiblePlacementEdges(cull, [0.5, 0.5, 0.5])).toHaveLength(0);
    expect(getVisiblePlacementEdges(all, [0.5, 0.5, 0.5])).toBe(all.positions);
    expect(getVisiblePlacementEdges(cull, [2, 2, 2], false)).toBe(cull.positions);
  });

  it('retains exact extents while keeping a 20k+ cell block compact', () => {
    const cells = block(30, 30, 23);
    const { faces } = buildPlacementPreview(cells, ghost);
    expect(faces).toHaveLength(12 * 9);
    expect(area(faces)).toBe(2 * (30 * 30 + 30 * 23 + 30 * 23));
    const wireframe = buildPlacementPreview(cells, { ...wire, cullInternal: false }).edges;
    expect(wireframe.normalMasks).toHaveLength(12);
    expect(segments(wireframe.positions)).toContainEqual([0, 30, 23, 30, 30, 23]);
  });
});
