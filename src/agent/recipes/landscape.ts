import type { VoxelBuilder } from '../builder';
import type { RecipeResult } from '../ops';
import type { Box3, Vec3 } from '../geometry';
import { boxContains, unionBox } from '../geometry';
import { makeHeightmap, makeMask, pondDepthFromDistance, maskDistances, type Heightmap, type Mask } from '../terrain';
import { fbm2 } from '../noise';

/**
 * The terrain a landscape block stands on.
 *
 * `origin` anchors the block in world space; XZ starts there and `base` is
 * relative to its Y. Recipe coordinates are local, so it can be reused at another
 * world offset (for a 2×2 village, for instance).
 */

export interface PondShape {
  /** Circle center, block-local XZ. */
  cx: number;
  cz: number;
  /** Water outline radius in cells. */
  radius: number;
  /** 1 = circle; >1 stretches along X, <1 stretches along Z. */
  stretch?: number;
  /** 0..1 wobble of the shoreline. */
  wiggle?: number;
  /** Deepest water depth in cells. */
  depth?: number;
}

export interface StreamShape {
  from: [number, number];
  to: [number, number];
  width: number;
  depth: number;
}

export interface PathSpec {
  from: [number, number];
  to: [number, number];
  width: number;
  /** Sideways bend in cells at the middle. */
  bend: number;
  mat: string;
}

export interface LandscapeParams {
  size?: [number, number];
  /** Top-of-ground y for the meadow. */
  base?: number;
  seed?: string | number;
  /** Rolling amplitude of the meadow. */
  amplitude?: number;
  pond?: PondShape | false;
  /** Overrides the depth graded into the water bodies. */
  waterDepth?: number;
  streams?: StreamShape[];
  relief?: boolean;
  /** Flat ledge along the +Z edge, in cells, for a stand. */
  plinth?: { height: number; margin?: number };
  /** Corner mesas that frame the block instead of fading into air. */
  mesas?: Array<{ x: number; z: number; radius: number; height: number }>;
  paths?: PathSpec[];
  /** Corner radius of the block silhouette, in cells. */
  round?: number;
}

export interface LandscapeResult extends RecipeResult {
  surface: Heightmap;
  /** False where no actual solid surface was emitted (clip or rounded corner). */
  surfaceMask: Mask;
  waterMask: Mask;
  /** Water thickness per column, 0 = dry. */
  waterColumn: Heightmap;
  pondDepthMap: Heightmap;
}

const DEFAULT_SIZE: [number, number] = [128, 128];

