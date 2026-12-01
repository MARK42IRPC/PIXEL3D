import type { ProjectData } from '../../../core/serialize';
import type { BakedSurface } from '../bake';
import { buildRtScene, type Vec3 } from '../core';
import { TransportScene, type SurfaceHit } from './transport';

export const FACE_WORDS = 32;
export const STATE_WORDS = 20;
export const GPU_TILE_SIZE = 4096;
export const ALIAS_BUDGET = 32 * 1024 * 1024;
export class GpuBakeUnavailable extends Error {}

export function normalCode(normal: Vec3): number {
  const axis = normal.findIndex(v => v !== 0);
  return axis * 2 + (normal[axis] > 0 ? 1 : 0);
}
export const lookupHash = (key: number): number => Math.imul(key ^ (key >>> 16), 0x7feb352d) >>> 0;

/** Walker alias table: no long cumulative sum swallowing weak light probabilities. */
export function writeAliasTable(weights: number[], output: ArrayBuffer, row: number): void {
  const n = weights.length, sum = weights.reduce((s, v) => s + v, 0);
  if (!(sum > 0) || weights.some(v => !Number.isFinite(v) || v < 0)) throw new Error('无效光源分布');
  const floats = new Float32Array(output), uints = new Uint32Array(output);
  const scaled = weights.map(w => w / sum * n), small: number[] = [], large: number[] = [];
  for (let i = 0; i < n; i++) {
    (scaled[i] < 1 ? small : large).push(i);
    const o = (row * n + i) * 4; floats[o + 2] = weights[i] / sum;
  }
  while (small.length && large.length) {
    const a = small.pop()!, b = large.pop()!, o = (row * n + a) * 4;
    floats[o] = scaled[a]; uints[o + 1] = b;
    scaled[b] -= 1 - scaled[a]; (scaled[b] < 1 ? small : large).push(b);
  }
  for (const i of [...small, ...large]) { const o = (row * n + i) * 4; floats[o] = 1; uints[o + 1] = i; }
}

export function packGpuScene(project: ProjectData, baked: BakedSurface, seed: number) {
  const scene = buildRtScene(project.world, project.materials), faces = baked.atlas.faces;
  // Rebase all positions before f32 conversion. Very wide scenes retain the f64 CPU route.
  if (Math.max(...scene.size) > 16384) throw new GpuBakeUnavailable('场景跨度超过 GPU f32 精度保护范围，使用 CPU 双精度积分');
  const transport = new TransportScene(scene, faces);
  const voxels = new Uint32Array(Math.ceil(scene.voxels.length / 4));
  for (let i = 0; i < scene.voxels.length; i++) voxels[i >>> 2] |= scene.voxels[i] << ((i & 3) * 8);
  const faceData = new ArrayBuffer(faces.length * FACE_WORDS * 4), floats = new Float32Array(faceData), uints = new Uint32Array(faceData);
  let slots = 2; while (slots < faces.length * 2) slots *= 2;
  const lookup = new Uint32Array(slots * 2), lightIds = new Uint32Array(transport.lights.map(l => l.face.id));
  const lightIndex = new Map(transport.lights.map((l, i) => [l.face.id, i]));
  for (const f of faces) {
    const o = f.id * FACE_WORDS, local = f.voxel.map((v, a) => v - scene.origin[a]) as Vec3;
    floats.set(f.p.map((v, a) => v - scene.origin[a]), o);
    floats.set(f.u, o + 4); floats[o + 7] = f.appearance.roughness;
    floats.set(f.v, o + 8); floats[o + 11] = f.appearance.metallic;
    floats.set(f.normal, o + 12); floats[o + 15] = f.appearance.subsurface;
    floats.set(f.appearance.baseColor, o + 16); uints[o + 19] = lightIndex.get(f.id) ?? 0xffffffff;
    floats.set(f.appearance.emissive, o + 20); uints.set(local, o + 24);
    uints[o + 27] = ((f.voxel[0] * 73856093 ^ f.voxel[1] * 19349663 ^ f.voxel[2] * 83492791) + (f.id + 1) * 104729 + seed) >>> 0;
    for (const [axis, vector] of [f.u, f.v].entries()) for (const sign of [-1, 1]) {
      const cell = f.voxel.map((v, a) => v + sign * vector[a]) as Vec3;
      const same = project.world.get(...cell) !== 0;
      const above = project.world.get(...cell.map((v, a) => v + f.normal[a]) as Vec3) !== 0;
      floats[o + 28 + axis * 2 + (sign > 0 ? 1 : 0)] = same !== above ? 0 : sign * (same ? -1 : 1);
    }
    const linear = local[0] + scene.size[0] * (local[1] + scene.size[1] * local[2]);
    const key = linear * 6 + normalCode(f.normal) + 1;
    let slot = lookupHash(key) & (slots - 1);
    while (lookup[slot * 2]) slot = (slot + 1) & (slots - 1);
    lookup[slot * 2] = key; lookup[slot * 2 + 1] = f.id;
  }
  const localDistributions = faces.length * 2 * lightIds.length * 16 <= ALIAS_BUDGET;
  const rows = localDistributions ? faces.length * 2 : 1;
  const aliases = new ArrayBuffer(Math.max(16, rows * lightIds.length * 16));
  if (lightIds.length) {
    if (localDistributions) for (const f of faces) for (let orientation = 0; orientation < 2; orientation++) {
      const hit: SurfaceHit = { position: f.p, normal: f.normal, voxel: f.voxel, materialId: f.materialId, t: 0 };
      const n = f.normal.map(v => v * (orientation ? -1 : 1)) as Vec3;
      writeAliasTable(transport.distribution(hit, n, f.appearance.subsurface).weights, aliases, f.id * 2 + orientation);
    } else writeAliasTable(transport.lights.map(l => l.probability), aliases, 0);
  }
  return { voxels, faceData, lookup, lightIds, aliases, size: scene.size, lookupMask: slots - 1, localDistributions };
}
