import type { VoxelWorld } from '../../../core/voxelWorld';
import type { Vec3 } from '../core';
import type { SurfaceFace } from './atlas';

export function surfaceNormal(world: VoxelWorld, face: SurfaceFace, u: number, v: number, bevel: number): Vec3 {
  if (!bevel) return [0, 0, 1];
  let nx = 0, ny = 0;
  for (const [axis, vector, position] of [[0, face.u, u], [1, face.v, v]] as const) {
    for (const sign of [-1, 1]) {
      const p = face.voxel.map((c, i) => c + sign * vector[i]) as Vec3;
      const same = world.get(...p) !== 0;
      const above = world.get(p[0] + face.normal[0], p[1] + face.normal[1], p[2] + face.normal[2]) !== 0;
      if (same && !above || !same && above) continue;
      const distance = sign < 0 ? position : 1 - position;
      if (distance >= bevel) continue;
      let weight = 1 - distance / bevel; weight = weight * weight * (3 - 2 * weight);
      if (axis === 0) nx += sign * (same ? -1 : 1) * weight;
      else ny += sign * (same ? -1 : 1) * weight;
    }
  }
  const length = Math.hypot(nx, ny, 1);
  return [nx / length, ny / length, 1 / length];
}
export function worldNormal(face: SurfaceFace, tangent: Vec3): Vec3 {
  return face.normal.map((v, i) => face.u[i] * tangent[0] + face.v[i] * tangent[1] + v * tangent[2]) as Vec3;
}
export function aoAt(face: SurfaceFace, u: number, v: number): number {
  const [a, b, c, d] = face.ao;
  return (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + c * u) * v;
}
