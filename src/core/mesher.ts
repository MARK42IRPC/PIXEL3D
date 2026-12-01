import { AIR, CHUNK_SIZE } from './constants';
import {
  resolveMaterialAppearance,
  type MaterialDef,
  type ResolvedMaterial,
} from './materials';
import type { VoxelWorld } from './voxelWorld';

type Vec3 = [number, number, number];

interface FaceSpec {
  normal: Vec3;
  u: Vec3;
  v: Vec3;
}

// u x v === normal, so (0,0),(1,0),(1,1),(0,1) is counter-clockwise from outside.
const FACES: FaceSpec[] = [
  { normal: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { normal: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { normal: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0] },
  { normal: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { normal: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
];

const AO_LEVELS = [0.52, 0.68, 0.84, 1];

export interface MeshGroup {
  start: number;
  count: number;
  material: number;
}

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  /** Per-vertex linear base color after deterministic material variation. */
  albedos: Float32Array;
  metalness: Float32Array;
  roughness: Float32Array;
  /** Per-vertex linear emission, already multiplied by intensity. */
  emissive: Float32Array;
  /** Per-vertex subsurface amount, 0..1. */
  subsurface: Float32Array;
  indices: Uint32Array;
  groups: MeshGroup[];
  quadCount: number;
}

interface Bucket {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  albedos: number[];
  metalness: number[];
  roughness: number[];
  emissive: number[];
  subsurface: number[];
  indices: number[];
}

export interface MeshOptions {
  /** When true positions are chunk-local (default). False emits world positions. */
  local?: boolean;
  /** World-space UV divisor; 1 means one texture tile per voxel. */
  uvScale?: number;
  /** Skip vertex AO (useful for printable meshes where colors are ignored). */
  ao?: boolean;
  /** Material definitions enable deterministic placement variation. */
  materials?: MaterialDef[];
  /** Merge adjacent coplanar faces that share material and corner AO. */
  mergeCoplanar?: boolean;
}

interface GreedyGroup {
  material: number;
  face: FaceSpec;
  plane: number;
  appearance: ResolvedMaterial;
  aoValues: number[];
  cells: Map<string, { u: number; v: number }>;
}

export function meshChunk(
  world: VoxelWorld,
  cx: number,
  cy: number,
  cz: number,
  options: MeshOptions = {},
): MeshData {
  const local = options.local ?? true;
  const uvScale = options.uvScale ?? 1;
  const useAo = options.ao ?? true;
  const buckets = new Map<number, Bucket>();
  const materialById = new Map((options.materials ?? []).map((material) => [material.id, material]));
  const baseX = cx * CHUNK_SIZE;
  const baseY = cy * CHUNK_SIZE;
  const baseZ = cz * CHUNK_SIZE;

  const solid = (x: number, y: number, z: number): boolean =>
    world.get(x, y, z) !== AIR;

  for (let z = 0; z < CHUNK_SIZE; z++) {
    for (let y = 0; y < CHUNK_SIZE; y++) {
      for (let x = 0; x < CHUNK_SIZE; x++) {
        const material = world.get(baseX + x, baseY + y, baseZ + z);
        if (material === AIR) continue;
        for (const face of FACES) {
          const [nx, ny, nz] = face.normal;
          if (solid(baseX + x + nx, baseY + y + ny, baseZ + z + nz)) continue;
          emitFace(buckets, material, x, y, z, baseX, baseY, baseZ, face, local, uvScale, useAo, solid, materialById);
        }
      }
    }
  }

  return concatBuckets(buckets);
}

/** Emits exposed faces for every chunk, in world coordinates. */
export function meshWorld(world: VoxelWorld, options: MeshOptions = {}): MeshData {
  if (options.mergeCoplanar) return meshWorldGreedy(world, options);
  const buckets = new Map<number, Bucket>();
  const uvScale = options.uvScale ?? 1;
  const useAo = options.ao ?? true;
  const materialById = new Map((options.materials ?? []).map((material) => [material.id, material]));
  const solid = (x: number, y: number, z: number): boolean => world.get(x, y, z) !== AIR;

  for (const chunk of world.chunks.values()) {
    const baseX = chunk.cx * CHUNK_SIZE;
    const baseY = chunk.cy * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;
    for (let z = 0; z < CHUNK_SIZE; z++) {
      for (let y = 0; y < CHUNK_SIZE; y++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          const material = chunk.material[x + CHUNK_SIZE * (y + CHUNK_SIZE * z)];
          if (material === AIR) continue;
          for (const face of FACES) {
            const [nx, ny, nz] = face.normal;
            if (solid(baseX + x + nx, baseY + y + ny, baseZ + z + nz)) continue;
            emitFace(buckets, material, x, y, z, baseX, baseY, baseZ, face, false, uvScale, useAo, solid, materialById);
          }
        }
      }
    }
  }
  return concatBuckets(buckets);
}

/**
 * Merges adjacent exposed faces into rectangles when material, orientation,
 * plane, per-voxel appearance and all four AO corners are identical. The
 * corner-AO check prevents sharing a vertex across an occlusion discontinuity.
 */
function meshWorldGreedy(world: VoxelWorld, options: MeshOptions): MeshData {
  const buckets = new Map<number, Bucket>();
  const uvScale = options.uvScale ?? 1;
  const useAo = options.ao ?? true;
  const materialById = new Map((options.materials ?? []).map((material) => [material.id, material]));
  const solid = (x: number, y: number, z: number): boolean => world.get(x, y, z) !== AIR;
  const groups = new Map<string, GreedyGroup>();

  for (const chunk of world.chunks.values()) {
    const baseX = chunk.cx * CHUNK_SIZE;
    const baseY = chunk.cy * CHUNK_SIZE;
    const baseZ = chunk.cz * CHUNK_SIZE;
    for (let z = 0; z < CHUNK_SIZE; z++) {
      for (let y = 0; y < CHUNK_SIZE; y++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          const material = chunk.material[x + CHUNK_SIZE * (y + CHUNK_SIZE * z)];
          if (material === AIR) continue;
          const worldX = baseX + x;
          const worldY = baseY + y;
          const worldZ = baseZ + z;
          for (let faceIndex = 0; faceIndex < FACES.length; faceIndex++) {
            const face = FACES[faceIndex];
            const [nx, ny, nz] = face.normal;
            const [ux, uy, uz] = face.u;
            const [vx, vy, vz] = face.v;
            if (solid(worldX + nx, worldY + ny, worldZ + nz)) continue;

            const originX = worldX + (nx > 0 ? 1 : 0);
            const originY = worldY + (ny > 0 ? 1 : 0);
            const originZ = worldZ + (nz > 0 ? 1 : 0);
            const plane = originX * nx + originY * ny + originZ * nz;
            const cellU = originX * ux + originY * uy + originZ * uz;
            const cellV = originX * vx + originY * vy + originZ * vz;
            const appearance = appearanceAt(material, worldX, worldY, worldZ, materialById);
            const aoValues = useAo ? faceCornerAo(solid, worldX, worldY, worldZ, face) : [1, 1, 1, 1];
            const key = [
              material,
              faceIndex,
              plane,
              appearanceKey(appearance),
              aoValues.join(','),
            ].join('|');
            let group = groups.get(key);
            if (!group) {
              group = { material, face, plane, appearance, aoValues, cells: new Map() };
              groups.set(key, group);
            }
            group.cells.set(`${cellU},${cellV}`, { u: cellU, v: cellV });
          }
        }
      }
    }
  }

  for (const group of groups.values()) {
    const cells = Array.from(group.cells.values()).sort((a, b) => a.v - b.v || a.u - b.u);
    const visited = new Set<string>();
    // A rectangle only needs its four AO corners, so a shared edge may be
    // collapsed only when both endpoint values agree on that axis.
    const [ao00, ao10, ao11, ao01] = group.aoValues;
    const mergeAlongU = ao00 === ao10 && ao01 === ao11;
    const mergeAlongV = ao00 === ao01 && ao10 === ao11;
    for (const cell of cells) {
      if (visited.has(`${cell.u},${cell.v}`)) continue;
      let width = 1;
      while (mergeAlongU &&
        group.cells.has(`${cell.u + width},${cell.v}`) &&
        !visited.has(`${cell.u + width},${cell.v}`)
      ) {
        width += 1;
      }
      let height = 1;
      while (mergeAlongV) {
        let rowComplete = true;
        for (let offset = 0; offset < width; offset += 1) {
          const cellKey = `${cell.u + offset},${cell.v + height}`;
          if (!group.cells.has(cellKey) || visited.has(cellKey)) {
            rowComplete = false;
            break;
          }
        }
        if (!rowComplete) break;
        height += 1;
      }
      for (let v = 0; v < height; v += 1) {
        for (let u = 0; u < width; u += 1) {
          visited.add(`${cell.u + u},${cell.v + v}`);
        }
      }
      emitMergedQuad(
        buckets,
        group.material,
        group,
        cell.u,
        cell.v,
        cell.u + width,
        cell.v + height,
        uvScale,
      );
    }
  }

  return concatBuckets(buckets);
}

