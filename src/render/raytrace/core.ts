import { hexToLinear, hexToSrgb255 } from '../../core/color';
import {
  resolveMaterialAppearance,
  wrapDiffuse,
  type MaterialDef,
  type ResolvedMaterial,
} from '../../core/materials';
import type { VoxelWorld } from '../../core/voxelWorld';
import { buildBrickGrid, intersectBox, skipEmptyBricks, type BrickGrid } from './topLevel';

export type Vec3 = [number, number, number];

export interface RadianceOptions {
  /** Preview-only lighting switches. Export uses bake/transport.ts. */
  worldLight?: boolean;
  sunLight?: boolean;
}

/**
 * Packed layout per material id:
 * 0..2 base linear RGB, 3 metallic, 4 roughness, 5..7 emissive linear RGB,
 * 8 emissive intensity, 9..15 random hue/sat/value/metal/rough/emissive/sub,
 * 16..18 base sRGB, 19..21 authored emissive sRGB, 22 subsurface, 23 reserved.
 *
 * Keep the WGSL shader's * 24u index stride in sync with this constant.
 */
export const MATERIAL_STRIDE = 24;
export const MAX_RAYTRACE_VOXELS = 32_000_000;

export interface RtScene {
  origin: Vec3;
  size: Vec3;
  voxels: Uint8Array;
  /** Per material id: rgb, metallic, roughness, emissive rgb, intensity, padding. */
  materials: Float32Array;
  /** CPU-only lookup used to resolve deterministic per-voxel variation. */
  materialDefs: Map<number, MaterialDef>;
  materialMax: number;
  bricks: BrickGrid;
}

export interface RtCamera {
  origin: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  fovY: number;
  aspect: number;
}

export interface RtHit {
  t: number;
  x: number;
  y: number;
  z: number;
  index: number;
  normal: Vec3;
  material: number;
}

const SUN_DIR: Vec3 = normalize([0.46, 0.82, 0.34]);
const SUN_COLOR: Vec3 = [1.0, 0.92, 0.78];
const SKY_HORIZON: Vec3 = [0.035, 0.045, 0.06];
const SKY_ZENITH: Vec3 = [0.06, 0.1, 0.17];

export function buildRtScene(
  world: VoxelWorld,
  materials: MaterialDef[],
  maxVoxels = MAX_RAYTRACE_VOXELS,
): RtScene {
  const bounds = world.bounds();
  // An empty project still needs a preview: trace a thin slab under the build
  // plane so the camera has a grounded reference instead of floating in sky.
  if (!bounds) {
    const origin: Vec3 = [-24, -1, -24];
    const size: Vec3 = [48, 2, 48];
    const voxels = new Uint8Array(size[0] * size[1] * size[2]);
    const packed = packMaterialTable(materials);
    const floor = materials[0];
    if (floor) {
      const base = hexToLinear(floor.baseColor);
      packed[0] = base[0];
      packed[1] = base[1];
      packed[2] = base[2];
      packed[3] = floor.metallic;
      packed[4] = Math.min(1, Math.max(0.08, floor.roughness));
    }
    for (let x = 0; x < size[0]; x++) {
      for (let z = 0; z < size[2]; z++) {
        voxels[x + size[0] * z] = 1;
      }
    }
    const bricks = buildBrickGrid(world, origin, size);
    for (let x = 0; x < size[0]; x++) {
      for (let z = 0; z < size[2]; z++) {
        bricks.bricks[Math.floor(x / bricks.step) + bricks.dims[0] * Math.floor(z / bricks.step)] = 1;
      }
    }
    return {
      origin,
      size,
      voxels,
      materials: packed,
      materialDefs: new Map(materials.map((material) => [material.id, material])),
      materialMax: 255,
      bricks,
    };
  }
  const origin: Vec3 = [bounds.min[0] - 1, bounds.min[1] - 1, bounds.min[2] - 1];
  const size: Vec3 = [
    bounds.max[0] - bounds.min[0] + 3,
    bounds.max[1] - bounds.min[1] + 3,
    bounds.max[2] - bounds.min[2] + 3,
  ];
  const volume = size[0] * size[1] * size[2];
  if (volume > maxVoxels) {
    throw new Error(
      `光追区域 ${size[0]}×${size[1]}×${size[2]} 超过 ${(maxVoxels / 1e6).toFixed(0)}M 体素上限`,
    );
  }

  const voxels = new Uint8Array(volume);
  const strideX = 1;
  const strideY = size[0];
  const strideZ = size[0] * size[1];
  world.forEachVoxel((x, y, z, material) => {
    const ix = x - origin[0];
    const iy = y - origin[1];
    const iz = z - origin[2];
    voxels[ix * strideX + iy * strideY + iz * strideZ] = material;
  });

  const packed = packMaterialTable(materials);

  const bricks = buildBrickGrid(world, origin, size);
  return {
    origin,
    size,
    voxels,
    materials: packed,
    materialDefs: new Map(materials.map((material) => [material.id, material])),
    materialMax: 255,
    bricks,
  };
}

