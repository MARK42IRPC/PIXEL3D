import { NO_MIRROR, createMirrorPositionMapper, type MirrorAxes, type MirrorPositionMapper } from './mirror';

export const CURVE_MODES = ['linear', 'bezier', 'catmull-rom'] as const;
export type CurveMode = typeof CURVE_MODES[number];
export type CurvePoint = [number, number, number];

export const CURVE_MAX_POINTS = 128;
export const CURVE_MAX_RADIUS = 6;
export const CURVE_MAX_CELLS = 20_000;
const MAX_LINE_STEPS = 8192;
const MAX_STAMP_VISITS = 250_000;
const MAX_SUBDIVISIONS = 8192;
const FLATNESS = 0.25;

export function clampCurveRadius(radius: number): number {
  return Number.isFinite(radius) ? Math.min(CURVE_MAX_RADIUS, Math.max(0, Math.round(radius))) : 0;
}

export function isCurvePoint(point: readonly number[]): boolean {
  return point.length === 3 && point.every((value) => Number.isSafeInteger(value) && Math.abs(value) <= 0x7fffffff);
}

export function sameCurvePoint(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  return a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
}

const sphereOffsets = Array.from({ length: CURVE_MAX_RADIUS + 1 }, (_, radius) => {
  const offsets: CurvePoint[] = [];
  for (let z = -radius; z <= radius; z++) {
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) {
        if (x * x + y * y + z * z <= radius * radius) offsets.push([x, y, z]);
      }
    }
  }
  return offsets;
});

export interface CurveRaster {
  cells: CurvePoint[];
  limited: boolean;
}

/** Rasterize the whole curve, or return no cells when its cost exceeds the interactive budget. */
export function rasterizeCurve(
  points: readonly (readonly [number, number, number])[],
  mode: CurveMode,
  radius: number,
  mirror: MirrorAxes | MirrorPositionMapper = NO_MIRROR,
  mirrorCenter?: readonly [number, number, number],
): CurveRaster {
  const limited = (): CurveRaster => ({ cells: [], limited: true });
  if (points.length > CURVE_MAX_POINTS || !points.every(isCurvePoint)) return limited();
  const path: CurvePoint[] = [];
  for (const point of points) {
    if (!sameCurvePoint(path[path.length - 1], point)) path.push([...point]);
  }
  if (path.length === 0) return { cells: [], limited: false };

  const centers = new Set<string>();
  const seen = new Set<string>();
  const cells: CurvePoint[] = [];
  const offsets = sphereOffsets[clampCurveRadius(radius)];
  const mirrorCopies = typeof mirror === 'function' ? mirror : createMirrorPositionMapper(mirror, mirrorCenter);
  let stampVisits = 0;
  let lineSteps = 0;
  let subdivisions = 0;

  function stamp(x: number, y: number, z: number): boolean {
    const key = `${x},${y},${z}`;
    if (centers.has(key)) return true;
    centers.add(key);
    stampVisits += offsets.length;
    if (stampVisits > MAX_STAMP_VISITS) return false;
    for (const [dx, dy, dz] of offsets) {
      const tx = x + dx, ty = y + dy, tz = z + dz;
      if (mirrorCopies) {
        for (const [mx, my, mz] of mirrorCopies(tx, ty, tz)) {
          if (!addCell(mx, my, mz)) return false;
        }
      } else if (!addCell(tx, ty, tz)) return false;
    }
    return true;
  }

  function addCell(x: number, y: number, z: number): boolean {
    const key = `${x},${y},${z}`;
    if (seen.has(key)) return true;
    if (cells.length === CURVE_MAX_CELLS) return false;
    seen.add(key);
    cells.push([x || 0, y || 0, z || 0]);
    return true;
  }

  function line(a: CurvePoint, b: CurvePoint): boolean {
    const x = Math.round(a[0]), y = Math.round(a[1]), z = Math.round(a[2]);
    const dx = Math.round(b[0]) - x, dy = Math.round(b[1]) - y, dz = Math.round(b[2]) - z;
    const steps = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
    lineSteps += steps + 1;
    if (lineSteps > MAX_LINE_STEPS) return false;
    for (let i = 0; i <= steps; i++) {
      const t = steps ? i / steps : 0;
      if (!stamp(Math.round(x + dx * t), Math.round(y + dy * t), Math.round(z + dz * t))) return false;
    }
    return true;
  }

  function cubic(a: CurvePoint, b: CurvePoint, c: CurvePoint, d: CurvePoint, depth = 0): boolean {
    if (++subdivisions > MAX_SUBDIVISIONS) return false;
    // The control polygon bounds the deviation from the chord, including collinear backtracking.
    if (distance(b, lerp(a, d, 1 / 3)) <= FLATNESS && distance(c, lerp(a, d, 2 / 3)) <= FLATNESS) {
      return line(a, d);
    }
    if (depth === 16) return false;
    const ab = lerp(a, b, 0.5), bc = lerp(b, c, 0.5), cd = lerp(c, d, 0.5);
    const abc = lerp(ab, bc, 0.5), bcd = lerp(bc, cd, 0.5);
    const middle = lerp(abc, bcd, 0.5);
    return cubic(a, ab, abc, middle, depth + 1) && cubic(middle, bcd, cd, d, depth + 1);
  }

  if (!stamp(...path[0])) return limited();
  if (mode === 'bezier' && path.length > 2) {
    // Round each corner locally using a quadratic Bezier through its edge midpoints.
    let start = lerp(path[0], path[1], 0.5);
    if (!line(path[0], start)) return limited();
    for (let i = 1; i < path.length - 1; i++) {
      const corner = path[i];
      const end = lerp(corner, path[i + 1], 0.5);
      if (!cubic(start, lerp(start, corner, 2 / 3), lerp(end, corner, 2 / 3), end)) return limited();
      start = end;
    }
    if (!line(start, path[path.length - 1])) return limited();
  } else {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if (mode === 'catmull-rom' && path.length > 2) {
        // Convert the Catmull-Rom tangents to cubic Bezier controls.
        const p = path[i - 2] ?? a, q = path[i + 1] ?? b;
        const first: CurvePoint = [a[0] + (b[0] - p[0]) / 6, a[1] + (b[1] - p[1]) / 6, a[2] + (b[2] - p[2]) / 6];
        const second: CurvePoint = [b[0] - (q[0] - a[0]) / 6, b[1] - (q[1] - a[1]) / 6, b[2] - (q[2] - a[2]) / 6];
        if (!cubic(a, first, second, b)) return limited();
      } else if (!line(a, b)) return limited();
    }
  }
  return { cells, limited: false };
}

function lerp(a: CurvePoint, b: CurvePoint, t: number): CurvePoint {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function distance(a: CurvePoint, b: CurvePoint): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