export function buildLandscape(
  builder: VoxelBuilder,
  params: LandscapeParams,
  origin: Vec3 = [0, 0, 0],
  clip: Box3 | null = null,
): LandscapeResult {
  const [width, depth] = params.size ?? DEFAULT_SIZE;
  if (!(width > 0 && depth > 0)) throw new Error('landscape.size 必须为正');
  const size: [number, number] = [width, depth];
  const base = origin[1] + (params.base ?? 0);
  const seed = hashSeed(params.seed ?? 'landscape');
  const amplitude = params.amplitude ?? 2.2;
  const [originX, , originZ] = origin;

  // 1. meadow --------------------------------------------------------------
  const surface = makeHeightmap(size, (x, z) => Math.round(
    base + (fbm2((x + originX) / 19, (z + originZ) / 19, seed, 4, 0.5) - 0.5) * 2 * amplitude,
  ));

  // 2. water outlines ------------------------------------------------------
  const waterMask = makeMask(size, () => false);
  const pond = params.pond || null;
  if (pond) {
    const stretch = Math.max(0.2, pond.stretch ?? 1);
    const wiggle = pond.wiggle ?? 0.22;
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < depth; z++) {
        const dx = (x - pond.cx) / stretch;
        const dz = (z - pond.cz) * stretch;
        const distance = Math.hypot(dx, dz);
        const wobble = 1 + (fbm2((x + originX) / 11, (z + originZ) / 11, seed + 17, 3, 0.5) - 0.5) * 2 * wiggle;
        if (distance <= pond.radius * wobble) {
          waterMask[x][z] = true;
        }
      }
    }
  }
  const streamDepth = makeHeightmap(size, () => 0);
  for (const stream of params.streams ?? []) {
    carveStream(stream, size, (x, z) => {
      streamDepth[x][z] = Math.max(streamDepth[x][z], params.waterDepth ?? stream.depth);
    }, seed);
  }
  const footprint = params.round ? cornerMask(size, params.round) : null;
  if (footprint) for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) {
    if (!footprint[x][z]) waterMask[x][z] = false;
  }
  // 3. relief --------------------------------------------------------------
  if (params.relief !== false) {
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < depth; z++) {
        const edge = Math.min(x, z, width - 1 - x, depth - 1 - z);
        // Lift the border so the block reads as a cut-out of a larger world
        // rather than a plate floating in space.
        const lift = edge < 6 ? Math.round((1 - edge / 6) * 2.2) : 0;
        const ridge = Math.round(fbm2((x + originX) / 26, (z + originZ) / 26, seed + 41, 3, 0.5) * 3);
        surface[x][z] += Math.round(Math.max(lift, ridge * (lift > 0 ? 1 : 0.4)));
      }
    }
  }
  for (const mesa of params.mesas ?? []) {
    applyMesa(surface, size, mesa, seed);
  }

  // 4. pond bowl -----------------------------------------------------------
  const pondDepthMap = makeHeightmap(size, () => 0);
  const waterColumn = makeHeightmap(size, () => 0);
  const pondDistances = pond ? maskDistances(waterMask) : null;
  for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) {
    const pondThickness = pondDistances ? pondDepthFromDistance(pondDistances[x][z], params.waterDepth ?? pond?.depth ?? 6, 1.7) : 0;
    const thickness = Math.max(pondThickness, streamDepth[x][z]);
    waterMask[x][z] = thickness > 0 && (!footprint || footprint[x][z]);
    if (!waterMask[x][z]) continue;
    waterColumn[x][z] = thickness;
    surface[x][z] = base - thickness;
  }

  // Paths cap dry land only; they do not drain or punch holes in the pond.
  const pathMaterial: (string | undefined)[][] = Array.from({ length: width }, () => Array(depth));
  for (const path of params.paths ?? []) {
    forEachPathCell(path, size, (x, z) => {
      if (!waterMask[x][z]) pathMaterial[x][z] = path.mat;
    });
  }
  // 6. ledge ---------------------------------------------------------------
  if (params.plinth) {
    const margin = params.plinth.margin ?? 2;
    const ledgeHeight = Math.max(1, params.plinth.height);
    for (let x = margin; x < width - margin; x++) {
      for (let z = Math.max(0, depth - ledgeHeight - 2); z < depth; z++) {
        if (waterColumn[x][z] > 0) continue;
        surface[x][z] = Math.min(surface[x][z], base);
      }
    }
  }

  // Emit one material per cell. A shared backing plane closes deep valleys
  // between thin soil profiles, without flattening the exposed soil strata.
  let placed = 0;
  let box: Box3 | null = null;
  const surfaceMask = makeMask(size, () => false);
  const ids = new Map<string, number>();
  const put = (wx: number, y: number, wz: number, material: string) => {
    if (clip && !boxContains(clip, wx, y, wz)) return;
    let id = ids.get(material);
    if (id === undefined) {
      id = builder.requireMaterial(material);
      ids.set(material, id);
    }
    if (!builder.setId(wx, y, wz, id, { mode: 'fill' })) return;
    placed++;
    box = unionBox(box, { min: [wx, y, wz], max: [wx, y, wz] });
  };
  for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) {
    const wx = originX + x;
    const wz = originZ + z;
    const top = surface[x][z];
    const thickness = waterColumn[x][z];
    const enabled = (!footprint || footprint[x][z]) && (!clip ||
      (wx >= clip.min[0] && wx <= clip.max[0] && wz >= clip.min[2] && wz <= clip.max[2]));
    waterMask[x][z] = false;
    waterColumn[x][z] = 0;
    if (!enabled) continue;
    const soil = 3 + Math.round(fbm2(wx / 9, wz / 9, seed + 3, 2, 0.5) * 3);
    // Use the planned water outline, not the partly emitted result mask.
    const beach = thickness === 0 && isBeach(streamDepth, pondDistances, x, z, footprint);
    const eroded = top > base + 3 && fbm2(x / 5, z / 5, seed + 61, 2, 0.5) > 0.52;
    const topMaterial = thickness > 0 ? 'pebble' : pathMaterial[x][z] ?? (eroded ? 'rock' : beach ? 'sand' : grassAt(x, z, seed, top, base));
    put(wx, top, wz, topMaterial);
    let y = top - 1;
    if (thickness > 0 || beach) put(wx, y--, wz, 'sand');
    for (let k = 0; k < soil - (thickness > 0 ? 2 : 0); k++, y--) put(wx, y, wz, 'dirt');
    const bottom = Math.min(y - (thickness > 0 ? 1 : 2), base - 5);
    for (; y >= bottom; y--) put(wx, y, wz, thickness > 0 || y < base - 2 ? 'stone' : 'rock');
    for (let level = 0; level < thickness; level++) put(wx, base - level, wz, waterMaterial(x, z, level, thickness, seed));

    // Store what was actually generated or retained, not the intended map.
    const scanTop = Math.min(clip?.max[1] ?? Infinity, thickness ? base : top);
    const scanBottom = Math.max(clip?.min[1] ?? -Infinity, bottom);
    for (let sy = scanTop; sy >= scanBottom; sy--) {
      const name = builder.nameAt(wx, sy, wz);
      if (name.startsWith('water_')) {
        waterColumn[x][z]++;
      } else if (!surfaceMask[x][z] && name !== 'air') {
        surface[x][z] = sy;
        surfaceMask[x][z] = true;
      }
    }
    waterMask[x][z] = waterColumn[x][z] > 0;
    pondDepthMap[x][z] = thickness && waterMask[x][z] ? waterColumn[x][z] : 0;
  }

  return { placed, removed: 0, box, label: `地形 ${width}×${depth}`, surface, surfaceMask, waterMask, waterColumn, pondDepthMap };
}

