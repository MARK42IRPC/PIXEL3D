import { AIR, chunkCoord } from '../core/constants';
import type { MaterialRandomization } from '../core/materials';
import type { SceneMarkers } from '../core/markers';
import { getAgentMarkers, setAgentMarkers } from './markers';
import { getAgentSettings, setAgentSettings } from './project';
import type { ProjectSettings } from '../core/serialize';
import type { MaterialSeed } from './presets';
import { VoxelWorld } from '../core/voxelWorld';
import type { Box3, Vec3 } from './geometry';
import { boxFrom, intersectBox, normalizeBox, unionBox } from './geometry';
import { hashString, latticeHash, mulberry32 } from './noise';
import {
  discCells,
  ellipsoidCells,
  cylinderCells,
  lineCells,
  boxCells,
  wedgeCells,
  type Axis,
  type CapsuleShape,
  type OrganicShape,
  type WedgeFacing,
} from './shapes';

/**
 * The modeling surface an agent drives.
 *
 * Everything is expressed in world voxel coordinates and speaks material *names*
 * so recipes read like a description of the place. A write records the previous
 * value, which makes batches undoable, measurable and exportable without a
 * separate diff pass.
 */

export interface WriteStats {
  placed: number;
  replaced: number;
  removed: number;
  skippedSame: number;
  skippedProtected: number;
}

export interface WriteRegion {
  box: Box3 | null;
  placed: number;
  removed: number;
}

const MATERIAL_NAME = /^.{1,64}$/u;
const MAX_NEW_CHUNKS = 512;
const MAX_BATCH_WRITES = 1_000_000;
type VoxelChange = { x: number; y: number; z: number; before: number };
type Snapshot = { voxels: VoxelChange[]; markers: SceneMarkers | undefined; settings: Readonly<ProjectSettings> };

export class VoxelBuilder {
  readonly world: VoxelWorld;
  private materialsById = new Map<number, MaterialSeed>();
  private materialsByName = new Map<string, number>();
  private nextMaterialId = 1;
  private protectedRegion: Box3 | null = null;
  private snapshot: Snapshot | null = null;
  private chunkLimit = Infinity;
  private writesRemaining = Infinity;

  constructor(world?: VoxelWorld) {
    this.world = world ?? new VoxelWorld();
  }

  /**
   * Background material for terrain fills. It shares the name `air` with the
   * empty cell, which keeps `get()` and `world.get()` directly comparable.
   */
  static readonly AIR = 'air';

  registerMaterial(seed: MaterialSeed): number {
    if (typeof seed.name !== 'string' || !MATERIAL_NAME.test(seed.name) || !seed.name.trim() || seed.name === VoxelBuilder.AIR) {
      throw new Error('材质名需要 1–64 个字符，且不能使用保留名 air');
    }
    if (this.materialsByName.has(seed.name)) {
      throw new Error(`材质名 "${seed.name}" 已存在`);
    }
    while (this.materialsById.has(this.nextMaterialId)) this.nextMaterialId++;
    if (this.nextMaterialId > 255) throw new Error('材质数量已达上限 255');
    const id = this.nextMaterialId++;
    this.materialsById.set(id, { ...seed, randomization: { ...(seed.randomization ?? {}) } });
    this.materialsByName.set(seed.name, id);
    return id;
  }

  /** Registers a batch of seeds, skipping names that already exist. */
  registerMaterials(seeds: MaterialSeed[]): string[] {
    const added: string[] = [];
    for (const seed of seeds) {
      if (this.materialsByName.has(seed.name)) continue;
      this.registerMaterial(seed);
      added.push(seed.name);
    }
    return added;
  }

  /**
   * Loads a palette that already has ids (from a saved scene). Ids are kept, so
   * voxel data still points at the same material after a reload.
   */
  importMaterials(seeds: Array<MaterialSeed & { id: number }>): void {
    for (const seed of seeds) {
      this.materialsById.set(seed.id, {
        ...seed,
        randomization: { ...(seed.randomization ?? {}) },
      });
      if (!this.materialsByName.has(seed.name)) this.materialsByName.set(seed.name, seed.id);
    }
  }

