import type { ProjectData } from '../serialize';
import { VoxelWorld, type VoxelBounds } from '../voxelWorld';

export interface SplitPart {
  /** 1-based sequence index in deterministic order. */
  index: number;
  /** Zero-padded suffix such as "01" (or "001" for >= 100 parts). */
  tag: string;
  /** Number of non-air voxels in this island. */
  voxelCount: number;
  /** Inclusive world-space voxel bounds of this island. */
  bounds: VoxelBounds;
  /** Isolated project preserving world coordinates, materials, hotbar, and settings. */
  project: ProjectData;
}

const NEIGHBORS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * Splits a project into 6-connected voxel islands.
 *
 * Each island keeps its original world coordinates so that importing all parts
 * into Blender / Unity / three.js reassembles the scene in-place without manual
 * alignment, while letting every part bake its own independent UV atlas and
 * lightmap.
 *
 * Ordering is deterministic: larger islands come first, with ties broken by
 * minimum world coordinate (minY, minX, minZ).
 */
export function splitProjectByIslands(project: ProjectData): SplitPart[] {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const mats: number[] = [];

  project.world.forEachVoxel((x, y, z, material) => {
    xs.push(x);
    ys.push(y);
    zs.push(z);
    mats.push(material);
  });

  const total = xs.length;
  if (total === 0) return [];

  const indexByCoord = new Map<string, number>();
  for (let i = 0; i < total; i++) {
    indexByCoord.set(`${xs[i]},${ys[i]},${zs[i]}`, i);
  }

  const visited = new Uint8Array(total);
  const queue: number[] = [];

  interface RawIsland {
    indices: number[];
    bounds: VoxelBounds;
  }
  const raw: RawIsland[] = [];

  for (let start = 0; start < total; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    queue.length = 0;
    queue.push(start);
    let head = 0;
    const indices: number[] = [];
    let minX = xs[start], minY = ys[start], minZ = zs[start];
    let maxX = xs[start], maxY = ys[start], maxZ = zs[start];

    while (head < queue.length) {
      const current = queue[head++];
      indices.push(current);
      const cx = xs[current];
      const cy = ys[current];
      const cz = zs[current];
      if (cx < minX) minX = cx;
      if (cy < minY) minY = cy;
      if (cz < minZ) minZ = cz;
      if (cx > maxX) maxX = cx;
      if (cy > maxY) maxY = cy;
      if (cz > maxZ) maxZ = cz;

      for (const [dx, dy, dz] of NEIGHBORS) {
        const next = indexByCoord.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (next === undefined || visited[next]) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }

    raw.push({
      indices,
      bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    });
  }

  raw.sort(
    (a, b) =>
      b.indices.length - a.indices.length ||
      a.bounds.min[1] - b.bounds.min[1] ||
      a.bounds.min[0] - b.bounds.min[0] ||
      a.bounds.min[2] - b.bounds.min[2],
  );

  const digits = Math.max(2, String(raw.length).length);
  return raw.map((island, i) => {
    const index = i + 1;
    const tag = String(index).padStart(digits, '0');
    const world = new VoxelWorld();
    for (const idx of island.indices) {
      world.set(xs[idx], ys[idx], zs[idx], mats[idx]);
    }
    return {
      index,
      tag,
      voxelCount: island.indices.length,
      bounds: island.bounds,
      project: {
        name: `${project.name}-${tag}`,
        settings: { ...project.settings },
        materials: project.materials,
        hotbar: project.hotbar,
        world,
      },
    };
  });
}

/** Formats a sequential part filename such as `scene-01-baked.glb` or `scene-01.glb`. */
export function formatSplitFilename(base: string, tag: string, suffix: string, ext: string): string {
  return `${base}-${tag}${suffix}.${ext}`;
}