export function waterMaterial(x: number, z: number, level: number, thickness: number, seed: number): string {
  if (level === 0) return thickness >= 4 ? 'water_deep' : 'water_shallow';
  const fraction = level / (thickness - 1);
  if (fraction > 0.88 && hash3(x, level, z, seed) < 0.2) return 'water_foam';
  return thickness >= 4 && fraction > 0.5 ? 'water_deep' : 'water_shallow';
}
function grassAt(x: number, z: number, seed: number, top: number, base: number): string {
  if (top > base + 4) return 'moss';
  const patches = fbm2(x / 7, z / 7, seed + 9, 3, 0.55);
  const fine = hash3(x, 0, z, seed + 31);
  if (fine < 0.06) return 'grass_light';
  if (patches > 0.6) return 'grass_light';
  if (patches < 0.37) return 'grass_dark';
  return 'grass_mid';
}

function isBeach(streamDepth: Heightmap, pondDistances: Heightmap | null, x: number, z: number, footprint: Mask | null): boolean {
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      if (footprint && !footprint[x + ox]?.[z + oz]) continue;
      if ((streamDepth[x + ox]?.[z + oz] ?? 0) > 0 || (pondDistances?.[x + ox]?.[z + oz] ?? -1) >= 0) return true;
    }
  }
  return false;
}