export function packMaterialTable(materials: MaterialDef[]): Float32Array {
  const packed = new Float32Array(255 * MATERIAL_STRIDE);
  for (const material of materials) {
    if (material.id < 1 || material.id > 255) continue;
    const base = hexToLinear(material.baseColor);
    const emissive = hexToLinear(material.emissive);
    const baseSrgb = hexToSrgb255(material.baseColor).map((value) => value / 255);
    const emissiveSrgb = hexToSrgb255(material.emissive).map((value) => value / 255);
    const offset = (material.id - 1) * MATERIAL_STRIDE;
    packed[offset] = base[0];
    packed[offset + 1] = base[1];
    packed[offset + 2] = base[2];
    packed[offset + 3] = material.metallic;
    packed[offset + 4] = Math.min(1, Math.max(0.08, material.roughness));
    packed[offset + 5] = emissive[0];
    packed[offset + 6] = emissive[1];
    packed[offset + 7] = emissive[2];
    packed[offset + 8] = material.emissiveIntensity;
    packed[offset + 9] = material.randomization.hue;
    packed[offset + 10] = material.randomization.saturation;
    packed[offset + 11] = material.randomization.value;
    packed[offset + 12] = material.randomization.metallic;
    packed[offset + 13] = material.randomization.roughness;
    packed[offset + 14] = material.randomization.emissive;
    packed[offset + 15] = material.randomization.subsurface;
    packed[offset + 16] = baseSrgb[0];
    packed[offset + 17] = baseSrgb[1];
    packed[offset + 18] = baseSrgb[2];
    packed[offset + 19] = emissiveSrgb[0];
    packed[offset + 20] = emissiveSrgb[1];
    packed[offset + 21] = emissiveSrgb[2];
    packed[offset + 22] = material.subsurface;
  }
  return packed;
}

function appearanceAt(
  scene: RtScene,
  materialId: number,
  x: number,
  y: number,
  z: number,
): ResolvedMaterial {
  const def = scene.materialDefs.get(materialId);
  if (def) return resolveMaterialAppearance(def, x, y, z);
  const offset = (materialId - 1) * MATERIAL_STRIDE;
  return {
    baseColor: [scene.materials[offset], scene.materials[offset + 1], scene.materials[offset + 2]],
    metallic: scene.materials[offset + 3],
    roughness: scene.materials[offset + 4],
    emissive: [
      scene.materials[offset + 5] * scene.materials[offset + 8],
      scene.materials[offset + 6] * scene.materials[offset + 8],
      scene.materials[offset + 7] * scene.materials[offset + 8],
    ],
    subsurface: scene.materials[offset + 22],
  };
}

export function traceDda(scene: RtScene, origin: Vec3, direction: Vec3, maxDistance = 1e5): RtHit | null {
  return traceDdaRange(scene, origin, direction, 0, 0, 0, scene.size[0], scene.size[1], scene.size[2], maxDistance);
}

