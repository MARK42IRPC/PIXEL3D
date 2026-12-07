import { snapMarkerForward, type MarkerCell } from './markers';

export interface MirrorAxes {
  x: boolean;
  y: boolean;
  z: boolean;
  xyPositive?: boolean;
  xyNegative?: boolean;
  yzPositive?: boolean;
  yzNegative?: boolean;
  zxPositive?: boolean;
  zxNegative?: boolean;
}

export const NO_MIRROR: MirrorAxes = { x: false, y: false, z: false };

const CARDINALS = ['x', 'y', 'z'] as const;
const DIAGONALS = [
  { a: 0, b: 1, positive: 'xyPositive', negative: 'xyNegative' },
  { a: 1, b: 2, positive: 'yzPositive', negative: 'yzNegative' },
  { a: 2, b: 0, positive: 'zxPositive', negative: 'zxNegative' },
] as const;
const DEFAULT_CENTER: readonly [number, number, number] = [0.5, 0.5, 0.5];

export type MirrorPositionMapper = (x: number, y: number, z: number) => MarkerCell[];

/** Transform marker-local reflection toggles to world axes (see markerRotation). */
export function mirrorAxesInWorld(axes: MirrorAxes, forward: readonly number[]): MirrorAxes {
  const [x, y, z] = snapMarkerForward(forward);
  if (z > 0) return axes;
  // Local X, Y and Z expressed as signed 1-based world axis indices.
  const basis = x ? [-3 * x, 2, x] : y ? [1, -3 * y, 2 * y] : [-1, 2, -3];
  const world: MirrorAxes = { ...NO_MIRROR };
  CARDINALS.forEach((axis, i) => { world[CARDINALS[Math.abs(basis[i]) - 1]] = axes[axis]; });
  for (const { a, b, positive, negative } of DIAGONALS) {
    const wa = Math.abs(basis[a]) - 1;
    const wb = Math.abs(basis[b]) - 1;
    const plane = DIAGONALS.find((p) => (p.a === wa && p.b === wb) || (p.a === wb && p.b === wa))!;
    const swapped = basis[a] * basis[b] < 0;
    if (axes[positive] !== undefined) world[swapped ? plane.negative : plane.positive] = axes[positive];
    if (axes[negative] !== undefined) world[swapped ? plane.positive : plane.negative] = axes[negative];
  }
  return world;
}

/** Returns a mapper around the world-space center, or undefined when mirroring is off. */
export function createMirrorPositionMapper(
  axes: MirrorAxes,
  center: readonly [number, number, number] = DEFAULT_CENTER,
): MirrorPositionMapper | undefined {
  if (!DIAGONALS.some(({ positive, negative }) => axes[positive] || axes[negative])) {
    return axes.x || axes.y || axes.z ? (x, y, z) => axisMirrorPositions(x, y, z, axes, center) : undefined;
  }

  // Close the group on signed axis indices before applying it to any voxel.
  // Retain the axis-only copies first, in their original order.
  const transforms = axisMirrorPositions(1, 2, 3, axes, DEFAULT_CENTER);
  const seen = new Set(transforms.map((transform) => transform.join(',')));
  function add(transform: MarkerCell): void {
    const key = transform.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    transforms.push(transform);
  }
  for (let i = 0; i < transforms.length; i++) {
    const transform = transforms[i];
    CARDINALS.forEach((axis, j) => {
      if (!axes[axis]) return;
      const reflected: MarkerCell = [...transform];
      reflected[j] *= -1;
      add(reflected);
    });
    for (const { a, b, positive, negative } of DIAGONALS) {
      if (axes[positive]) {
        const reflected: MarkerCell = [...transform];
        [reflected[a], reflected[b]] = [transform[b], transform[a]];
        add(reflected);
      }
      if (axes[negative]) {
        const reflected: MarkerCell = [...transform];
        [reflected[a], reflected[b]] = [-transform[b], -transform[a]];
        add(reflected);
      }
    }
  }

  const px = center[0] - 0.5, py = center[1] - 0.5, pz = center[2] - 0.5;
  return (x, y, z) => {
    const local = [x - px, y - py, z - pz];
    const positions: MarkerCell[] = [[x, y, z]];
    const seen = new Set([`${x},${y},${z}`]);
    for (let i = 1; i < transforms.length; i++) {
      const [a, b, c] = transforms[i];
      const mx = Math.sign(a) * local[Math.abs(a) - 1] + px;
      const my = Math.sign(b) * local[Math.abs(b) - 1] + py;
      const mz = Math.sign(c) * local[Math.abs(c) - 1] + pz;
      const key = `${mx},${my},${mz}`;
      if (seen.has(key)) continue;
      seen.add(key);
      positions.push([mx, my, mz]);
    }
    return positions;
  };
}

/** Returns the source voxel first, followed by each unique reflected voxel. */
export function mirrorPositions(x: number, y: number, z: number, axes: MirrorAxes, center = DEFAULT_CENTER): MarkerCell[] {
  return createMirrorPositionMapper(axes, center)?.(x, y, z) ?? [[x, y, z]];
}

function axisMirrorPositions(
  x: number, y: number, z: number, axes: MirrorAxes, center: readonly [number, number, number],
): MarkerCell[] {
  const xs = axes.x ? [x, 2 * center[0] - 1 - x] : [x];
  const ys = axes.y ? [y, 2 * center[1] - 1 - y] : [y];
  const zs = axes.z ? [z, 2 * center[2] - 1 - z] : [z];
  const positions: Array<[number, number, number]> = [];
  const seen = new Set<string>();
  for (const mx of xs) {
    for (const my of ys) {
      for (const mz of zs) {
        const key = `${mx},${my},${mz}`;
        if (seen.has(key)) continue;
        seen.add(key);
        positions.push([mx, my, mz]);
      }
    }
  }
  return positions;
}

export function mirrorLabel(axes: MirrorAxes): string {
  const active = (['x', 'y', 'z'] as const).filter((axis) => axes[axis]);
  return active.length === 0 ? '' : `镜像 ${active.map((axis) => axis.toUpperCase()).join('')}`;
}
