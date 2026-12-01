import type { VoxelWorld } from '../../core/voxelWorld';
import type { RtScene, Vec3 } from './core';

/**
 * Coarse 8-voxel occupancy grid over the ray-trace region. Resolves most
 * camera rays to a small list of solid bricks, so we only run the fine DDA
 * through occupied space instead of stepping through empty air.
 */
export interface BrickGrid {
  origin: Vec3;
  size: Vec3;
  dims: [number, number, number];
  bricks: Uint8Array;
  step: number;
}

const BRICK = 8;

export function buildBrickGrid(world: VoxelWorld, regionOrigin: Vec3, regionSize: Vec3): BrickGrid {
  const dims: [number, number, number] = [
    Math.ceil(regionSize[0] / BRICK),
    Math.ceil(regionSize[1] / BRICK),
    Math.ceil(regionSize[2] / BRICK),
  ];
  const bricks = new Uint8Array(dims[0] * dims[1] * dims[2]);
  world.forEachVoxel((x, y, z) => {
    const bx = Math.floor((x - regionOrigin[0]) / BRICK);
    const by = Math.floor((y - regionOrigin[1]) / BRICK);
    const bz = Math.floor((z - regionOrigin[2]) / BRICK);
    if (bx < 0 || by < 0 || bz < 0 || bx >= dims[0] || by >= dims[1] || bz >= dims[2]) return;
    bricks[bx + dims[0] * (by + dims[1] * bz)] = 1;
  });
  return { origin: regionOrigin, size: regionSize, dims, bricks, step: BRICK };
}

export function brickAt(grid: BrickGrid, x: number, y: number, z: number): boolean {
  const bx = Math.floor((x - grid.origin[0]) / grid.step);
  const by = Math.floor((y - grid.origin[1]) / grid.step);
  const bz = Math.floor((z - grid.origin[2]) / grid.step);
  if (bx < 0 || by < 0 || bz < 0 || bx >= grid.dims[0] || by >= grid.dims[1] || bz >= grid.dims[2]) {
    return false;
  }
  return grid.bricks[bx + grid.dims[0] * (by + grid.dims[1] * bz)] === 1;
}

export interface BrickHit {
  min: Vec3;
  max: Vec3;
  normal: Vec3;
}

export function skipEmptyBricks(
  grid: BrickGrid,
  origin: Vec3,
  direction: Vec3,
  startT: number,
  maxT: number,
): number | null {
  const bounds = intersectBox(origin, direction, grid.origin, [
    grid.origin[0] + grid.size[0],
    grid.origin[1] + grid.size[1],
    grid.origin[2] + grid.size[2],
  ]);
  if (!bounds) return null;
  let t = Math.max(startT, bounds.tMin);
  const end = Math.min(maxT, bounds.tMax);
  if (t > end) return null;

  const [nx, ny, nz] = grid.dims;
  const pick = (t2: number): [number, number, number] | null => {
    const px = origin[0] + direction[0] * t2;
    const py = origin[1] + direction[1] * t2;
    const pz = origin[2] + direction[2] * t2;
    const bx = Math.floor((px - grid.origin[0]) / grid.step);
    const by = Math.floor((py - grid.origin[1]) / grid.step);
    const bz = Math.floor((pz - grid.origin[2]) / grid.step);
    if (bx < 0 || by < 0 || bz < 0 || bx >= nx || by >= ny || bz >= nz) return null;
    return [bx, by, bz];
  };

  for (let guard = 0; guard < 512; guard++) {
    const cell = pick(t);
    if (!cell) return null;
    if (grid.bricks[cell[0] + nx * (cell[1] + ny * cell[2])] === 1) return t;
    // March to the far side of this empty brick, then re-sample.
    const far = brickExitT(grid, origin, direction, t, cell);
    if (far === null || far <= t) return null;
    t = far + 1e-4;
    if (t > end) return null;
  }
  return null;
}

function brickExitT(grid: BrickGrid, origin: Vec3, direction: Vec3, t: number, cell: [number, number, number]): number | null {
  const min: Vec3 = [
    grid.origin[0] + cell[0] * grid.step,
    grid.origin[1] + cell[1] * grid.step,
    grid.origin[2] + cell[2] * grid.step,
  ];
  const max: Vec3 = [min[0] + grid.step, min[1] + grid.step, min[2] + grid.step];
  let exit = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(direction[axis]) < 1e-9) continue;
    const plane = direction[axis] > 0 ? max[axis] : min[axis];
    const candidate = (plane - origin[axis]) / direction[axis];
    if (candidate > t && candidate < exit) exit = candidate;
  }
  return Number.isFinite(exit) ? exit : null;
}

