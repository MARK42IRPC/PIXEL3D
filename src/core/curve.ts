import { NO_MIRROR, createMirrorPositionMapper, type MirrorAxes, type MirrorPositionMapper } from './mirror';

export const CURVE_MODES = ['linear', 'bezier', 'catmull-rom'] as const;
export type CurveMode = typeof CURVE_MODES[number];
export type CurvePoint = [number, number, number];
export const CURVE_RADIUS_INTERPOLATIONS = ['linear', 'ease-in', 'ease-out', 'smoothstep'] as const;
export type CurveRadiusInterpolation = typeof CURVE_RADIUS_INTERPOLATIONS[number];
export const CURVE_SECTIONS = ['circle', 'square', 'rectangle', 'ellipse'] as const;
export type CurveSection = typeof CURVE_SECTIONS[number];
export const CURVE_MIN_ASPECT = 0.25;
export const CURVE_MAX_ASPECT = 2;

export interface CurveProfile {
  endRadius?: number;
  interpolation?: CurveRadiusInterpolation;
  section?: CurveSection;
  /** Ratio of the second half-axis to the first (rectangle and ellipse only). */
  aspect?: number;
}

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
  closed = false,
  profile?: CurveProfile,
): CurveRaster {
  const limited = (): CurveRaster => ({ cells: [], limited: true });
  if (points.length > CURVE_MAX_POINTS || !points.every(isCurvePoint)) return limited();
  if (profile && !validProfile(profile, closed)) return limited();
  const path: CurvePoint[] = [];
  for (const point of points) {
    if (!sameCurvePoint(path[path.length - 1], point)) path.push([...point]);
  }
  if (path.length === 0) return { cells: [], limited: false };
  if (closed && path.length > 1 && sameCurvePoint(path[0], path[path.length - 1])) path.pop();
  const count = path.length;
  const loop = closed && count >= 3;

  const centers = new Set<string>();
  const seen = new Set<string>();
  const cells: CurvePoint[] = [];
  const startRadius = clampCurveRadius(radius);
  const offsets = sphereOffsets[profile ? 0 : startRadius];
  const segments: Array<readonly [CurvePoint, CurvePoint]> = [];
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
      if (!emit(tx, ty, tz)) return false;
    }
    return true;
  }

  function emit(x: number, y: number, z: number): boolean {
    if (!mirrorCopies) return addCell(x, y, z);
    for (const [mx, my, mz] of mirrorCopies(x, y, z)) {
      if (!addCell(mx, my, mz)) return false;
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
    if (profile && !sameCurvePoint(a, b)) segments.push([a, b]);
    const chord = profile ? subtract(b, a) : undefined;
    const lengthSquared = chord ? dot(chord, chord) : 0;
    let previous: CurvePoint = [x, y, z];
    for (let i = 0; i <= steps; i++) {
      const t = steps ? i / steps : 0;
      const next: CurvePoint = [Math.round(x + dx * t), Math.round(y + dy * t), Math.round(z + dz * t)];
      if (chord && i > 0) {
        // A thin sweep must still meet on voxel faces. For simultaneous axis
        // steps, pick the intermediate cell nearest this finite chord.
        while (Math.abs(next[0] - previous[0]) + Math.abs(next[1] - previous[1]) + Math.abs(next[2] - previous[2]) > 1) {
          let best = previous;
          let bestDistance = Infinity;
          for (let axis = 0; axis < 3; axis++) {
            if (previous[axis] === next[axis]) continue;
            const candidate: CurvePoint = [...previous];
            candidate[axis] += Math.sign(next[axis] - previous[axis]);
            const relative = subtract(candidate, a);
            const projection = lengthSquared ? Math.max(0, Math.min(1, dot(relative, chord) / lengthSquared)) : 0;
            const offset = subtract(relative, scale(chord, projection));
            const distanceSquared = dot(offset, offset);
            if (distanceSquared < bestDistance) {
              best = candidate;
              bestDistance = distanceSquared;
            }
          }
          if (++lineSteps > MAX_LINE_STEPS || !stamp(...best)) return false;
          previous = best;
        }
      }
      if (!stamp(...next)) return false;
      previous = next;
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

  if (!(loop && mode === 'bezier') && !stamp(...path[0])) return limited();
  if (mode === 'bezier' && count > 2) {
    // For a loop, round every corner, starting at the midpoint of the closing edge.
    let start = loop ? lerp(path[count - 1], path[0], 0.5) : lerp(path[0], path[1], 0.5);
    if (!loop && !line(path[0], start)) return limited();
    for (let i = loop ? 0 : 1; i < (loop ? count : count - 1); i++) {
      const corner = path[i];
      const end = lerp(corner, path[(i + 1) % count], 0.5);
      if (!cubic(start, lerp(start, corner, 2 / 3), lerp(end, corner, 2 / 3), end)) return limited();
      start = end;
    }
    if (!loop && !line(start, path[count - 1])) return limited();
  } else {
    for (let i = 0; i < (loop ? count : count - 1); i++) {
      const a = path[i], b = path[(i + 1) % count];
      if (mode === 'catmull-rom' && count > 2) {
        // Convert the Catmull-Rom tangents to cubic Bezier controls, wrapping at the seam.
        const p = loop ? path[(i + count - 1) % count] : (path[i - 1] ?? a);
        const q = loop ? path[(i + 2) % count] : (path[i + 2] ?? b);
        const first: CurvePoint = [a[0] + (b[0] - p[0]) / 6, a[1] + (b[1] - p[1]) / 6, a[2] + (b[2] - p[2]) / 6];
        const second: CurvePoint = [b[0] - (q[0] - a[0]) / 6, b[1] - (q[1] - a[1]) / 6, b[2] - (q[2] - a[2]) / 6];
        if (!cubic(a, first, second, b)) return limited();
      } else if (!line(a, b)) return limited();
    }
  }
  if (profile && !renderProfile(path[0], segments, loop, startRadius, profile, emit, (visits) => {
    stampVisits += visits;
    return stampVisits <= MAX_STAMP_VISITS;
  })) return limited();
  return { cells, limited: false };
}

function validProfile(profile: CurveProfile, closed: boolean): boolean {
  const { endRadius, section, interpolation, aspect } = profile;
  return (endRadius === undefined || (!closed && Number.isFinite(endRadius) && endRadius >= 0 && endRadius <= CURVE_MAX_RADIUS)) &&
    (section === undefined || CURVE_SECTIONS.includes(section)) &&
    (interpolation === undefined || CURVE_RADIUS_INTERPOLATIONS.includes(interpolation)) &&
    (aspect === undefined || (Number.isFinite(aspect) && aspect >= CURVE_MIN_ASPECT && aspect <= CURVE_MAX_ASPECT));
}

const EPSILON = 1e-7;
const SLAB_LENGTH = 4;

type CurveSegment = {
  start: CurvePoint;
  tangent: CurvePoint;
  normal: CurvePoint;
  length: number;
  offset: number;
};

/** Sweep the chosen perpendicular section over the flattened centerline. */
function renderProfile(
  point: CurvePoint,
  chords: Array<readonly [CurvePoint, CurvePoint]>,
  loop: boolean,
  startRadius: number,
  profile: CurveProfile,
  emit: (x: number, y: number, z: number) => boolean,
  charge: (visits: number) => boolean,
): boolean {
  const section = profile.section ?? 'circle';
  const angular = section === 'square' || section === 'rectangle';
  const aspect = section === 'rectangle' || section === 'ellipse' ? profile.aspect ?? 1 : 1;
  const endRadius = profile.endRadius ?? startRadius;
  if (startRadius === 0 && endRadius === 0) return true;

  const segments: CurveSegment[] = [];
  let arcLength = 0;
  for (const [start, end] of chords) {
    const delta = subtract(end, start);
    const length = Math.hypot(...delta);
    const tangent = scale(delta, 1 / length);
    const previous = segments.at(-1);
    const normal = previous ? transportNormal(previous.normal, previous.tangent, tangent) : initialNormal(tangent);
    segments.push({ start, length, tangent, normal, offset: arcLength });
    arcLength += length;
  }
  if (segments.length === 0) {
    // A point has no tangent; choose the XZ section on its grid plane.
    segments.push({ start: point, length: 0, tangent: [0, 1, 0], normal: [1, 0, 0], offset: 0 });
  }

  const first = segments[0], last = segments[segments.length - 1];
  const returned = loop ? transportNormal(last.normal, last.tangent, first.tangent) : first.normal;
  const closureRoll = Math.atan2(dot(first.tangent, cross(returned, first.normal)), dot(returned, first.normal));

  function radiusAt(length: number): number {
    let t = arcLength === 0 ? 0 : Math.max(0, Math.min(1, length / arcLength));
    switch (profile.interpolation) {
      case 'ease-in': t *= t; break;
      case 'ease-out': t *= 2 - t; break;
      case 'smoothstep': t *= t * (3 - 2 * t); break;
    }
    return startRadius + (endRadius - startRadius) * t;
  }

  // Extend only the outside of each sharp join, leaving open ends flat. The
  // bisector clips the overhang rather than converting the section to a sphere.
  function jointPlane(a: CurvePoint, b: CurvePoint): CurvePoint | undefined {
    const bisector = add(a, b);
    const size = Math.hypot(...bisector);
    return size < EPSILON || dot(a, b) > 1 - EPSILON ? undefined : scale(bisector, 1 / size);
  }

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const { start, tangent, length, offset } = segment;
    const previous = i > 0 ? segments[i - 1] : loop ? last : undefined;
    const next = i + 1 < segments.length ? segments[i + 1] : loop ? first : undefined;
    const headPlane = previous && jointPlane(previous.tangent, tangent);
    const tailPlane = next && jointPlane(tangent, next.tangent);
    const headRadius = radiusAt(offset), tailRadius = radiusAt(offset + length);
    const spread = (r: number, plane: CurvePoint | undefined) => plane
      ? Math.min(r * Math.hypot(1, aspect), r * Math.hypot(1, aspect) * Math.hypot(...cross(plane, tangent)) / dot(plane, tangent))
      : 0;
    const head = spread(headRadius, headPlane), tail = spread(tailRadius, tailPlane);
    const slabCount = Math.max(1, Math.ceil(length / SLAB_LENGTH));
    for (let slab = 0; slab < slabCount; slab++) {
      const low = slab === 0 ? -head : length * (slab / slabCount);
      const high = slab === slabCount - 1 ? length + tail : length * ((slab + 1) / slabCount);
      const mid = (low + high) / 2;
      const roll = loop && arcLength ? closureRoll * (offset + Math.max(0, Math.min(length, mid))) / arcLength : 0;
      const u = roll === 0 ? segment.normal : add(scale(segment.normal, Math.cos(roll)), scale(cross(tangent, segment.normal), Math.sin(roll)));
      const v = cross(tangent, u);
      const radiusBound = Math.max(radiusAt(offset + Math.min(length, Math.max(0, low))), radiusAt(offset + Math.min(length, Math.max(0, high))));
      if (radiusBound < EPSILON) continue;
      const center = add(start, scale(tangent, mid));
      const range = tangent.map((component, axis) => {
        const uExtent = Math.abs(u[axis]);
        const vExtent = Math.abs(v[axis]) * aspect;
        return Math.abs(component) * (high - low) / 2 + radiusBound * (angular ? uExtent + vExtent : Math.hypot(uExtent, vExtent));
      });
      const lo = center.map((value, axis) => Math.ceil(value - range[axis] - EPSILON));
      const hi = center.map((value, axis) => Math.floor(value + range[axis] + EPSILON));
      const visits = (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
      if (!charge(visits)) return false;
      for (let z = lo[2]; z <= hi[2]; z++) {
        for (let y = lo[1]; y <= hi[1]; y++) {
          for (let x = lo[0]; x <= hi[0]; x++) {
            const relative: CurvePoint = [x - start[0], y - start[1], z - start[2]];
            const along = dot(relative, tangent);
            if (along < low - EPSILON || along > high + EPSILON) continue;
            if (along < 0 && headPlane && dot(relative, headPlane) < -EPSILON) continue;
            if (along > length && tailPlane && dot(relative, tailPlane) > length * dot(tangent, tailPlane) + EPSILON) continue;
            const r = radiusAt(offset + Math.max(0, Math.min(length, along)));
            const du = Math.abs(dot(relative, u)), dv = Math.abs(dot(relative, v)) / aspect;
            if ((angular ? Math.max(du, dv) : Math.hypot(du, dv)) > r + EPSILON) continue;
            if (!emit(x, y, z)) return false;
          }
        }
      }
    }
  }
  return true;
}

function initialNormal(tangent: CurvePoint): CurvePoint {
  const horizontal = cross([0, 1, 0], tangent);
  const length = Math.hypot(...horizontal);
  return length > EPSILON ? scale(horizontal, 1 / length) : [1, 0, 0];
}

function transportNormal(normal: CurvePoint, from: CurvePoint, to: CurvePoint): CurvePoint {
  // Minimal rotation between successive tangents avoids abrupt twists as the
  // curve crosses the world-up direction. At a reversal this normal is valid
  // on either side, so keep it as the rotation axis.
  const sum = add(from, to);
  const denominator = dot(sum, sum);
  const transported = denominator < EPSILON * EPSILON ? normal : subtract(normal, scale(sum, 2 * dot(normal, to) / denominator));
  return scale(transported, 1 / Math.hypot(...transported));
}

function add(a: CurvePoint, b: CurvePoint): CurvePoint {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subtract(a: CurvePoint, b: CurvePoint): CurvePoint {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale(a: CurvePoint, factor: number): CurvePoint {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}

function dot(a: CurvePoint, b: CurvePoint): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: CurvePoint, b: CurvePoint): CurvePoint {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function lerp(a: CurvePoint, b: CurvePoint, t: number): CurvePoint {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function distance(a: CurvePoint, b: CurvePoint): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
