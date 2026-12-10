import { isCurvePoint, type CurvePoint } from './curve';
import type { MirrorPositionMapper } from './mirror';

export const TRIANGLE_MAX_THICKNESS = 12;
export const TRIANGLE_MAX_CELLS = 50_000;
const MAX_VISITS = 350_000;
const EPSILON = 1e-8;
const AXES: CurvePoint[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

type TriangleRaster = { cells: CurvePoint[]; limited: boolean; degenerate: boolean };
const sub = (a: CurvePoint, b: CurvePoint): CurvePoint => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: CurvePoint, b: CurvePoint): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: CurvePoint, b: CurvePoint): CurvePoint => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const l1 = (a: CurvePoint) => Math.abs(a[0]) + Math.abs(a[1]) + Math.abs(a[2]);

/** Rasterize the solid triangular prism using voxel/prism interior overlap. */
export function rasterizeTriangle(points: readonly CurvePoint[], thickness = 1, mirror?: MirrorPositionMapper | null): TriangleRaster {
  const limited = (): TriangleRaster => ({ cells: [], limited: true, degenerate: false });
  if (points.length !== 3 || !points.every(isCurvePoint)) return { cells: [], limited: false, degenerate: true };
  if (!Number.isInteger(thickness) || thickness < 1 || thickness > TRIANGLE_MAX_THICKNESS) return limited();
  const origin = points[0];
  const a = sub(points[1], origin), b = sub(points[2], origin);
  if (Math.max(...a.map(Math.abs), ...b.map(Math.abs)) > MAX_VISITS) return limited();
  const n = cross(a, b);
  const length = Math.hypot(...n);
  if (length === 0) return { cells: [], limited: false, degenerate: true };

  // Project along the dominant normal axis, avoiding a full 3D bounding-box scan.
  const dominant = n.reduce((axis, value, i) => Math.abs(value) > Math.abs(n[axis]) ? i : axis, 0);
  const [u, v] = [0, 1, 2].filter((axis) => axis !== dominant);
  const normal = n.map((value) => value / length * Math.sign(n[dominant])) as CurvePoint;
  // Even thicknesses have a deterministic half-cell bias, independent of point winding.
  const shift: CurvePoint = [0, 0, 0];
  if (thickness % 2 === 0) shift[dominant] = 0.5;
  const half = thickness / 2;

  // SAT: the three box faces, all prism faces, and cross products of their edges.
  const edges = [a, sub(b, a), b];
  const testAxes = [...AXES, normal, ...edges.map((edge) => cross(edge, normal)),
    ...[...edges, normal].flatMap((edge) => AXES.map((axis) => cross(edge, axis)))];
  const slabs = testAxes.flatMap((axis) => {
    const size = Math.hypot(...axis);
    if (size <= EPSILON) return [];
    const direction = axis.map((value) => value / size) as CurvePoint;
    const x = dot(direction, a), y = dot(direction, b);
    const reach = half * Math.abs(dot(direction, normal)) + 0.5 * l1(direction);
    const center = dot(direction, shift);
    return [{ direction, min: Math.min(0, x, y) - reach + center, max: Math.max(0, x, y) + reach + center }];
  });
  const min = (axis: number) => Math.floor(slabs[axis].min + EPSILON) + 1;
  const max = (axis: number) => Math.ceil(slabs[axis].max - EPSILON) - 1;
  if ((max(u) - min(u) + 1) * (max(v) - min(v) + 1) > MAX_VISITS) return limited();
  const reach = (half + 0.5 * l1(normal)) / normal[dominant];
  const p: CurvePoint = [0, 0, 0];
  const cells: CurvePoint[] = [];
  const seen = new Set<string>();
  let visits = 0;
  for (p[v] = min(v); p[v] <= max(v); p[v]++) {
    for (p[u] = min(u); p[u] <= max(u); p[u]++) {
      const center = shift[dominant] - (normal[u] * p[u] + normal[v] * p[v]) / normal[dominant];
      const lo = Math.max(min(dominant), Math.floor(center - reach + EPSILON) + 1);
      const hi = Math.min(max(dominant), Math.ceil(center + reach - EPSILON) - 1);
      for (p[dominant] = lo; p[dominant] <= hi; p[dominant]++) {
        if (++visits > MAX_VISITS) return limited();
        if (slabs.some(({ direction, min, max }) => {
          const d = dot(direction, p);
          return d <= min + EPSILON || d >= max - EPSILON;
        })) continue;
        const cell: CurvePoint = [origin[0] + p[0], origin[1] + p[1], origin[2] + p[2]];
        for (const copy of mirror ? mirror(...cell) : [cell]) {
          const key = copy.join(',');
          if (seen.has(key)) continue;
          if (cells.length >= TRIANGLE_MAX_CELLS) return limited();
          seen.add(key);
          cells.push(copy);
        }
      }
    }
  }
  return { cells, limited: false, degenerate: false };
}