/** DDA over the brick grid; empty bricks are skipped in one step. */
export function traceBricks(grid: BrickGrid, origin: Vec3, direction: Vec3): BrickHit | null {
  const bounds = intersectBox(origin, direction, grid.origin, [
    grid.origin[0] + grid.size[0],
    grid.origin[1] + grid.size[1],
    grid.origin[2] + grid.size[2],
  ]);
  if (!bounds) return null;

  const start = bounds.tMin + 1e-5;
  const end = bounds.tMax;
  let px = origin[0] + direction[0] * start;
  let py = origin[1] + direction[1] * start;
  let pz = origin[2] + direction[2] * start;
  let bx = Math.floor((px - grid.origin[0]) / grid.step);
  let by = Math.floor((py - grid.origin[1]) / grid.step);
  let bz = Math.floor((pz - grid.origin[2]) / grid.step);
  const [nx, ny, nz] = grid.dims;
  bx = Math.min(nx - 1, Math.max(0, bx));
  by = Math.min(ny - 1, Math.max(0, by));
  bz = Math.min(nz - 1, Math.max(0, bz));

  const stepX = direction[0] > 0 ? 1 : direction[0] < 0 ? -1 : 0;
  const stepY = direction[1] > 0 ? 1 : direction[1] < 0 ? -1 : 0;
  const stepZ = direction[2] > 0 ? 1 : direction[2] < 0 ? -1 : 0;
  const deltaX = stepX === 0 ? Infinity : Math.abs(grid.step / direction[0]);
  const deltaY = stepY === 0 ? Infinity : Math.abs(grid.step / direction[1]);
  const deltaZ = stepZ === 0 ? Infinity : Math.abs(grid.step / direction[2]);

  const nextBoundary = (cell: number, sign: number, axisOrigin: number): number => {
    const boundary = axisOrigin + (cell + (sign > 0 ? 1 : 0)) * grid.step;
    return boundary;
  };
  let planeX = nextBoundary(bx, stepX, grid.origin[0]);
  let planeY = nextBoundary(by, stepY, grid.origin[1]);
  let planeZ = nextBoundary(bz, stepZ, grid.origin[2]);
  let tX = stepX === 0 ? Infinity : (planeX - origin[0]) / direction[0];
  let tY = stepY === 0 ? Infinity : (planeY - origin[1]) / direction[1];
  let tZ = stepZ === 0 ? Infinity : (planeZ - origin[2]) / direction[2];
  while (tX < start) tX += deltaX;
  while (tY < start) tY += deltaY;
  while (tZ < start) tZ += deltaZ;

  let normal: Vec3 = [-Math.sign(direction[0]), 0, 0];
  for (let guard = 0; guard < 2048; guard++) {
    if (bx < 0 || by < 0 || bz < 0 || bx >= nx || by >= ny || bz >= nz) return null;
    if (grid.bricks[bx + nx * (by + ny * bz)] === 1) {
      const min: Vec3 = [
        grid.origin[0] + bx * grid.step,
        grid.origin[1] + by * grid.step,
        grid.origin[2] + bz * grid.step,
      ];
      const max: Vec3 = [min[0] + grid.step, min[1] + grid.step, min[2] + grid.step];
      if (entryAxis(tX, tY, tZ) === 0) normal = [-stepX, 0, 0];
      else if (entryAxis(tX, tY, tZ) === 1) normal = [0, -stepY, 0];
      else normal = [0, 0, -stepZ];
      return { min, max, normal };
    }
    if (tX < tY && tX < tZ) {
      if (tX > end) return null;
      bx += stepX; tX += deltaX; normal = [-stepX, 0, 0];
    } else if (tY < tZ) {
      if (tY > end) return null;
      by += stepY; tY += deltaY; normal = [0, -stepY, 0];
    } else {
      if (tZ > end) return null;
      bz += stepZ; tZ += deltaZ; normal = [0, 0, -stepZ];
    }
  }
  return null;
}

export function intersectBox(origin: Vec3, direction: Vec3, min: Vec3, max: Vec3): { tMin: number; tMax: number } | null {
  let tMin = 0;
  let tMax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis];
    const d = direction[axis];
    const lo = min[axis];
    const hi = max[axis];
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return null;
      continue;
    }
    const t1 = (lo - o) / d;
    const t2 = (hi - o) / d;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
    if (tMin > tMax) return null;
  }
  return { tMin, tMax };
}

function entryAxis(a: number, b: number, c: number): number {
  if (a <= b && a <= c) return 0;
  if (b <= c) return 1;
  return 2;
}
