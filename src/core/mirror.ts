export interface MirrorAxes {
  x: boolean;
  y: boolean;
  z: boolean;
}

export const NO_MIRROR: MirrorAxes = { x: false, y: false, z: false };

/**
 * Returns the mirrored copies of a voxel cell around the world origin.
 * Enabling several axes yields every combination (up to 8 cells), excluding
 * the source cell itself so callers never write the same position twice.
 */
export function mirrorPositions(
  x: number,
  y: number,
  z: number,
  axes: MirrorAxes,
): Array<[number, number, number]> {
  const xs = axes.x ? [x, -x] : [x];
  const ys = axes.y ? [y, -y] : [y];
  const zs = axes.z ? [z, -z] : [z];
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
