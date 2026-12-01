import { fbm2, valueNoise2 } from './noise';

/**
 * Heightmap helpers shared by the terrain ops and the analysis tools.
 *
 * A heightmap is a plain `number[][]` indexed `[x][z]` in world coordinates so
 * it can be serialized into a CLI reply without a custom codec.
 */

export type Heightmap = number[][];
export type Mask = boolean[][];

export function heightmapSize(heightmap: Heightmap): { width: number; depth: number } {
  return { width: heightmap.length, depth: heightmap[0]?.length ?? 0 };
}

/** Builds a heightmap whose `[x][z]` indices are world coordinates within `shape`. */
export function makeHeightmap(
  shape: readonly [number, number],
  fill: (x: number, z: number) => number,
): Heightmap {
  const [width, depth] = shape;
  const out: Heightmap = new Array(width);
  for (let x = 0; x < width; x++) {
    const column: number[] = new Array(depth);
    for (let z = 0; z < depth; z++) column[z] = fill(x, z);
    out[x] = column;
  }
  return out;
}

/** A boolean mask of `shape` where `test` returns true. */
export function makeMask(
  shape: readonly [number, number],
  test: (x: number, z: number) => boolean,
): Mask {
  const [width, depth] = shape;
  const out: Mask = new Array(width);
  for (let x = 0; x < width; x++) {
    const column: boolean[] = new Array(depth);
    for (let z = 0; z < depth; z++) column[z] = test(x, z);
    out[x] = column;
  }
  return out;
}

export function maskContains(mask: Mask, x: number, z: number): boolean {
  const column = mask[x];
  if (!column) return false;
  return column[z] === true;
}

export function maskCount(mask: Mask): number {
  let total = 0;
  for (const column of mask) {
    for (const value of column) if (value) total += 1;
  }
  return total;
}

/** Signed distance in cells from the nearest mask edge (positive inside). */
export function maskDistance(mask: Mask, x: number, z: number): number {
  if (!maskContains(mask, x, z)) return -1;
  let distance = 0;
  while (distance < 64) {
    distance += 1;
    for (let ox = -distance; ox <= distance; ox++) {
      for (let oz = -distance; oz <= distance; oz++) {
        if (Math.max(Math.abs(ox), Math.abs(oz)) !== distance) continue;
        if (!maskContains(mask, x + ox, z + oz)) return distance - 1;
      }
    }
  }
  return distance;
}

/**
 * Straight depth per column: the exact pond-bed profile, 1 at the shore.
 * `steepness` shapes the bowl; 1 is a cone, 2 a rounded bowl.
 */
export function pondDepth(mask: Mask, x: number, z: number, maxDepth: number, steepness = 1.6): number {
  return pondDepthFromDistance(maskDistance(mask, x, z), maxDepth, steepness);
}

/** All Chebyshev distances in two linear passes, including the outside edge. */
export function maskDistances(mask: Mask): Heightmap {
  const width = mask.length;
  const depth = mask[0]?.length ?? 0;
  const distances = makeHeightmap([width, depth], (x, z) => mask[x][z] ? Math.min(x + 1, z + 1, width - x, depth - z) : 0);
  for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) {
    let best = distances[x][z];
    for (let dz = -1; dz <= 1; dz++) best = Math.min(best, 1 + (distances[x - 1]?.[z + dz] ?? 0));
    distances[x][z] = Math.min(best, 1 + (distances[x][z - 1] ?? 0));
  }
  for (let x = width - 1; x >= 0; x--) for (let z = depth - 1; z >= 0; z--) {
    let best = distances[x][z];
    for (let dz = -1; dz <= 1; dz++) best = Math.min(best, 1 + (distances[x + 1]?.[z + dz] ?? 0));
    distances[x][z] = Math.min(best, 1 + (distances[x][z + 1] ?? 0));
  }
  return distances.map((column) => column.map((value) => value - 1));
}

export function pondDepthFromDistance(distance: number, maxDepth: number, steepness = 1.6): number {
  if (distance < 0) return 0;
  const t = Math.min(1, distance / Math.max(1, maxDepth * steepness));
  return Math.max(1, Math.round(maxDepth * Math.pow(t, 1 / steepness)));
}

/** Gentle rolling terrain: amplitude in cells around `base`. */
export function rollingHeight(
  shape: readonly [number, number],
  base: number,
  options: { amplitude?: number; scale?: number; seed?: number; octaves?: number } = {},
): Heightmap {
  const { amplitude = 2, scale = 18, seed = 1, octaves = 4 } = options;
  return makeHeightmap(shape, (x, z) =>
    Math.round(base + (fbm2(x / scale, z / scale, seed, octaves, 0.5) - 0.5) * 2 * amplitude));
}

/** Deterministic per-column jitter in [-1, 1] with a given feature size. */
export function jitter(shape: readonly [number, number], scale: number, seed: number): Heightmap {
  return makeHeightmap(shape, (x, z) => valueNoise2(x / scale, z / scale, seed) * 2 - 1);
}

/** 4-neighbour blob noise, used to scatter props in clumps instead of evenly. */
export function clumpNoise(shape: readonly [number, number], scale: number, seed: number): Heightmap {
  return makeHeightmap(shape, (x, z) => fbm2(x / scale, z / scale, seed, 3, 0.6));
}
