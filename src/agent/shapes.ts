import type { Box3, Vec3 } from './geometry';
import { normalizeBox } from './geometry';
import { fbm3, valueNoise3 } from './noise';

/**
 * Cell generators for the operation vocabulary.
 *
 * Every generator yields integer world cells in a deterministic order and never
 * touches the world, so an operation can be previewed, counted or dry-run
 * before it writes anything.
 */

export type Axis = 0 | 1 | 2;

export interface OrganicShape {
  /** 0 keeps a clean analytic shape; 1 erodes/extends by roughly one cell. */
  noise?: number;
  /** Noise feature size in cells. */
  noiseScale?: number;
  seed?: number;
  hollow?: boolean;
}

export function* boxCells(box: Box3, hollow = false): Generator<Vec3> {
  for (let x = box.min[0]; x <= box.max[0]; x++) {
    for (let y = box.min[1]; y <= box.max[1]; y++) {
      for (let z = box.min[2]; z <= box.max[2]; z++) {
        if (hollow) {
          const onShell = x === box.min[0] || x === box.max[0]
            || y === box.min[1] || y === box.max[1]
            || z === box.min[2] || z === box.max[2];
          if (!onShell) continue;
        }
        yield [x, y, z];
      }
    }
  }
}

export function* ellipsoidCells(
  center: Vec3,
  radii: Vec3,
  options: OrganicShape = {},
): Generator<Vec3> {
  const [cx, cy, cz] = center;
  const [rx, ry, rz] = radii;
  if (rx <= 0 || ry <= 0 || rz <= 0) throw new Error('ellipsoid 半径必须大于 0');
  const noise = clamp01(options.noise ?? 0);
  const scale = options.noiseScale ?? 3;
  const seed = options.seed ?? 1;
  const hollow = options.hollow ?? false;
  const reach = 1 + noise;
  const hollowStart = hollow ? 1 - Math.max(1 / Math.max(rx, ry, rz), 0.12) : -1;

  for (let x = Math.floor(cx - rx * reach); x <= Math.ceil(cx + rx * reach); x++) {
    for (let y = Math.floor(cy - ry * reach); y <= Math.ceil(cy + ry * reach); y++) {
      for (let z = Math.floor(cz - rz * reach); z <= Math.ceil(cz + rz * reach); z++) {
        const dx = (x + 0.5 - cx) / rx;
        const dy = (y + 0.5 - cy) / ry;
        const dz = (z + 0.5 - cz) / rz;
        let q = dx * dx + dy * dy + dz * dz;
        if (noise > 0) {
          const n = fbm3(x / scale, y / scale, z / scale, seed, 3, 0.55);
          q += (n - 0.5) * noise * 0.75;
        }
        if (q > 1) continue;
        if (hollow && q < hollowStart * hollowStart) continue;
        yield [x, y, z];
      }
    }
  }
}

export function* sphereCells(
  center: Vec3,
  radius: number,
  options: OrganicShape = {},
): Generator<Vec3> {
  yield* ellipsoidCells(center, [radius, radius, radius], options);
}

export interface CapsuleShape extends OrganicShape {
  /** Radius of the far end; equal to `radius` for a straight cylinder. */
  topRadius?: number;
  /** Optional hollow core radius (produces a tube/ring without erasing interior geometry). */
  innerRadius?: number;
}

export function* cylinderCells(
  base: Vec3,
  radius: number,
  height: number,
  axis: Axis = 1,
  options: CapsuleShape = {},
): Generator<Vec3> {
  const topRadius = options.topRadius ?? radius;
  const innerRadius = Math.max(0, options.innerRadius ?? 0);
  const noise = clamp01(options.noise ?? 0);
  const seed = options.seed ?? 1;
  const a1 = (axis + 1) % 3 as Axis;
  const a2 = (axis + 2) % 3 as Axis;
  const from = Math.round(base[axis]);
  const steps = Math.max(1, Math.round(height));
  for (let step = 0; step < steps; step++) {
    const t = steps === 1 ? 0 : step / (steps - 1);
    const r = radius + (topRadius - radius) * t;
    const inner = innerRadius > 0 && radius > 0 ? innerRadius * (r / radius) : 0;
    const center: Vec3 = [base[0], base[1], base[2]];
    center[axis] = from + step;
    for (let u = Math.floor(-r - 1); u <= Math.ceil(r + 1); u++) {
      for (let v = Math.floor(-r - 1); v <= Math.ceil(r + 1); v++) {
        const dist = Math.hypot(u, v);
        if (inner > 0 && dist < inner) continue;
        const du = u / Math.max(r, 0.25);
        const dv = v / Math.max(r, 0.25);
        let q = du * du + dv * dv;
        if (noise > 0) {
          q += (valueNoise3(
            (center[a1] + u) / 2.5,
            (center[a2] + v) / 2.5,
            center[axis] / 2.5,
            seed,
          ) - 0.5) * noise;
        }
        if (q > 1) continue;
        const cell: Vec3 = [0, 0, 0];
        cell[axis] = center[axis];
        cell[a1] = center[a1] + u;
        cell[a2] = center[a2] + v;
        yield cell;
      }
    }
  }
}