function applyMesa(
  surface: Heightmap,
  size: [number, number],
  mesa: { x: number; z: number; radius: number; height: number },
  seed: number,
): void {
  const [width, depth] = size;
  for (let x = 0; x < width; x++) {
    for (let z = 0; z < depth; z++) {
      const distance = Math.hypot(x - mesa.x, z - mesa.z) / Math.max(0.5, mesa.radius);
      if (distance > 1.2) continue;
      const wobble = 1 + (fbm2(x / 6, z / 6, seed + 77, 2, 0.5) - 0.5) * 0.7;
      const normalized = Math.min(1, distance * wobble);
      if (normalized > 1) continue;
      const height = Math.round(mesa.height * (1 - Math.pow(normalized, 4)));
      surface[x][z] += height;
    }
  }
}

/**
 * Marks the four corners outside a quarter circle. The block then reads as a
 * rounded island instead of a square plate; nothing is removed from the world
 * here, only excluded from the terrain footprint.
 */
export function cornerMask(size: [number, number], round: number): Mask {
  const [width, depth] = size;
  return makeMask(size, (x, z) => {
    const cx = Math.min(x, width - 1 - x);
    const cz = Math.min(z, depth - 1 - z);
    if (cx >= round || cz >= round) return true;
    return Math.hypot(round - cx, round - cz) <= round;
  });
}

function carveStream(
  stream: StreamShape,
  size: [number, number],
  visit: (x: number, z: number) => void,
  seed: number,
): void {
  const [width, depth] = size;
  const steps = Math.ceil(Math.hypot(stream.to[0] - stream.from[0], stream.to[1] - stream.from[1]) * 2) + 1;
  for (let step = 0; step <= steps; step++) {
    const t = step / steps;
    const cx = stream.from[0] + (stream.to[0] - stream.from[0]) * t;
    const cz = stream.from[1] + (stream.to[1] - stream.from[1]) * t;
    const bend = Math.sin(t * Math.PI) * 5 * (fbm2(cx / 20, cz / 20, seed + 5, 2, 0.5) - 0.4);
    const px = cx + bend;
    const pz = cz + bend * 0.35;
    const reach = Math.ceil(stream.width) + 1;
    for (let ox = -reach; ox <= reach; ox++) {
      for (let oz = -reach; oz <= reach; oz++) {
        const x = Math.round(px) + ox;
        const z = Math.round(pz) + oz;
        if (x < 0 || z < 0 || x >= width || z >= depth) continue;
        const wobble = stream.width + (hash3(x, 0, z, seed + 13) - 0.5) * 1.4;
        if (Math.hypot(ox, oz) > wobble) continue;
        visit(x, z);
      }
    }
  }
}

function forEachPathCell(path: PathSpec, size: [number, number], visit: (x: number, z: number) => void): void {
  const [width, depth] = size;
  const steps = Math.ceil(Math.hypot(path.to[0] - path.from[0], path.to[1] - path.from[1]) * 2) + 1;
  const radius = Math.max(0.5, path.width / 2);
  for (let step = 0; step <= steps; step++) {
    const t = step / steps;
    const cx = path.from[0] + (path.to[0] - path.from[0]) * t + Math.sin(t * Math.PI) * path.bend;
    const cz = path.from[1] + (path.to[1] - path.from[1]) * t + Math.sin(t * Math.PI) * path.bend * 0.4;
    const reach = Math.ceil(radius);
    for (let ox = -reach; ox <= reach; ox++) {
      for (let oz = -reach; oz <= reach; oz++) {
        const distance = Math.hypot(ox, oz);
        if (distance > radius) continue;
        // Irregular, sparse edge: a worn path, not a painted stripe.
        if (distance > 0 && distance > radius - 1 && hash3(ox, 1, oz, 7) < 0.45) continue;
        const x = Math.round(cx) + ox;
        const z = Math.round(cz) + oz;
        if (x < 0 || z < 0 || x >= width || z >= depth) continue;
        visit(x, z);
      }
    }
  }
}

export function hash3(x: number, y: number, z: number, seed: number): number {
  let h = (Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647) ^ Math.imul(seed | 0, 1274126177)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function hashSeed(value: string | number): number {
  if (typeof value === 'number') return value >>> 0;
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export type TerrainSurface = Heightmap;
