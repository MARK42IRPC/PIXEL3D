import { AIR } from '../../core/constants';
import type { VoxelWorld } from '../../core/voxelWorld';

/**
 * Surface extraction for the headless renderer.
 *
 * The block is a solid landscape, so interior faces are the overwhelming
 * majority: meshing only faces that touch air or water is both what a viewer
 * needs and what keeps a 128×128 block under a second per frame.
 *
 * `resolve` turns a voxel into its per-cell appearance, so placement
 * randomization (the same hash the editor uses) renders identically here.
 */
export interface SurfaceMaterialInput {
  baseColor: [number, number, number];
  metallic: number;
  roughness: number;
  emissive: [number, number, number];
  subsurface: number;
  /** 0..1 how much the block resists light passing; derived from subsurface. */
  transmission: number;
}

export interface SurfaceArrays {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  /** Linear base color after material randomization, independent of `colors`. */
  albedo: Float32Array;
  metallicRoughness: Float32Array;
  emissive: Float32Array;
  transmission: Float32Array;
  indices: Uint32Array;
  quads: number;
  facesByAxis: [number, number, number];
  /** Clockwise-wound faces, i.e. a stitching error, counted for validation. */
  degenerate: number;
}

const FACES: Array<{ normal: [number, number, number]; u: [number, number, number]; v: [number, number, number] }> = [
  { normal: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { normal: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { normal: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0] },
  { normal: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { normal: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
];

/** Matches the editor mesher, so previews and the app agree on crevice depth. */
const AO_LEVELS = [0.52, 0.68, 0.84, 1];

export function isTransparent(material: number, name: (id: number) => string): boolean {
  return material === AIR || name(material).startsWith('water_');
}

export function extractSurface(
  world: VoxelWorld,
  resolve: (x: number, y: number, z: number, material: number) => SurfaceMaterialInput,
  name: (id: number) => string,
): SurfaceArrays {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const albedo: number[] = [];
  const metallicRoughness: number[] = [];
  const emissive: number[] = [];
  const transmission: number[] = [];
  const indices: number[] = [];
  const facesByAxis: [number, number, number] = [0, 0, 0];
  let degenerate = 0;
  let quads = 0;

  world.forEachVoxel((x, y, z, material) => {
    for (let faceIndex = 0; faceIndex < 6; faceIndex++) {
      const face = FACES[faceIndex];
      const [nx, ny, nz] = face.normal;
      if (!isTransparent(world.get(x + nx, y + ny, z + nz), name)) continue;
      const appearance = resolve(x, y, z, material);
      const [ux, uy, uz] = face.u;
      const [vx, vy, vz] = face.v;
      const originX = x + (nx > 0 ? 1 : 0);
      const originY = y + (ny > 0 ? 1 : 0);
      const originZ = z + (nz > 0 ? 1 : 0);
      const base = positions.length / 3;
      const water = isTransparent(material, name);
      const aoValues = water ? [1, 1, 1, 1] : cornerAo(world, x, y, z, face, name);
      let cornerIndex = 0;
      for (const [cu, cv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        positions.push(
          originX + ux * cu + vx * cv,
          originY + uy * cu + vy * cv,
          originZ + uz * cu + vz * cv,
        );
        normals.push(nx, ny, nz);
        const ao = aoValues[cornerIndex++];
        colors.push(ao, ao, ao);
        albedo.push(appearance.baseColor[0] * ao, appearance.baseColor[1] * ao, appearance.baseColor[2] * ao);
        metallicRoughness.push(appearance.metallic, appearance.roughness);
        emissive.push(appearance.emissive[0], appearance.emissive[1], appearance.emissive[2]);
        transmission.push(appearance.transmission);
      }
      // CCW from outside: (0,0) (1,0) (1,1) / (0,0) (1,1) (0,1)
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      const e1 = [ux, uy, uz];
      const e2 = [vx, vy, vz];
      const cross = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ];
      if (cross[0] !== nx || cross[1] !== ny || cross[2] !== nz) degenerate += 1;
      facesByAxis[nx !== 0 ? 0 : ny !== 0 ? 1 : 2] += 1;
      quads += 1;
    }
  });

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    albedo: new Float32Array(albedo),
    metallicRoughness: new Float32Array(metallicRoughness),
    emissive: new Float32Array(emissive),
    transmission: new Float32Array(transmission),
    indices: new Uint32Array(indices),
    quads,
    facesByAxis,
    degenerate,
  };
}

/**
 * Per-corner ambient occlusion, identical in spirit to the editor mesher: two
 * side neighbours and the diagonal darken a corner, which is what makes
 * voxel foliage, rock crevices and water edges read as depth instead of flat
 * color.
 */
function cornerAo(
  world: VoxelWorld,
  x: number,
  y: number,
  z: number,
  face: { normal: [number, number, number]; u: [number, number, number]; v: [number, number, number] },
  name: (id: number) => string,
): number[] {
  const solid = (sx: number, sy: number, sz: number): boolean => !isTransparent(world.get(sx, sy, sz), name);
  const [nx, ny, nz] = face.normal;
  const [ux, uy, uz] = face.u;
  const [vx, vy, vz] = face.v;
  const values: number[] = [];
  for (const [cu, cv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
    const su = cu === 1 ? 1 : -1;
    const sv = cv === 1 ? 1 : -1;
    const side1 = solid(x + nx + ux * su, y + ny + uy * su, z + nz + uz * su) ? 1 : 0;
    const side2 = solid(x + nx + vx * sv, y + ny + vy * sv, z + nz + vz * sv) ? 1 : 0;
    const corner = solid(
      x + nx + ux * su + vx * sv,
      y + ny + uy * su + vy * sv,
      z + nz + uz * su + vz * sv,
    ) ? 1 : 0;
    values.push(AO_LEVELS[side1 && side2 ? 0 : 3 - (side1 + side2 + corner)]);
  }
  return values;
}