export function* coneCells(
  base: Vec3,
  radius: number,
  topRadius: number,
  height: number,
  axis: Axis = 1,
  options: CapsuleShape = {},
): Generator<Vec3> {
  yield* cylinderCells(base, radius, height, axis, { ...options, topRadius });
}

/**
 * Thick straight segment. Walks voxel boundary crossings one axis at a time, so the
 * resulting cells are always 6-connected: a diagonal-only line looks fine but
 * exports as two pieces, breaks the connectivity check, and lets flower heads
 * detach from their stems.
 */
export function* lineCells(from: Vec3, to: Vec3, radius: number): Generator<Vec3> {
  const reach = Math.ceil(Math.max(radius, 0.5));
  const seen = new Set<string>();
  const stamp = function* (cx: number, cy: number, cz: number): Generator<Vec3> {
    for (let ox = -reach; ox <= reach; ox++) {
      for (let oy = -reach; oy <= reach; oy++) {
        for (let oz = -reach; oz <= reach; oz++) {
          if (ox * ox + oy * oy + oz * oz > radius * radius) continue;
          const x = cx + ox;
          const y = cy + oy;
          const z = cz + oz;
          const key = `${x},${y},${z}`;
          if (seen.has(key)) continue;
          seen.add(key);
          yield [x, y, z];
        }
      }
    }
  };

  const start = from.map(Math.round) as Vec3;
  const end = to.map(Math.round) as Vec3;
  if (![...start, ...end].every(Number.isSafeInteger) || !Number.isFinite(radius) || radius < 0) {
    throw new Error('无效线段');
  }
  // Canonical direction makes ties independent of which endpoint was supplied first.
  const firstDifference = start.findIndex((value, axis) => value !== end[axis]);
  if (firstDifference >= 0 && start[firstDifference] > end[firstDifference]) {
    for (let axis = 0; axis < 3; axis++) [start[axis], end[axis]] = [end[axis], start[axis]];
  }
  const delta = end.map((value, axis) => value - start[axis]);
  const distance = delta.map(Math.abs);
  const steps = [0, 0, 0];
  yield* stamp(...start);
  for (let remaining = distance[0] + distance[1] + distance[2]; remaining > 0; remaining--) {
    let next = -1;
    for (let axis = 0; axis < 3; axis++) {
      if (steps[axis] >= distance[axis]) continue;
      if (next < 0 || (2 * steps[axis] + 1) * distance[next] < (2 * steps[next] + 1) * distance[axis]) next = axis;
    }
    start[next] += Math.sign(delta[next]);
    steps[next]++;
    yield* stamp(...start);
  }
}

/** One-cell-thick disc or ring lying in the plane perpendicular to `axis`. */
export function* discCells(
  center: Vec3,
  radius: number,
  axis: Axis = 1,
  edgeNoise = 0,
  seed = 1,
  innerRadius = 0,
): Generator<Vec3> {
  const a1 = (axis + 1) % 3 as Axis;
  const a2 = (axis + 2) % 3 as Axis;
  const reach = Math.ceil(radius + edgeNoise);
  const inner = Math.max(0, innerRadius);
  for (let u = -reach; u <= reach; u++) {
    for (let v = -reach; v <= reach; v++) {
      const dist = Math.hypot(u, v);
      if (inner > 0 && dist < inner) continue;
      const edge = radius + (edgeNoise > 0
        ? (valueNoise3(u * 0.7, v * 0.7, seed, seed) - 0.5) * edgeNoise * 2
        : 0);
      if (dist > edge) continue;
      const cell: Vec3 = [center[0], center[1], center[2]];
      cell[a1] = center[a1] + u;
      cell[a2] = center[a2] + v;
      yield cell;
    }
  }
}

export type WedgeFacing = '+x' | '-x' | '+z' | '-z';

/**
 * Right-angled ramp / sloped armor block filling `box`.
 * `facing` points down the slope (the thin edge); the opposite side rises to
 * full height. Set `invert: true` for an underside bevel / chin slope.
 */
export function* wedgeCells(box: Box3, facing: WedgeFacing, invert = false): Generator<Vec3> {
  const [minX, minY, minZ] = box.min;
  const [maxX, maxY, maxZ] = box.max;
  const axis: 0 | 2 = facing === '+x' || facing === '-x' ? 0 : 2;
  const positive = facing === '+x' || facing === '+z';
  const run = Math.max(1, box.max[axis] - box.min[axis] + 1);
  const rise = Math.max(1, maxY - minY + 1);
  for (let x = minX; x <= maxX; x++) {
    for (let z = minZ; z <= maxZ; z++) {
      const coord = axis === 0 ? x : z;
      // u = 0 at the tall back edge, u = 1 at the thin front edge.
      const u = positive
        ? (coord - box.min[axis]) / run
        : (box.max[axis] - coord) / run;
      const height = Math.max(1, Math.min(rise, Math.round(rise * (1 - u))));
      if (invert) {
        for (let y = maxY - height + 1; y <= maxY; y++) yield [x, y, z];
      } else {
        for (let y = minY; y < minY + height; y++) yield [x, y, z];
      }
    }
  }
}

export function boxCellsArray(box: Box3): Vec3[] {
  return Array.from(boxCells(box));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}
