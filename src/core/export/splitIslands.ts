import { getEmptyMarkerPosition, type Connectivity, type EmptyMarker } from '../markers';
import type { ProjectData } from '../serialize';
import { CHUNK_SIZE } from '../constants';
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

export function assertMarkerExportIsland({ world, markers, settings }: Pick<ProjectData, 'world' | 'markers'> & Partial<Pick<ProjectData, 'settings'>>): void {
  if (!markers?.origin && !markers?.empties.length) return;
  if (!world.voxelCount) throw new Error('存在场景标记时，导出至少需要一个体素（当前没有体素）');
  const connectivity = settings?.connectivity;
  if (connectivity === 'floating') return;

  const neighbors = neighborsFor(connectivity);
  const chunk = world.chunks.values().next().value!;
  const first = chunk.material.findIndex((material) => material !== 0);
  const side = CHUNK_SIZE;
  const seed: [number, number, number] = [
    chunk.cx * side + first % side,
    chunk.cy * side + Math.floor(first / side) % side,
    chunk.cz * side + Math.floor(first / (side * side)),
  ];
  const visited = new Set([seed.join(',')]);
  const pending = [seed];
  while (pending.length) {
    const [x, y, z] = pending.pop()!;
    for (const [dx, dy, dz] of neighbors) {
      const nx = x + dx, ny = y + dy, nz = z + dz;
      if (!world.get(nx, ny, nz)) continue;
      const key = `${nx},${ny},${nz}`;
      if (visited.has(key)) continue;
      visited.add(key);
      pending.push([nx, ny, nz]);
    }
  }
  if (visited.size !== world.voxelCount) throw new Error('存在场景标记时，导出要求恰好一个六面连通的体素孤岛（当前有多个孤岛）');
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
 * Connectivity rule for marked-asset export. Faces joins through shared
 * faces only, edges also joins pieces that merely share an edge, and floating
 * skips the check entirely (handled by the caller).
 */
function neighborsFor(connectivity: Connectivity | undefined): ReadonlyArray<readonly [number, number, number]> {
  if (connectivity !== 'edges') return NEIGHBORS;
  const edges: Array<readonly [number, number, number]> = [];
  for (const a of [-1, 0, 1]) {
    for (const b of [-1, 0, 1]) {
      for (const c of [-1, 0, 1]) {
        if (a === 0 && b === 0 && c === 0) continue;
        if ((a === 0 ? 0 : 1) + (b === 0 ? 0 : 1) + (c === 0 ? 0 : 1) <= 2) edges.push([a, b, c]);
      }
    }
  }
  return edges;
}

interface RawIsland {
  indices: number[];
  bounds: VoxelBounds;
  firstCell: number;
}

/** Shared selection order for diagnostics and export; floating still splits by faces. */
export function collectVoxelIslands(
  xs: number[], ys: number[], zs: number[], indexByCoord: Map<string, number>, connectivity?: Connectivity,
): RawIsland[] {
  const neighbors = neighborsFor(connectivity);
  const total = xs.length;
  const visited = new Uint8Array(total);
  const queue: number[] = [];
  const raw: RawIsland[] = [];
  const compareCells = (a: number, b: number) => ys[a] - ys[b] || xs[a] - xs[b] || zs[a] - zs[b];

  for (let start = 0; start < total; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    queue.length = 0;
    queue.push(start);
    let head = 0;
    const indices: number[] = [];
    let firstCell = start;
    let minX = xs[start], minY = ys[start], minZ = zs[start];
    let maxX = xs[start], maxY = ys[start], maxZ = zs[start];

    while (head < queue.length) {
      const current = queue[head++];
      indices.push(current);
      if (compareCells(current, firstCell) < 0) firstCell = current;
      const cx = xs[current];
      const cy = ys[current];
      const cz = zs[current];
      if (cx < minX) minX = cx;
      if (cy < minY) minY = cy;
      if (cz < minZ) minZ = cz;
      if (cx > maxX) maxX = cx;
      if (cy > maxY) maxY = cy;
      if (cz > maxZ) maxZ = cz;

      for (const [dx, dy, dz] of neighbors) {
        const next = indexByCoord.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (next === undefined || visited[next]) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }

    raw.push({
      indices,
      firstCell,
      bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    });
  }

  raw.sort(
    (a, b) =>
      b.indices.length - a.indices.length ||
      a.bounds.min[1] - b.bounds.min[1] ||
      a.bounds.min[0] - b.bounds.min[0] ||
      a.bounds.min[2] - b.bounds.min[2] ||
      compareCells(a.firstCell, b.firstCell),
  );

  return raw;
}

export function islandTag(index: number, count: number): string {
  return String(index).padStart(Math.max(2, String(count).length), '0');
}

/** Preserves world coordinates and original numbering, even for a subset. */
export function splitProjectByIslands(project: ProjectData, selection?: ReadonlySet<number>): SplitPart[] {
  const xs: number[] = [], ys: number[] = [], zs: number[] = [], mats: number[] = [];
  const indexByCoord = new Map<string, number>();
  project.world.forEachVoxel((x, y, z, material) => {
    indexByCoord.set(`${x},${y},${z}`, xs.length);
    xs.push(x); ys.push(y); zs.push(z); mats.push(material);
  });
  const raw = collectVoxelIslands(xs, ys, zs, indexByCoord, project.settings.connectivity);
  for (const index of selection ?? []) {
    if (!Number.isSafeInteger(index) || index < 1 || index > raw.length) {
      throw new Error(`--parts 孤岛编号 ${index} 越界（工程共 ${raw.length} 个孤岛）`);
    }
  }
  if (!raw.length) return [];
  const markers = project.markers;
  const emptiesByIsland = new Map<number, EmptyMarker[]>();
  for (const marker of markers?.empties ?? []) {
    const [x, y, z] = marker.cell;
    let closestIsland = 0;
    let bestDistance = Infinity;
    // Voxel and marker centers have the same half-cell offset, which cancels.
    for (let i = 0; raw.length > 1 && i < raw.length && bestDistance > 0; i++) {
      const { bounds: { min, max }, indices } = raw[i];
      const dx = Math.max(min[0] - x, 0, x - max[0]);
      const dy = Math.max(min[1] - y, 0, y - max[1]);
      const dz = Math.max(min[2] - z, 0, z - max[2]);
      if (dx * dx + dy * dy + dz * dz >= bestDistance) continue;
      for (const idx of indices) {
        const dx = xs[idx] - x, dy = ys[idx] - y, dz = zs[idx] - z;
        const distance = dx * dx + dy * dy + dz * dz;
        if (distance < bestDistance) {
          bestDistance = distance;
          closestIsland = i;
          if (distance === 0) break;
        }
      }
    }
    const empties = emptiesByIsland.get(closestIsland);
    if (empties) empties.push(marker);
    else emptiesByIsland.set(closestIsland, [marker]);
  }

  return raw.flatMap((island, i) => {
    const index = i + 1;
    if (selection && !selection.has(index)) return [];
    const tag = islandTag(index, raw.length);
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
        ...(markers && { markers: { ...markers, empties: emptiesByIsland.get(i) ?? [] } }),
      },
    };
  });
}

/** Formats a sequential part filename such as `scene-01-baked.glb` or `scene-01.glb`. */
export function formatSplitFilename(base: string, tag: string, suffix: string, ext: string): string {
  return `${base}-${tag}${suffix}.${ext}`;
}