function traceDdaRange(
  scene: RtScene,
  origin: Vec3,
  direction: Vec3,
  rangeMinX: number,
  rangeMinY: number,
  rangeMinZ: number,
  rangeMaxX: number,
  rangeMaxY: number,
  rangeMaxZ: number,
  maxDistance: number,
): RtHit | null {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = direction;
  const sx = scene.size[0];
  const sy = scene.size[1];
  const sz = scene.size[2];
  const [bx, by, bz] = scene.origin;

  const localMin: Vec3 = [bx + rangeMinX, by + rangeMinY, bz + rangeMinZ];
  const localMax: Vec3 = [bx + rangeMaxX, by + rangeMaxY, bz + rangeMaxZ];
  const box = intersectBox(origin, direction, localMin, localMax);
  if (!box) return null;

  const invX = dx === 0 ? Infinity : 1 / dx;
  const invY = dy === 0 ? Infinity : 1 / dy;
  const invZ = dz === 0 ? Infinity : 1 / dz;

  let tMin = Math.max(box.tMin, 0);
  let tMax = Math.min(box.tMax, maxDistance);

  for (let axis = 0; axis < 3; axis++) {
    const o = axis === 0 ? ox : axis === 1 ? oy : oz;
    const d = axis === 0 ? dx : axis === 1 ? dy : dz;
    const lo = axis === 0 ? localMin[0] : axis === 1 ? localMin[1] : localMin[2];
    const hi = axis === 0 ? localMax[0] : axis === 1 ? localMax[1] : localMax[2];
    if (d === 0) {
      if (o < lo || o >= hi) return null;
      continue;
    }
    const t1 = (lo - o) / d;
    const t2 = (hi - o) / d;
    const near = Math.min(t1, t2);
    const far = Math.max(t1, t2);
    if (near > tMin) {
      tMin = near;
    }
    tMax = Math.min(tMax, far);
    if (tMin > tMax) return null;
  }

  let startT = Math.max(tMin, 0) + 1e-5;
  const skipped = skipEmptyBricks(scene.bricks, origin, direction, startT, tMax);
  if (skipped === null) return null;
  if (skipped > startT) startT = skipped;
  let px = ox + dx * startT;
  let py = oy + dy * startT;
  let pz = oz + dz * startT;
  let ix = Math.floor(px - bx);
  let iy = Math.floor(py - by);
  let iz = Math.floor(pz - bz);
  if (ix < rangeMinX || iy < rangeMinY || iz < rangeMinZ || ix >= rangeMaxX || iy >= rangeMaxY || iz >= rangeMaxZ) return null;

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const deltaX = stepX === 0 ? Infinity : Math.abs(invX);
  const deltaY = stepY === 0 ? Infinity : Math.abs(invY);
  const deltaZ = stepZ === 0 ? Infinity : Math.abs(invZ);

  const boundaryX = stepX > 0 ? ix + 1 : ix;
  const boundaryY = stepY > 0 ? iy + 1 : iy;
  const boundaryZ = stepZ > 0 ? iz + 1 : iz;
  let tX = stepX === 0 ? Infinity : (bx + boundaryX - ox) * invX;
  let tY = stepY === 0 ? Infinity : (by + boundaryY - oy) * invY;
  let tZ = stepZ === 0 ? Infinity : (bz + boundaryZ - oz) * invZ;
  while (tX < startT) tX += deltaX;
  while (tY < startT) tY += deltaY;
  while (tZ < startT) tZ += deltaZ;

  let t = startT;
  let normal = flip(direction);
  const strideY = sx;
  const strideZ = sx * sy;
  let index = ix + iy * strideY + iz * strideZ;

  // A ray may start inside a solid voxel (shadow rays do), so the origin cell
  // is only reported when the ray actually entered from outside.
  let skipOriginCell = scene.voxels[index] !== 0 && tMin <= 0;

  for (let guard = 0; guard < 4096; guard++) {
    if (t > tMax) return null;
    const material = scene.voxels[index];
    if (material !== 0) {
      if (!skipOriginCell) return { t, x: ix + bx, y: iy + by, z: iz + bz, index, normal, material };
      skipOriginCell = false;
    }
    if (tX < tY && tX < tZ) {
      ix += stepX; t = tX; tX += deltaX; normal = [-stepX, 0, 0];
    } else if (tY < tZ) {
      iy += stepY; t = tY; tY += deltaY; normal = [0, -stepY, 0];
    } else {
      iz += stepZ; t = tZ; tZ += deltaZ; normal = [0, 0, -stepZ];
    }
    if (ix < rangeMinX || iy < rangeMinY || iz < rangeMinZ || ix >= rangeMaxX || iy >= rangeMaxY || iz >= rangeMaxZ) return null;
    index = ix + iy * strideY + iz * strideZ;
  }
  return null;
}