function emitFace(
  buckets: Map<number, Bucket>,
  material: number,
  x: number,
  y: number,
  z: number,
  baseX: number,
  baseY: number,
  baseZ: number,
  face: FaceSpec,
  local: boolean,
  uvScale: number,
  useAo: boolean,
  solid: (x: number, y: number, z: number) => boolean,
  materialById: Map<number, MaterialDef>,
): void {
  const bucket = bucketFor(buckets, material);
  const appearance = appearanceAt(material, baseX + x, baseY + y, baseZ + z, materialById);

  const [nx, ny, nz] = face.normal;
  const [ux, uy, uz] = face.u;
  const [vx, vy, vz] = face.v;
  const originX = baseX + x + (nx > 0 ? 1 : 0);
  const originY = baseY + y + (ny > 0 ? 1 : 0);
  const originZ = baseZ + z + (nz > 0 ? 1 : 0);
  const offsetX = local ? baseX : 0;
  const offsetY = local ? baseY : 0;
  const offsetZ = local ? baseZ : 0;

  const vertexBase = bucket.positions.length / 3;
  const aoValues = useAo ? faceCornerAo(solid, baseX + x, baseY + y, baseZ + z, face) : [1, 1, 1, 1];
  const corners: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];

  for (const [cu, cv] of corners) {
    const px = originX + ux * cu + vx * cv;
    const py = originY + uy * cu + vy * cv;
    const pz = originZ + uz * cu + vz * cv;
    bucket.positions.push(px - offsetX, py - offsetY, pz - offsetZ);
    bucket.normals.push(nx, ny, nz);
    bucket.albedos.push(appearance.baseColor[0], appearance.baseColor[1], appearance.baseColor[2]);
    bucket.metalness.push(appearance.metallic);
    bucket.roughness.push(appearance.roughness);
    bucket.emissive.push(appearance.emissive[0], appearance.emissive[1], appearance.emissive[2]);
    bucket.subsurface.push(appearance.subsurface);

    // World-space UVs keep textures continuous across neighbouring voxels.
    const worldU = (px * ux + py * uy + pz * uz) / uvScale;
    const worldV = (px * vx + py * vy + pz * vz) / uvScale;
    bucket.uvs.push(worldU, worldV);
  }

  for (let i = 0; i < 4; i++) {
    const ao = aoValues[i];
    bucket.colors.push(ao, ao, ao);
  }

  // Flip the diagonal when AO would otherwise create an anisotropic seam.
  if (aoValues[0] + aoValues[2] > aoValues[1] + aoValues[3]) {
    bucket.indices.push(
      vertexBase, vertexBase + 1, vertexBase + 2,
      vertexBase, vertexBase + 2, vertexBase + 3,
    );
  } else {
    bucket.indices.push(
      vertexBase + 1, vertexBase + 2, vertexBase + 3,
      vertexBase + 1, vertexBase + 3, vertexBase,
    );
  }
}