  /** Creates a material, or updates the existing one with the same name. */
  ensureMaterial(seed: MaterialSeed): number {
    const existing = this.materialsByName.get(seed.name);
    if (existing === undefined) return this.registerMaterial(seed);
    this.materialsById.set(existing, {
      ...seed,
      randomization: { ...(seed.randomization ?? {}) },
    });
    return existing;
  }

  get seedCount(): number {
    return this.materialsById.size;
  }

  hasMaterial(name: string): boolean {
    return name === VoxelBuilder.AIR || this.materialsByName.has(name);
  }

  requireMaterial(name: string): number {
    const id = this.materialsByName.get(name);
    if (id === undefined) {
      const known = [...this.materialsByName.keys()].sort();
      throw new Error(
        `未知材质 "${name}"。已注册 ${known.length} 个：${known.slice(0, 24).join(', ')}${known.length > 24 ? ' …' : ''}`,
      );
    }
    return id;
  }

  materialNames(): string[] {
    return [...this.materialsByName.keys()].sort();
  }

  materialSeeds(): Array<MaterialSeed & { id: number }> {
    return [...this.materialsById].map(([id, seed]) => ({ ...seed, id }));
  }

  materialIdList(): number[] {
    return [...this.materialsById.keys()].sort((a, b) => a - b);
  }

  /** Material id at a cell; 0 for air. */
  idAt(x: number, y: number, z: number): number {
    return this.world.get(x, y, z);
  }

  /** Material name at a cell; `air` for empty space. */
  nameAt(x: number, y: number, z: number): string {
    const id = this.world.get(x, y, z);
    if (id === AIR) return VoxelBuilder.AIR;
    return this.materialsById.get(id)?.name ?? `#${id}`;
  }

  /** Column height: highest non-empty cell in a column, or null. */
  surfaceY(x: number, z: number, from = 255, downTo = -64): number | null {
    for (let y = from; y >= downTo; y--) {
      if (this.world.get(x, y, z) !== AIR) return y;
    }
    return null;
  }

  column(x: number, z: number, fromY: number, toY: number): number[] {
    const out: number[] = [];
    for (let y = Math.max(fromY, toY); y >= Math.min(fromY, toY); y--) {
      out.push(this.world.get(x, y, z));
    }
    return out;
  }

  /**
   * Protects a box from every later destructive op in this builder's lifetime.
   * The CLI sets it when the agent is patching an existing scene: "do not
   * wreck what is already there" is the most common safety requirement.
   */
  protect(box: Box3 | null): void {
    this.protectedRegion = box ?? this.protectedRegion;
  }

  clearProtection(): void {
    this.protectedRegion = null;
  }

  protectedBox(): Box3 | null {
    return this.protectedRegion;
  }

  isProtected(x: number, y: number, z: number): boolean {
    const box = this.protectedRegion;
    if (!box) return false;
    return x >= box.min[0] && x <= box.max[0]
      && y >= box.min[1] && y <= box.max[1]
      && z >= box.min[2] && z <= box.max[2];
  }

  /** Starts recording previous values for a later rollback. */
  beginSnapshot(): void {
    if (this.snapshot) throw new Error('已有进行中的体素事务');
    this.snapshot = { voxels: [], markers: getAgentMarkers(this.world), settings: getAgentSettings(this.world) };
  }

  beginBatchBudget(): () => void {
    const previousLimit = this.chunkLimit;
    const previousWrites = this.writesRemaining;
    this.chunkLimit = Math.min(previousLimit, this.world.chunks.size + MAX_NEW_CHUNKS);
    this.writesRemaining = Math.min(previousWrites, MAX_BATCH_WRITES);
    return () => { this.chunkLimit = previousLimit; this.writesRemaining = previousWrites; };
  }