export function cameraRay(camera: RtCamera, px: number, py: number, width: number, height: number): Vec3 {
  const tanY = Math.tan(camera.fovY * 0.5);
  const sx = (2 * (px + 0.5) / width - 1) * tanY * camera.aspect;
  const sy = (1 - 2 * (py + 0.5) / height) * tanY;
  return normalize([
    camera.forward[0] + camera.right[0] * sx + camera.up[0] * sy,
    camera.forward[1] + camera.right[1] * sx + camera.up[1] * sy,
    camera.forward[2] + camera.right[2] * sx + camera.up[2] * sy,
  ]);
}

/**
 * Traces a preview radiance path. Export has its own unclipped transport
 * integrator in bake/transport.ts; preview approximations must not enter baking.
 */
export function traceRadiance(
  scene: RtScene,
  startOrigin: Vec3,
  startDir: Vec3,
  rng: () => number,
  maxBounces = 3,
  options: RadianceOptions = {},
): Vec3 {
  const worldLight = options.worldLight ?? true;
  const sunLight = options.sunLight ?? true;
  let origin = startOrigin;
  let dir = startDir;
  let radiance: Vec3 = [0, 0, 0];
  let throughput: Vec3 = [1, 1, 1];

  for (let bounce = 0; bounce < maxBounces; bounce++) {
    const hit = traceDda(scene, origin, dir);
    if (!hit) {
      if (worldLight) {
        const sky = skyColor(dir);
        radiance[0] += throughput[0] * sky[0];
        radiance[1] += throughput[1] * sky[1];
        radiance[2] += throughput[2] * sky[2];
      }
      break;
    }

    const appearance = appearanceAt(scene, hit.material, hit.x, hit.y, hit.z);
    const albedo: Vec3 = appearance.baseColor;
    const metallic = appearance.metallic;
    const roughness = appearance.roughness;
    const emissive: Vec3 = appearance.emissive;
    const subsurface = appearance.subsurface;
    // Subsurface: light bleeds past the terminator (wrapped diffuse) so back-lit
    // thin walls glow instead of going black.
    const sunWrapped = wrapDiffuse(
      subsurface,
      hit.normal[0] * SUN_DIR[0] + hit.normal[1] * SUN_DIR[1] + hit.normal[2] * SUN_DIR[2],
    );
    radiance[0] += throughput[0] * emissive[0];
    radiance[1] += throughput[1] * emissive[1];
    radiance[2] += throughput[2] * emissive[2];

    const n = hit.normal;
    const point: Vec3 = [origin[0] + dir[0] * hit.t + n[0] * 1e-3, origin[1] + dir[1] * hit.t + n[1] * 1e-3, origin[2] + dir[2] * hit.t + n[2] * 1e-3];
    const cosTheta = Math.max(0, -(dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2]));

    if (worldLight) {
      // Sky light: a cheap ambient term so shadowed creases are dark, not black.
      const skyAmbient: Vec3 = [0.16, 0.19, 0.24];
      const skyWeight = (0.55 + 0.45 * n[1]) * (1 + subsurface * 0.5);
      radiance[0] += throughput[0] * albedo[0] * (1 - metallic) * skyAmbient[0] * skyWeight;
      radiance[1] += throughput[1] * albedo[1] * (1 - metallic) * skyAmbient[1] * skyWeight;
      radiance[2] += throughput[2] * albedo[2] * (1 - metallic) * skyAmbient[2] * skyWeight;
    }

    if (sunLight) {
      // Direct sunlight with a hard visibility ray.
      const shadow = traceDda(scene, point, SUN_DIR, 4096);
      if (!shadow) {
        if (sunWrapped > 0) {
          radiance[0] += throughput[0] * albedo[0] * (1 - metallic) * sunWrapped * SUN_COLOR[0] * 2.6;
          radiance[1] += throughput[1] * albedo[1] * (1 - metallic) * sunWrapped * SUN_COLOR[1] * 2.6;
          radiance[2] += throughput[2] * albedo[2] * (1 - metallic) * sunWrapped * SUN_COLOR[2] * 2.6;
        }
        const reflected: Vec3 = [
          dir[0] - 2 * (dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2]) * n[0],
          dir[1] - 2 * (dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2]) * n[1],
          dir[2] - 2 * (dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2]) * n[2],
        ];
        const specBase = Math.max(0, -(reflected[0] * SUN_DIR[0] + reflected[1] * SUN_DIR[1] + reflected[2] * SUN_DIR[2]));
        const exponent = 4 + (1 - roughness) * (1 - roughness) * 90;
        const spec = Math.pow(specBase, exponent);
        const fresnel = 0.04 + 0.96 * Math.pow(1 - cosTheta, 5);
        const sunSpec = spec * fresnel * (1 - roughness * 0.7);
        radiance[0] += throughput[0] * Math.min(sunSpec, 1.2) * SUN_COLOR[0] * 2.2;
        radiance[1] += throughput[1] * Math.min(sunSpec, 1.2) * SUN_COLOR[1] * 2.2;
        radiance[2] += throughput[2] * Math.min(sunSpec, 1.2) * SUN_COLOR[2] * 2.2;
      }
    }

    const f0: Vec3 = [
      0.08 * (1 - metallic) + albedo[0] * metallic,
      0.08 * (1 - metallic) + albedo[1] * metallic,
      0.08 * (1 - metallic) + albedo[2] * metallic,
    ];
    const fresnel: Vec3 = [
      f0[0] + (1 - f0[0]) * Math.pow(1 - cosTheta, 5),
      f0[1] + (1 - f0[1]) * Math.pow(1 - cosTheta, 5),
      f0[2] + (1 - f0[2]) * Math.pow(1 - cosTheta, 5),
    ];
    // Keep the specular branch rare for dielectrics; metals reflect almost fully.
    const pSpec = metallic > 0.5
      ? 0.7 + metallic * 0.25
      : Math.min(0.5, Math.max(0.06, (fresnel[0] + fresnel[1] + fresnel[2]) / 3));

    if (rng() < pSpec) {
      let newDir: Vec3 | null = null;
      for (let attempt = 0; attempt < 4 && !newDir; attempt++) {
        const half = sampleGgxHalf(n, roughness, rng);
        const candidate = reflect(dir, half);
        if (candidate[0] * n[0] + candidate[1] * n[1] + candidate[2] * n[2] > 1e-4) newDir = candidate;
      }
      // A half-vector below the surface is a sampling miss; fall back to diffuse
      // rather than dropping the sample, which would show up as black speckles.
      if (!newDir) {
        newDir = cosineHemisphere(n, rng);
        const diffuseFallback: Vec3 = [
          albedo[0] * (1 - metallic) * (1 - fresnel[0]),
          albedo[1] * (1 - metallic) * (1 - fresnel[1]),
          albedo[2] * (1 - metallic) * (1 - fresnel[2]),
        ];
        origin = point;
        dir = newDir;
        throughput[0] *= diffuseFallback[0] / (1 - pSpec);
        throughput[1] *= diffuseFallback[1] / (1 - pSpec);
        throughput[2] *= diffuseFallback[2] / (1 - pSpec);
        continue;
      }
      origin = point;
      dir = newDir;
      throughput[0] *= fresnel[0] / pSpec;
      throughput[1] *= fresnel[1] / pSpec;
      throughput[2] *= fresnel[2] / pSpec;
    } else {
      const newDir = cosineHemisphere(n, rng);
      const diffuse: Vec3 = [
        albedo[0] * (1 - metallic) * (1 - fresnel[0]),
        albedo[1] * (1 - metallic) * (1 - fresnel[1]),
        albedo[2] * (1 - metallic) * (1 - fresnel[2]),
      ];
      origin = point;
      dir = newDir;
      throughput[0] *= diffuse[0] / (1 - pSpec);
      throughput[1] *= diffuse[1] / (1 - pSpec);
      throughput[2] *= diffuse[2] / (1 - pSpec);
    }

    if (bounce >= 1) {
      const survival = Math.min(0.95, Math.max(0.1, (throughput[0] + throughput[1] + throughput[2]) / 3));
      if (rng() > survival) break;
      throughput[0] /= survival;
      throughput[1] /= survival;
      throughput[2] /= survival;
    }
    const cap = 12;
    throughput[0] = Math.min(throughput[0], cap);
    throughput[1] = Math.min(throughput[1], cap);
    throughput[2] = Math.min(throughput[2], cap);
  }

  return [
    clampRadiance(radiance[0]),
    clampRadiance(radiance[1]),
    clampRadiance(radiance[2]),
  ];
}