function emitMergedQuad(
  buckets: Map<number, Bucket>,
  material: number,
  group: GreedyGroup,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  uvScale: number,
): void {
  const bucket = bucketFor(buckets, material);
  const { face, plane, appearance, aoValues } = group;
  const [nx, ny, nz] = face.normal;
  const [ux, uy, uz] = face.u;
  const [vx, vy, vz] = face.v;
  const vertexBase = bucket.positions.length / 3;
  const corners: Array<[number, number]> = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];

  for (const [cu, cv] of corners) {
    const px = nx * plane + ux * cu + vx * cv;
    const py = ny * plane + uy * cu + vy * cv;
    const pz = nz * plane + uz * cu + vz * cv;
    bucket.positions.push(px, py, pz);
    bucket.normals.push(nx, ny, nz);
    bucket.albedos.push(appearance.baseColor[0], appearance.baseColor[1], appearance.baseColor[2]);
    bucket.metalness.push(appearance.metallic);
    bucket.roughness.push(appearance.roughness);
    bucket.emissive.push(appearance.emissive[0], appearance.emissive[1], appearance.emissive[2]);
    bucket.subsurface.push(appearance.subsurface);
    bucket.uvs.push(
      (px * ux + py * uy + pz * uz) / uvScale,
      (px * vx + py * vy + pz * vz) / uvScale,
    );
  }

  for (const ao of aoValues) bucket.colors.push(ao, ao, ao);
  if (aoValues[0] + aoValues[2] > aoValues[1] + aoValues[3]) {
    bucket.indices.push(
      vertexBase, vertexBase + 1, vertexBase + 2,
      vertexBase, vertexBase + 2, vertexBase + 3,
    );
  } else {
    bucket.indices.push(
      vertexBase + 1, vertexBase + 2, vertexBase + 3,
      vertexBase + 1, vertexBase + 3, vertexBase,
    );
  }
}