  endSnapshot(): VoxelChange[] {
    const taken = this.snapshot?.voxels ?? [];
    this.snapshot = null;
    return taken;
  }

  /** Rolls the current snapshot back and returns how many voxel cells changed. */
  rollback(): number {
    const taken = this.snapshot;
    if (!taken) return 0;
    this.snapshot = null;
    let reverted = 0;
    for (let i = taken.voxels.length - 1; i >= 0; i--) {
      const item = taken.voxels[i];
      if (this.world.set(item.x, item.y, item.z, item.before)) reverted += 1;
    }
    if (taken.markers !== getAgentMarkers(this.world)) setAgentMarkers(this.world, taken.markers);
    if (taken.settings !== getAgentSettings(this.world)) setAgentSettings(this.world, taken.settings);
    return reverted;
  }

  private write(
    x: number,
    y: number,
    z: number,
    material: number,
    options: { mode: 'replace' | 'fill' | 'overlay'; protect: boolean },
    region: WriteRegion,
    stats: WriteStats,
  ): void {
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(z)) {
      // TypedArray access with a fractional index is a silent no-op, which is
      // exactly the kind of bug a modeling loop must not hide.
      throw new Error(`体素坐标必须为整数，收到 (${x}, ${y}, ${z})`);
    }
    const before = this.world.get(x, y, z);
    if (options.mode === 'fill' && before !== AIR) {
      stats.skippedSame += 1;
      return;
    }
    if (before === material) {
      stats.skippedSame += 1;
      return;
    }
    if (before !== AIR && options.protect && this.isProtected(x, y, z)) {
      stats.skippedProtected += 1;
      return;
    }
    this.store(x, y, z, material, before);
    if (material === AIR) {
      stats.removed += 1;
      region.removed += 1;
    } else {
      if (before === AIR) stats.placed += 1;
      else stats.replaced += 1;
      region.placed += 1;
    }
    region.box = unionBox(region.box, { min: [x, y, z], max: [x, y, z] });
  }

  private forEachCell(
    cells: Iterable<Vec3>,
    material: number,
    options: { mode: 'replace' | 'fill' | 'overlay'; protect: boolean; clip?: Box3 | null; skip?: (x: number, y: number, z: number) => boolean },
    region: WriteRegion,
    stats: WriteStats,
  ): void {
    for (const [x, y, z] of cells) {
      if (options.clip) {
        const c = options.clip;
        if (x < c.min[0] || x > c.max[0] || y < c.min[1] || y > c.max[1] || z < c.min[2] || z > c.max[2]) continue;
      }
      if (options.skip?.(x, y, z)) continue;
      this.write(x, y, z, material, options, region, stats);
    }
  }

  /** Set, fill or overlay every cell of an arbitrary cell iterable. */
  paint(
    cells: Iterable<Vec3>,
    material: string,
    options: {
      mode?: 'replace' | 'fill' | 'overlay';
      protect?: boolean;
      clip?: Box3 | null;
      skip?: (x: number, y: number, z: number) => boolean;
    } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    const mode = options.mode ?? 'replace';
    const protect = options.protect ?? true;
    const id = material === VoxelBuilder.AIR ? AIR : this.requireMaterial(material);
    const stats: WriteStats = { placed: 0, replaced: 0, removed: 0, skippedSame: 0, skippedProtected: 0 };
    const region: WriteRegion = { box: null, placed: 0, removed: 0 };
    this.forEachCell(cells, id, { mode, protect, clip: options.clip, skip: options.skip }, region, stats);
    return { stats, region };
  }

  box(
    a: readonly number[],
    b: readonly number[],
    material: string,
    options: { hollow?: boolean; mode?: 'replace' | 'fill' | 'overlay'; protect?: boolean } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    const box = normalizeBox(a, b);
    return this.paint(boxCells(box, options.hollow ?? false), material, options);
  }

  ellipsoid(
    center: Vec3,
    radii: Vec3,
    material: string,
    options: OrganicShape & { mode?: 'replace' | 'fill' | 'overlay'; protect?: boolean; clip?: Box3 | null } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    // The op's center is a voxel index; the sampler evaluates voxel centres.
    const sampleCenter: Vec3 = [center[0] + 0.5, center[1] + 0.5, center[2] + 0.5];
    return this.paint(ellipsoidCells(sampleCenter, radii, options), material, options);
  }

  cylinder(
    base: Vec3,
    radius: number,
    height: number,
    material: string,
    options: CapsuleShape & { axis?: Axis; mode?: 'replace' | 'fill' | 'overlay'; protect?: boolean; clip?: Box3 | null } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    return this.paint(cylinderCells(base, radius, height, options.axis ?? 1, options), material, options);
  }

  line(
    from: Vec3,
    to: Vec3,
    radius: number,
    material: string,
    options: { mode?: 'replace' | 'fill' | 'overlay'; protect?: boolean; clip?: Box3 | null } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    return this.paint(lineCells(from, to, radius), material, options);
  }

  disc(
    center: Vec3,
    radius: number,
    material: string,
    options: { axis?: Axis; edgeNoise?: number; seed?: number; innerRadius?: number; mode?: 'replace' | 'fill' | 'overlay'; protect?: boolean; clip?: Box3 | null } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    return this.paint(
      discCells(center, radius, options.axis ?? 1, options.edgeNoise ?? 0, options.seed ?? 1, options.innerRadius ?? 0),
      material,
      options,
    );
  }

  wedge(
    a: readonly number[],
    b: readonly number[],
    facing: WedgeFacing,
    material: string,
    options: { invert?: boolean; mode?: 'replace' | 'fill' | 'overlay'; protect?: boolean; clip?: Box3 | null } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    const box = normalizeBox(a, b);
    return this.paint(wedgeCells(box, facing, options.invert ?? false), material, options);
  }

  clear(cells: Iterable<Vec3>, options: { protect?: boolean; clip?: Box3 | null } = {}): { stats: WriteStats; region: WriteRegion } {
    const stats: WriteStats = { placed: 0, replaced: 0, removed: 0, skippedSame: 0, skippedProtected: 0 };
    const region: WriteRegion = { box: null, placed: 0, removed: 0 };
    this.forEachCell(cells, AIR, { mode: 'replace', protect: options.protect ?? true, clip: options.clip }, region, stats);
    return { stats, region };
  }

  /**
   * `replace`: paint every cell (the material at the same cell is overwritten).
   * `onlyAir`: paint only cells that are currently empty.
   */
  set(x: number, y: number, z: number, material: string, options: { mode?: 'replace' | 'fill'; protect?: boolean } = {}): boolean {
    const id = material === VoxelBuilder.AIR ? AIR : this.requireMaterial(material);
    return this.setId(x, y, z, id, options);
  }

  setId(x: number, y: number, z: number, id: number, options: { mode?: 'replace' | 'fill'; protect?: boolean } = {}): boolean {
    if (![x, y, z].every(Number.isSafeInteger)) throw new Error('体素坐标必须为整数');
    if (id !== AIR && !this.materialsById.has(id)) throw new Error(`未知材质 #${id}`);
    const before = this.world.get(x, y, z);
    if (before === id || (before !== AIR && (options.mode === 'fill' || (options.protect !== false && this.isProtected(x, y, z))))) return false;
    this.store(x, y, z, id, before);
    return true;
  }

  private store(x: number, y: number, z: number, id: number, before: number): void {
    if (this.writesRemaining-- <= 0) throw new Error(`单批次最多写入 ${MAX_BATCH_WRITES} 格，请拆分批次`);
    if (id !== AIR && this.world.chunks.size >= this.chunkLimit && !this.world.getChunk(chunkCoord(x), chunkCoord(y), chunkCoord(z))) {
      throw new Error(`单批次最多新增 ${MAX_NEW_CHUNKS} 个 chunk`);
    }
    this.snapshot?.voxels.push({ x, y, z, before });
    this.world.set(x, y, z, id);
  }

  /**
   * Lowers every column in `region` to `height`. Cells above are removed, and
   * the cell at `height` receives `surface` when given. This is what makes
   * "re-shape the terrain" a one-call operation instead of a full rebuild.
   */
  flatten(
    region: Box3,
    height: number,
    options: { surface?: string; protect?: boolean; clip?: Box3 | null } = {},
  ): { stats: WriteStats; region: WriteRegion } {
    const stats: WriteStats = { placed: 0, replaced: 0, removed: 0, skippedSame: 0, skippedProtected: 0 };
    const regionStats: WriteRegion = { box: null, placed: 0, removed: 0 };
    const surfaceId = options.surface ? this.requireMaterial(options.surface) : null;
    const protect = options.protect ?? true;
    for (let x = region.min[0]; x <= region.max[0]; x++) {
      for (let z = region.min[2]; z <= region.max[2]; z++) {
        for (let y = region.min[1]; y <= region.max[1]; y++) {
          const clip = options.clip;
          if (clip && (x < clip.min[0] || x > clip.max[0] || y < clip.min[1] || y > clip.max[1] || z < clip.min[2] || z > clip.max[2])) continue;
          const current = this.world.get(x, y, z);
          if (y > height && current !== AIR) {
            this.write(x, y, z, AIR, { mode: 'replace', protect }, regionStats, stats);
          } else if (y === height && surfaceId !== null) {
            this.write(x, y, z, surfaceId, { mode: 'replace', protect }, regionStats, stats);
          }
        }
      }
    }
    return { stats, region: regionStats };
  }

  /** Reads a cuboid into a plain number array (debugging / golden tests). */
  sample(region: Box3, materials?: string[]): number[] {
    const out: number[] = [];
    for (let y = region.min[1]; y <= region.max[1]; y++) {
      for (let z = region.min[2]; z <= region.max[2]; z++) {
        for (let x = region.min[0]; x <= region.max[0]; x++) {
          const id = this.world.get(x, y, z);
          out.push(materials && id !== AIR ? materials.indexOf(this.nameAt(x, y, z)) : id);
        }
      }
    }
    return out;
  }

  /** Cells in `region` that are exposed to air, with their outward normal. */
  exposedFaces(region: Box3): Array<{ cell: Vec3; normal: Vec3; normalAxis: Axis; sign: 1 | -1 }> {
    const out: Array<{ cell: Vec3; normal: Vec3; normalAxis: Axis; sign: 1 | -1 }> = [];
    const neighbours: Array<[Vec3, Axis, 1 | -1]> = [
      [[1, 0, 0], 0, 1], [[-1, 0, 0], 0, -1],
      [[0, 1, 0], 1, 1], [[0, -1, 0], 1, -1],
      [[0, 0, 1], 2, 1], [[0, 0, -1], 2, -1],
    ];
    for (let x = region.min[0]; x <= region.max[0]; x++) {
      for (let y = region.min[1]; y <= region.max[1]; y++) {
        for (let z = region.min[2]; z <= region.max[2]; z++) {
          if (this.world.get(x, y, z) === AIR) continue;
          for (const [normal, axis, sign] of neighbours) {
            if (this.world.get(x + normal[0], y + normal[1], z + normal[2]) !== AIR) continue;
            out.push({ cell: [x, y, z], normal, normalAxis: axis, sign });
          }
          if (out.length > 400_000) throw new Error('exposedFaces 结果超过 400000 个面，请缩小 region');
        }
      }
    }
    return out;
  }
}

/** Deterministic 0..1 value for a cell, for scattering decisions. */
export function cellRandom(x: number, y: number, z: number, seed = 0): number {
  return latticeHash(x, y, z, seed);
}

export function seedFrom(value: string | number): number {
  return typeof value === 'number' ? value >>> 0 : hashString(value);
}

export { mulberry32, boxFrom, intersectBox };
export type { MaterialRandomization };