export function sampleScene(scene: RtScene, camera: RtCamera, px: number, py: number, width: number, height: number, seed: number, maxBounces = 3): Vec3 {
  const rng = xorshift32(seed);
  const direction = cameraRay(camera, px, py, width, height);
  return traceRadiance(scene, camera.origin, direction, rng, maxBounces);
}

export function toneMap(value: number): number {
  const x = Math.max(0, value) * 0.9;
  const mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  const clamped = Math.min(1, Math.max(0, mapped));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

export function xorshift32(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

export function skyColor(dir: Vec3): Vec3 {
  const t = Math.min(1, Math.max(0, dir[1] * 0.5 + 0.5));
  const base: Vec3 = [
    SKY_HORIZON[0] + (SKY_ZENITH[0] - SKY_HORIZON[0]) * t,
    SKY_HORIZON[1] + (SKY_ZENITH[1] - SKY_HORIZON[1]) * t,
    SKY_HORIZON[2] + (SKY_ZENITH[2] - SKY_HORIZON[2]) * t,
  ];
  const sun = Math.max(0, dir[0] * SUN_DIR[0] + dir[1] * SUN_DIR[1] + dir[2] * SUN_DIR[2]);
  const glow = Math.pow(sun, 64) * 0.45 + Math.pow(sun, 8) * 0.01;
  return [
    base[0] + SUN_COLOR[0] * glow,
    base[1] + SUN_COLOR[1] * glow,
    base[2] + SUN_COLOR[2] * glow,
  ];
}

function reflect(dir: Vec3, normal: Vec3): Vec3 {
  const dot = dir[0] * normal[0] + dir[1] * normal[1] + dir[2] * normal[2];
  return [dir[0] - 2 * dot * normal[0], dir[1] - 2 * dot * normal[1], dir[2] - 2 * dot * normal[2]];
}

function cosineHemisphere(normal: Vec3, rng: () => number): Vec3 {
  const r1 = rng();
  const r2 = rng();
  const radius = Math.sqrt(r1);
  const phi = 2 * Math.PI * r2;
  const localX = radius * Math.cos(phi);
  const localY = radius * Math.sin(phi);
  const localZ = Math.sqrt(Math.max(0, 1 - r1));
  const [t, b] = tangentFrame(normal);
  const result: Vec3 = [
    t[0] * localX + b[0] * localY + normal[0] * localZ,
    t[1] * localX + b[1] * localY + normal[1] * localZ,
    t[2] * localX + b[2] * localY + normal[2] * localZ,
  ];
  const length = Math.hypot(result[0], result[1], result[2]) || 1;
  return [result[0] / length, result[1] / length, result[2] / length];
}

function sampleGgxHalf(normal: Vec3, roughness: number, rng: () => number): Vec3 {
  const alpha = Math.max(0.02, roughness * roughness);
  const u1 = rng();
  const u2 = rng();
  const phi = 2 * Math.PI * u1;
  const cosTheta = Math.sqrt((1 - u2) / (1 + (alpha * alpha - 1) * u2));
  const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
  const [t, b] = tangentFrame(normal);
  const half: Vec3 = [
    t[0] * sinTheta * Math.cos(phi) + b[0] * sinTheta * Math.sin(phi) + normal[0] * cosTheta,
    t[1] * sinTheta * Math.cos(phi) + b[1] * sinTheta * Math.sin(phi) + normal[1] * cosTheta,
    t[2] * sinTheta * Math.cos(phi) + b[2] * sinTheta * Math.sin(phi) + normal[2] * cosTheta,
  ];
  return normalize(half);
}

function tangentFrame(normal: Vec3): [Vec3, Vec3] {
  const sign = normal[2] >= 0 ? 1 : -1;
  const a = -1 / (sign + normal[2]);
  const b = normal[0] * normal[1] * a;
  return [
    [1 + sign * normal[0] * normal[0] * a, sign * b, -sign * normal[0]],
    [b, sign + normal[1] * normal[1] * a, -normal[1]],
  ];
}

export function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function clampRadiance(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(32, Math.max(0, value));
}

function flip(v: Vec3): Vec3 {
  return [-v[0], -v[1], -v[2]];
}