function bucketFor(buckets: Map<number, Bucket>, material: number): Bucket {
  let bucket = buckets.get(material);
  if (!bucket) {
    bucket = {
      positions: [],
      normals: [],
      uvs: [],
      colors: [],
      albedos: [],
      metalness: [],
      roughness: [],
      emissive: [],
      subsurface: [],
      indices: [],
    };
    buckets.set(material, bucket);
  }
  return bucket;
}

function appearanceAt(
  material: number,
  x: number,
  y: number,
  z: number,
  materialById: Map<number, MaterialDef>,
): ResolvedMaterial {
  const source = materialById.get(material);
  return source
    ? resolveMaterialAppearance(source, x, y, z)
    : {
      baseColor: [1, 1, 1],
      metallic: 0,
      roughness: 1,
      emissive: [0, 0, 0],
      subsurface: 0,
    };
}

function appearanceKey(appearance: ResolvedMaterial): string {
  return [
    ...appearance.baseColor,
    appearance.metallic,
    appearance.roughness,
    ...appearance.emissive,
  ].join(',');
}

function faceCornerAo(
  solid: (x: number, y: number, z: number) => boolean,
  x: number,
  y: number,
  z: number,
  face: FaceSpec,
): number[] {
  const [nx, ny, nz] = face.normal;
  const [ux, uy, uz] = face.u;
  const [vx, vy, vz] = face.v;
  const values: number[] = [];
  for (const [cu, cv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
    const su = cu === 1 ? 1 : -1;
    const sv = cv === 1 ? 1 : -1;
    const side1 = solid(x + nx + ux * su, y + ny + uy * su, z + nz + uz * su) ? 1 : 0;
    const side2 = solid(x + nx + vx * sv, y + ny + vy * sv, z + nz + vz * sv) ? 1 : 0;
    const cornerSolid = solid(
      x + nx + ux * su + vx * sv,
      y + ny + uy * su + vy * sv,
      z + nz + uz * su + vz * sv,
    ) ? 1 : 0;
    const ao = side1 && side2 ? 0 : 3 - (side1 + side2 + cornerSolid);
    values.push(AO_LEVELS[ao]);
  }
  return values;
}

function concatBuckets(buckets: Map<number, Bucket>): MeshData {
  // Typed arrays are filled with `set()` instead of spread `push(...)`: a
  // 128×128 landscape has hundreds of thousands of vertices, and spreading
  // that many numbers overflows the call stack. The previous implementation
  // worked only for small scenes.
  let vertexCount = 0;
  let indexCount = 0;
  for (const bucket of buckets.values()) {
    vertexCount += bucket.positions.length / 3;
    indexCount += bucket.indices.length;
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 3);
  const albedos = new Float32Array(vertexCount * 3);
  const metalness = new Float32Array(vertexCount);
  const roughness = new Float32Array(vertexCount);
  const emissive = new Float32Array(vertexCount * 3);
  const subsurface = new Float32Array(vertexCount);
  const indices = new Uint32Array(indexCount);
  const groups: MeshGroup[] = [];
  let vertexOffset = 0;
  let indexOffset = 0;
  let quadCount = 0;

  for (const [material, bucket] of buckets) {
    const indexStart = indexOffset;
    positions.set(bucket.positions, vertexOffset * 3);
    normals.set(bucket.normals, vertexOffset * 3);
    uvs.set(bucket.uvs, vertexOffset * 2);
    colors.set(bucket.colors, vertexOffset * 3);
    albedos.set(bucket.albedos, vertexOffset * 3);
    metalness.set(bucket.metalness, vertexOffset);
    roughness.set(bucket.roughness, vertexOffset);
    emissive.set(bucket.emissive, vertexOffset * 3);
    subsurface.set(bucket.subsurface, vertexOffset);
    for (let i = 0; i < bucket.indices.length; i++) {
      indices[indexOffset + i] = bucket.indices[i] + vertexOffset;
    }
    indexOffset += bucket.indices.length;
    groups.push({ start: indexStart, count: bucket.indices.length, material });
    quadCount += bucket.indices.length / 6;
    vertexOffset += bucket.positions.length / 3;
  }

  return {
    positions,
    normals,
    uvs,
    colors,
    albedos,
    metalness,
    roughness,
    emissive,
    subsurface,
    indices,
    groups,
    quadCount,
  };
}

