import { CHUNK_SIZE, chunkCoord, localCoord, voxelIndex } from '../core/constants';
import { markerCellKey } from '../core/markers';
import { boxFrom, normalizeBox, unionBox, type Box3, type Vec3 } from './geometry';
import { describeOpParameters, validateOp, MAX_BATCH_WORK, MAX_OPS, type ParameterSchema } from './recipes/opSchema';
import { rasterizeCurve, type CurveMode, type CurveProfile } from '../core/curve';
import { rasterizeTriangle } from '../core/triangle';
import { arrayRegion, markerKeys, rotateRegion, type ArrayCollision, type RotationAxis } from './rotationOps';
import type { VoxelBuilder } from './builder';
import { applyMarkerOp, type MarkerOp } from './markers';
import { getAgentSettings, setAgentSettings } from './project';
import type { ProjectSettings } from '../core/serialize';
import { buildLandscape, type LandscapeParams, type LandscapeResult } from './recipes/landscape';
import {
  buildPond, buildTree, buildLotusBloom, buildLotusPad, buildRock, buildReeds,
  buildBush, buildFlowerPatch, buildMushroom, buildPath, buildLilyCluster, type PondParams,
} from './recipes/nature';
import type {
  BloomParams, BushParams, FlowerPatchParams, LilyClusterParams, MushroomParams, PadParams,
  PathParams, ReedsParams, RockParams, TreeParams,
} from './recipes/nature';

/**
 * One operation in the agent vocabulary. The CLI executes a *batch* of these,
 * which is what makes a whole modeling pass atomic: every op is reported by
 * index, and one `history revert` undoes the batch.
 *
 * Ops that need the terrain (paths, flowers, reeds along a shore) take the
 * terrain state from the batch's own `landscape` result, so a batch reads like
 * a build script: ground first, then props that reference it.
 */
export type Op = { capture?: boolean; captureLabel?: string } & (
  | { op: 'box'; a: number[]; b: number[]; mat: string; hollow?: boolean; mode?: OpMode; protect?: boolean }
  | { op: 'wedge'; a: number[]; b: number[]; facing: '+x' | '-x' | '+z' | '-z'; mat: string; invert?: boolean; mode?: OpMode; protect?: boolean }
  | { op: 'ellipsoid'; center: number[]; radii: number[]; mat: string; noise?: number; noiseScale?: number; seed?: number; hollow?: boolean; mode?: OpMode; protect?: boolean }
  | { op: 'cylinder'; base: number[]; radius: number; height: number; mat: string; topRadius?: number; innerRadius?: number; axis?: 0 | 1 | 2; noise?: number; seed?: number; mode?: OpMode; protect?: boolean }
  | { op: 'line'; from: number[]; to: number[]; radius: number; mat: string; mode?: OpMode; protect?: boolean }
  | (CurveProfile & { op: 'curve'; type: CurveMode; points: number[][]; radius: number; closed?: boolean; mat?: string; mode?: OpMode | 'place' | 'clear'; protect?: boolean })
  | { op: 'triangle'; points: number[][]; thickness?: number; mat?: string; mode?: OpMode | 'clear'; protect?: boolean }
  | { op: 'rotate'; box: number[]; axis: RotationAxis; pivot: number[]; turns: number; protect?: boolean }
  | { op: 'radialArray'; box: number[]; axis: RotationAxis; pivot: number[]; count: number; sweep?: number; collision?: ArrayCollision; protect?: boolean }
  | { op: 'disc'; center: number[]; radius: number; mat: string; innerRadius?: number; axis?: 0 | 1 | 2; edgeNoise?: number; seed?: number; mode?: OpMode; protect?: boolean }
  | { op: 'clear'; box: number[]; protect?: boolean }
  | { op: 'flatten'; box: number[]; height: number; mat?: string; protect?: boolean }
  | { op: 'mirror'; box: number[]; axis: 'x' | 'z'; protect?: boolean }
  | { op: 'repaint'; box: number[]; from?: string; mat: string; protect?: boolean }
  | { op: 'copy'; box: number[]; offset: number[]; count?: number; protect?: boolean }
  | { op: 'move'; box: number[]; offset: number[]; protect?: boolean }
  | { op: 'landscape'; params?: LandscapeParams; origin?: number[]; clip?: number[] }
  | { op: 'pond'; params?: Omit<PondParams, 'terrain' | 'base' | 'origin' | 'clip'> }
  | { op: 'tree'; params: TreeParams }
  | { op: 'bloom'; params: BloomParams }
  | { op: 'pad'; params: PadParams }
  | { op: 'lilyCluster'; params: LilyClusterParams }
  | { op: 'rock'; params: RockParams }
  | { op: 'reeds'; params: ReedsParams }
  | { op: 'bush'; params: BushParams }
  | { op: 'flowers'; params: FlowerPatchParams }
  | { op: 'mushroom'; params: MushroomParams }
  | { op: 'path'; params: PathParams }
  | ({ op: 'setProjectSettings' } & Partial<ProjectSettings>)
  | MarkerOp);

export type OpMode = 'replace' | 'fill';

/** Terrain state a batch accumulates, passed to ops that need a surface. */
export interface TerrainState {
  landscape: LandscapeResult;
  origin: Vec3;
  size: [number, number];
  base: number;
  clip?: Box3 | null;
}

export interface OpResult {
  index: number;
  op: Op['op'];
  label?: string;
  placed: number;
  removed: number;
  box: Box3 | null;
  /** Milliseconds, so an agent can spot an op that costs more than it is worth. */
  ms: number;
  /** Present only for `landscape`: the surface/mask later ops reference. */
  terrain?: { origin: Vec3; size: [number, number]; base: number };
  note?: string;
}

export interface RecipeResult {
  placed: number;
  removed: number;
  box: Box3 | null;
  label?: string;
}

type Chunk = import('../core/voxelWorld').Chunk;

/** Sparse columns, shared across all probes in one recipe. No scans over empty height ranges. */
function columnProbes(builder: VoxelBuilder) {
  const columns = new Map<string, Chunk[]>();
  const waters = new Set(builder.materialSeeds().filter(({ name }) => name.startsWith('water_')).map(({ id }) => id));
  for (const chunk of builder.world.chunks.values()) {
    const key = `${chunk.cx},${chunk.cz}`;
    const column = columns.get(key);
    if (column) column.push(chunk);
    else columns.set(key, [chunk]);
  }
  for (const column of columns.values()) column.sort((a, b) => b.cy - a.cy);
  return (x: number, z: number, ceiling = Infinity) => {
    let solid: number | null = null;
    let water: number | null = null;
    const lx = localCoord(x);
    const lz = localCoord(z);
    for (const chunk of columns.get(`${chunkCoord(x)},${chunkCoord(z)}`) ?? []) {
      const baseY = chunk.cy * CHUNK_SIZE;
      for (let ly = Math.min(CHUNK_SIZE - 1, Math.floor(ceiling) - baseY); ly >= 0; ly--) {
        const id = chunk.material[voxelIndex(lx, ly, lz)];
        if (id === 0) continue;
        if (waters.has(id)) water ??= baseY + ly;
        else solid ??= baseY + ly;
        if (solid !== null) return { solid, water };
      }
    }
    return { solid, water };
  };
}

/** Highest non-water cell, measured down from an optional ceiling. */
export function probeSurface(builder: VoxelBuilder, x: number, z: number, ceiling = Infinity): number | null {
  return columnProbes(builder)(x, z, ceiling).solid;
}

/**
 * Water columns of the main pond, for shoreline work in a later call.
 * Cheap enough to run per probe because it stops at the water line.
 */
export function probeWater(builder: VoxelBuilder, x: number, z: number, base: number): boolean {
  for (let y = base + 1; y >= base - 16; y--) {
    if (builder.nameAt(x, y, z).startsWith('water_')) return true;
  }
  return false;
}

export function executeOp(
  builder: VoxelBuilder,
  op: Op,
  terrain: TerrainState | null,
): OpResult {
  const { op: validated } = validateOp(op, terrain ? terrain.size[0] * terrain.size[1] : 0);
  const release = builder.beginBatchBudget();
  try {
    return runOp(builder, validated, terrain);
  } finally {
    release();
  }
}

function runOp(builder: VoxelBuilder, op: Op, terrain: TerrainState | null, saveTerrain?: (terrain: TerrainState) => void): OpResult {
  const started = performance.now();
  let result: RecipeResult;
  let terrainOut: OpResult['terrain'];

  switch (op.op) {
    case 'setProjectSettings': {
      const settings = { ...getAgentSettings(builder.world) };
      if (op.voxelSizeMm !== undefined) settings.voxelSizeMm = op.voxelSizeMm;
      if (op.connectivity !== undefined) settings.connectivity = op.connectivity;
      if (op.symmetryMode !== undefined) settings.symmetryMode = op.symmetryMode;
      if (op.originMode !== undefined) settings.originMode = op.originMode;
      if (op.mirrorFacing !== undefined) settings.mirrorFacing = op.mirrorFacing;
      setAgentSettings(builder.world, settings);
      result = { placed: 0, removed: 0, box: null };
      break;
    }
    case 'setOrigin': case 'setMirrorOrigin': case 'clearOrigin': case 'clearMirrorOrigin':
    case 'placeEmpty': case 'editEmpty': case 'removeEmpty': {
      applyMarkerOp(builder.world, op);
      result = { placed: 0, removed: 0, box: null };
      break;
    }
    case 'box': {
      const r = builder.box(op.a, op.b, op.mat, { hollow: op.hollow, mode: op.mode ?? 'replace', protect: op.protect ?? true });
      result = { placed: r.region.placed, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'wedge': {
      const r = builder.wedge(op.a, op.b, op.facing, op.mat, { invert: op.invert, mode: op.mode ?? 'replace', protect: op.protect ?? true });
      result = { placed: r.region.placed, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'ellipsoid': {
      const r = builder.ellipsoid(vector(op.center, 'center'), vector(op.radii, 'radii'), op.mat, {
        noise: op.noise, noiseScale: op.noiseScale, seed: op.seed, hollow: op.hollow,
        mode: op.mode ?? 'replace', protect: op.protect ?? true,
      });
      result = { placed: r.region.placed, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'cylinder': {
      const r = builder.cylinder(vector(op.base, 'base'), op.radius, op.height, op.mat, {
        topRadius: op.topRadius, innerRadius: op.innerRadius, axis: op.axis ?? 1, noise: op.noise, seed: op.seed,
        mode: op.mode ?? 'replace', protect: op.protect ?? true,
      });
      result = { placed: r.region.placed, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'line': {
      const r = builder.line(vector(op.from, 'from'), vector(op.to, 'to'), op.radius, op.mat, {
        mode: op.mode ?? 'replace', protect: op.protect ?? true,
      });
      result = { placed: r.region.placed, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'curve': {
      const { endRadius, interpolation, section, aspect } = op;
      const profile = endRadius !== undefined || section !== undefined ? { endRadius, interpolation, section, aspect } : undefined;
      const { cells, limited } = rasterizeCurve(op.points.map((point) => vector(point, 'points')), op.type, op.radius, undefined, undefined, op.closed, profile);
      if (limited) throw new Error('曲线超过光栅化预算，请缩短曲线或减小半径');
      if (op.mode === 'clear') {
        result = builder.clear(cells, { protect: op.protect }).region;
      } else {
        const markers = markerKeys(builder);
        result = builder.paint(cells, op.mat!, {
          mode: op.mode === 'fill' ? 'fill' : 'replace', protect: op.protect,
          skip: (x, y, z) => markers.has(markerCellKey(x, y, z)),
        }).region;
      }
      break;
    }
    case 'triangle': {
      const { cells, limited, degenerate } = rasterizeTriangle(op.points.map((point) => vector(point, 'points')), op.thickness);
      if (degenerate) throw new Error('三角面的三个点不得重合或共线');
      if (limited) throw new Error('三角面超出栅格预算，请缩小尺寸或减薄');
      if (op.mode === 'clear') {
        result = builder.clear(cells, { protect: op.protect }).region;
      } else {
        const markers = markerKeys(builder);
        result = builder.paint(cells, op.mat!, { mode: op.mode ?? 'replace', protect: op.protect,
          skip: (x, y, z) => markers.has(markerCellKey(x, y, z)) }).region;
      }
      break;
    }
    case 'rotate': {
      result = rotateRegion(builder, boxFrom(op.box), op.axis, vector(op.pivot, 'pivot'), op.turns, op.protect);
      break;
    }
    case 'radialArray': {
      result = arrayRegion(builder, boxFrom(op.box), op.axis, vector(op.pivot, 'pivot'), op.count, op.sweep, op.collision, op.protect);
      break;
    }
    case 'disc': {
      const r = builder.disc(vector(op.center, 'center'), op.radius, op.mat, {
        axis: op.axis ?? 1, edgeNoise: op.edgeNoise, seed: op.seed, innerRadius: op.innerRadius,
        mode: op.mode ?? 'replace', protect: op.protect ?? true,
      });
      result = { placed: r.region.placed, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'clear': {
      const r = builder.clear(cellsOf(boxFrom(op.box)), { protect: op.protect ?? true });
      result = { placed: 0, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'flatten': {
      const r = builder.flatten(boxFrom(op.box), op.height, { surface: op.mat, protect: op.protect ?? true });
      result = { placed: r.region.placed, removed: r.region.removed, box: r.region.box };
      break;
    }
    case 'mirror': {
      result = mirrorRegion(builder, boxFrom(op.box), op.axis, op.protect);
      break;
    }
    case 'repaint': {
      const source = op.from === undefined ? null : builder.requireMaterial(op.from);
      const { region } = builder.paint(cellsOf(boxFrom(op.box)), op.mat, {
        protect: op.protect,
        skip: (x, y, z) => {
          const id = builder.idAt(x, y, z);
          return id === 0 || (source !== null && id !== source);
        },
      });
      result = region;
      break;
    }
    case 'copy': {
      result = transferRegion(builder, boxFrom(op.box), vector(op.offset, 'offset'), false, op.protect, op.count ?? 1);
      break;
    }
    case 'move': {
      result = transferRegion(builder, boxFrom(op.box), vector(op.offset, 'offset'), true, op.protect, 1);
      break;
    }
    case 'landscape': {
      const params = op.params ?? {};
      const origin = vectorOrUndefined(op.origin) ?? [0, 0, 0];
      const clip = boxOrUndefined(op.clip);
      const built = buildLandscape(builder, params, origin, clip);
      result = built;
      const size = params.size ?? [128, 128] as [number, number];
      terrainOut = { origin, size, base: origin[1] + (params.base ?? 0) };
      saveTerrain?.({ ...terrainOut, clip, landscape: built });
      break;
    }
    case 'pond': {
      const target = requireTerrain(terrain, 'pond');
      result = buildPond(builder, {
        ...op.params,
        terrain: target.landscape,
        base: target.base,
        origin: target.origin,
        clip: target.clip,
      });
      break;
    }
    case 'tree': {
      // Standing on the batch terrain is the common case; an explicit y wins.
      const params = op.params.y === undefined || op.params.y === null
        ? { ...op.params, y: requireSurface(terrain, op.params.x, op.params.z, builder) }
        : op.params;
      result = buildTree(builder, params);
      break;
    }
    case 'bloom':
      result = buildLotusBloom(builder, { ...op.params, y: op.params.y ?? terrain?.base ?? 0 });
      break;
    case 'pad':
      result = buildLotusPad(builder, { ...op.params, y: op.params.y ?? terrain?.base ?? 0 });
      break;
    case 'lilyCluster':
      result = buildLilyCluster(builder, { ...op.params, y: op.params.y ?? terrain?.base ?? 0 });
      break;
    case 'rock': {
      const params = op.params.y === undefined ? { ...op.params, y: requireSurface(terrain, op.params.x, op.params.z, builder) } : op.params;
      result = buildRock(builder, params);
      break;
    }
    case 'reeds': {
      const params = op.params.y === undefined
        ? { ...op.params, y: 0, surface: surfaceProbe(terrain, builder, true) }
        : op.params;
      result = buildReeds(builder, params);
      break;
    }
    case 'bush': {
      const params = op.params.y === undefined ? { ...op.params, y: requireSurface(terrain, op.params.x, op.params.z, builder) } : op.params;
      result = buildBush(builder, params);
      break;
    }
    case 'flowers': {
      const params = op.params;
      result = buildFlowerPatch(builder, {
        ...params,
        surface: params.surface ?? surfaceProbe(terrain, builder),
        skip: params.skip,
      });
      break;
    }
    case 'mushroom': {
      const params = op.params.y === undefined ? { ...op.params, y: requireSurface(terrain, op.params.x, op.params.z, builder) } : op.params;
      result = buildMushroom(builder, params);
      break;
    }
    case 'path': {
      const params = op.params;
      result = buildPath(builder, {
        ...params,
        surface: params.surface ?? surfaceProbe(terrain, builder),
      });
      break;
    }
    default: {
      const exhaustive: never = op;
      throw new Error(`未知操作：${JSON.stringify(exhaustive)}`);
    }
  }
  return {
    index: -1,
    op: op.op,
    label: result.label,
    placed: result.placed,
    removed: result.removed,
    box: result.box,
    ms: Math.round((performance.now() - started) * 10) / 10,
    terrain: terrainOut,
  };
}

export function executeBatch(
  builder: VoxelBuilder,
  ops: unknown,
  options: { rollbackOnError?: boolean; afterOperation?: (op: Op, result: OpResult) => void } = {},
): { results: OpResult[]; ok: boolean; error?: string; errorIndex?: number; terrain: TerrainState | null; stats: RecipeResult } {
  const results: OpResult[] = [];
  const stats: RecipeResult = { placed: 0, removed: 0, box: null };
  if (!Array.isArray(ops) || ops.length > MAX_OPS) {
    return { results, stats, ok: false, error: `ops 需要数组（最多 ${MAX_OPS} 项）`, terrain: null };
  }
  // Validate all user input and total work before writing any cells.
  let pendingSnapshot = false;
  let index = 0;
  let terrain: TerrainState | null = null;
  const release = builder.beginBatchBudget();
  try {
    let work = 0;
    let area = 0;
    const validated: Op[] = [];
    for (index = 0; index < ops.length; index++) {
      const entry = validateOp(ops[index], area);
      work += entry.work;
      if (work > MAX_BATCH_WORK) throw new Error('预计计算量超过批次上限，请拆分批次');
      validated.push(entry.op);
      if (entry.op.op === 'landscape') {
        const [w, d] = entry.op.params?.size ?? [128, 128];
        area = w * d;
      }
    }
    if (options.rollbackOnError !== false) {
      index = 0;
      builder.beginSnapshot();
      pendingSnapshot = true;
    }
    for (index = 0; index < validated.length; index++) {
      const result = runOp(builder, validated[index], terrain, (next) => { terrain = next; });
      result.index = index;
      results.push(result);
      stats.placed += result.placed;
      stats.removed += result.removed;
      if (result.box) stats.box = unionBox(stats.box, result.box);
      options.afterOperation?.(validated[index], result);
    }
    if (pendingSnapshot) builder.endSnapshot();
    return { results, stats, ok: true, terrain };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (pendingSnapshot) builder.rollback();
    return {
      results,
      stats: pendingSnapshot ? { placed: 0, removed: 0, box: null } : stats,
      ok: false,
      errorIndex: index,
      error: `第 ${index + 1} 个操作 [${index}]：${message}${pendingSnapshot ? '（已回滚批次）' : ''}`,
      terrain: pendingSnapshot ? null : terrain,
    };
  } finally {
    release();
  }
}

function requireTerrain(terrain: TerrainState | null, op: string): TerrainState {
  if (!terrain) throw new Error(`${op} 需要同一批次里更早的 landscape 操作`);
  return terrain;
}

function requireSurface(terrain: TerrainState | null, x: number, z: number, builder: VoxelBuilder): number {
  const probed = terrain ? surfaceProbe(terrain, builder, true)(x, z) : probeSurface(builder, x, z);
  if (probed === null) throw new Error(`(${x}, ${z}) 没有地表，请先 landscape 或显式传 y`);
  return probed;
}

function surfaceProbe(terrain: TerrainState | null, builder: VoxelBuilder, allowWater = false): (x: number, z: number) => number | null {
  if (terrain) {
    const [originX, , originZ] = terrain.origin;
    const { surface, surfaceMask, waterMask } = terrain.landscape;
    return (x, z) => {
      const lx = x - originX;
      const lz = z - originZ;
      if (!surfaceMask[lx]?.[lz] || (!allowWater && waterMask[lx]?.[lz])) return null;
      const y = surface[lx][lz];
      if (builder.idAt(x, y, z) !== 0) return y;
      for (let lower = y - 1; lower >= Math.max(y - 64, terrain.clip?.min[1] ?? -Infinity); lower--) {
        const material = builder.nameAt(x, lower, z);
        if (material !== 'air' && !material.startsWith('water_')) return lower;
      }
      return null;
    };
  }
  const probe = columnProbes(builder);
  return (x, z) => {
    const { solid, water } = probe(x, z);
    return !allowWater && water !== null ? null : solid;
  };
}

/**
 * Copies the negative half of `box` onto the positive half. Used for symmetric
 * compositions (a gate, a face, a mirrored bridge).
 */
function mirrorRegion(builder: VoxelBuilder, box: Box3, axis: 'x' | 'z', protect = true): RecipeResult {
  const axisIndex = axis === 'x' ? 0 : 2;
  const center = (box.min[axisIndex] + box.max[axisIndex]) / 2;
  const placed: Vec3[] = [];
  const writes: Array<{ cell: Vec3; id: number }> = [];
  for (let x = box.min[0]; x <= box.max[0]; x++) {
    for (let y = box.min[1]; y <= box.max[1]; y++) {
      for (let z = box.min[2]; z <= box.max[2]; z++) {
        if (builder.idAt(x, y, z) === 0) continue;
        const cell: Vec3 = [x, y, z];
        if (cell[axisIndex] >= center) continue;
        const target: Vec3 = [x, y, z];
        target[axisIndex] = Math.round(center * 2 - cell[axisIndex]);
        writes.push({ cell: target, id: builder.idAt(x, y, z) });
      }
    }
  }
  for (const write of writes) {
    if (builder.setId(...write.cell, write.id, { protect })) placed.push(write.cell);
  }
  return {
    placed: placed.length,
    removed: 0,
    box: placed.length ? boundsOf(placed) : null,
    label: `镜像 ${axis} · ${placed.length} 格`,
  };
}

function transferRegion(builder: VoxelBuilder, box: Box3, offset: Vec3, move: boolean, protect = true, count = 1): RecipeResult {
  const result: RecipeResult = { placed: 0, removed: 0, box: null };
  if (offset.every((value) => value === 0)) return result;
  const sourceCells: { source: Vec3; id: number }[] = [];
  for (const source of cellsOf(box)) {
    const id = builder.idAt(...source);
    if (id !== 0) sourceCells.push({ source, id });
  }
  const steps = move ? 1 : Math.max(1, count);
  const writes: { source: Vec3; target: Vec3; id: number }[] = [];
  for (let step = 1; step <= steps; step++) {
    for (const { source, id } of sourceCells) {
      const target = source.map((value, axis) => value + offset[axis] * step) as Vec3;
      if (move && protect && (builder.isProtected(...source) || (builder.isProtected(...target) && builder.idAt(...target) !== 0))) {
        throw new Error('移动会破坏保护区内的体素；请调整范围或显式设置 protect:false');
      }
      writes.push({ source, target, id });
    }
  }
  const targets = move ? new Set(writes.map(({ target }) => target.join(','))) : null;
  const touch = (cell: Vec3) => { result.box = unionBox(result.box, { min: cell, max: cell }); };
  if (targets) for (const { source } of writes) {
    if (!targets.has(source.join(',')) && builder.setId(...source, 0, { protect })) {
      result.removed++;
      touch(source);
    }
  }
  for (const { target, id } of writes) {
    if (builder.setId(...target, id, { protect })) {
      result.placed++;
      touch(target);
    }
  }
  return result;
}

function vector(value: unknown, name: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((item) => typeof item === 'number' && Number.isFinite(item))) {
    throw new Error(`${name} 需要 3 个有限数字`);
  }
  return [value[0], value[1], value[2]];
}

function vectorOrUndefined(value: unknown): Vec3 | undefined {
  return Array.isArray(value) ? vector(value, 'origin') : undefined;
}

function boxOrUndefined(value: unknown): Box3 | null {
  return Array.isArray(value) && value.length === 6 ? normalizeBox(value.slice(0, 3), value.slice(3, 6)) : null;
}

function* cellsOf(box: Box3): Generator<Vec3> {
  for (let x = box.min[0]; x <= box.max[0]; x++) {
    for (let y = box.min[1]; y <= box.max[1]; y++) {
      for (let z = box.min[2]; z <= box.max[2]; z++) yield [x, y, z];
    }
  }
}

function boundsOf(cells: Vec3[]): Box3 {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const cell of cells) {
    for (let axis = 0; axis < 3; axis++) {
      if (cell[axis] < min[axis]) min[axis] = cell[axis];
      if (cell[axis] > max[axis]) max[axis] = cell[axis];
    }
  }
  return { min, max };
}

/** The compact list an agent needs to discover the vocabulary. Parameter names come from validation. */
const OP_DESCRIPTIONS: Record<Op['op'], string> = {
  box: '长方体（可空心）',
  wedge: '斜坡/楔形装甲（可倒置）',
  ellipsoid: '椭球（有机噪声/空心）',
  cylinder: '圆柱/圆台/圆筒环',
  line: '粗线段（枝干/藤蔓）',
  curve: '粗曲线（closed 闭合与 endRadius 变半径互斥；interpolation 按弧长；section 可选圆/方/矩形/椭圆，aspect 为矩形或椭圆的第二/第一半轴比；默认 replace，place 同 replace；非 clear 需 mat；放置避开标记）',
  triangle: '三个非共线点构成的实心三角面；thickness 默认 1 格，沿法线扩展，偶数厚度向主轴正向偏半格；非 clear 需 mat',
  disc: '单层圆盘/圆环（叶/甲板/星环）',
  clear: '清空盒内体素',
  flatten: '整列压平到某高度',
  mirror: '以盒中线镜像一半',
  repaint: '仅给盒内已有体素换材质，可指定原材质',
  copy: '复制/线性阵列盒内非空体素',
  move: '移动盒内非空体素，支持源目标重叠',
  rotate: '绕整数 pivot 右手旋转 turns×90°，移动非空体素；标记不动且阻挡目标，选区外体素默认报错，protect:false 可覆盖体素',
  radialArray: '绕整数 pivot 径向复制非空体素，count 含原件；右手 sweep 默认 360°，整圈不重复末端，部分含末端，非直角取最近格；原件和标记不动，碰撞默认 skip（先写优先），replace 仅覆盖非原件体素（后写优先），error 拒绝异材或标记重叠',
  setProjectSettings: '更新指定的工程设置',
  setOrigin: '设置或移动场景原点标记',
  clearOrigin: '清除场景原点标记',
  setMirrorOrigin: '设置或移动编辑器镜像原点标记',
  clearMirrorOrigin: '清除编辑器镜像原点标记',
  placeEmpty: '放置空物体标记（rotation 为局部 XYZ 角度）',
  editEmpty: '按坐标修改空物体名称、局部 XYZ 角度或锚点',
  removeEmpty: '按坐标移除空物体标记',
  landscape: '地形：草坡/湖底/岸线/水/小径/(圆角)，仅填空格',
  pond: '重铺同批地形的水柱和池底',
  tree: '程序化大树（干/枝/根/叶团）',
  bloom: '荷花（花瓣壳层+花心+花茎）',
  pad: '莲叶（缺口/叶脉/上翘）',
  lilyCluster: '一簇不重叠的莲叶',
  rock: '岩石（噪声+苔藓）',
  reeds: '芦苇/香蒲丛',
  bush: '灌木丛',
  flowers: '野花散布（用地形地表）',
  mushroom: '蘑菇',
  path: '蜿蜒小径（铺在地表上）',
};

function formatArgs(schema: ReturnType<typeof describeOpParameters>, root = false): string {
  const format = (key: string, field: ParameterSchema): string => {
    if ('enum' in field) return `${key}(${field.enum.join('|')})`;
    if ('type' in field && field.type === 'object') return `${key}{${formatArgs(field)}}`;
    return key;
  };
  const required = schema.required.filter((key) => !root || key !== 'op').map((key) => format(key, schema.properties[key]));
  const optional = Object.entries(schema.properties)
    .filter(([key]) => !schema.required.includes(key) && (!root || (key !== 'capture' && key !== 'captureLabel')))
    .map(([key, field]) => format(key, field));
  return required.join(',') + (optional.length ? `[${required.length ? ',' : ''}${optional.join(',')}]` : '');
}

export const OP_CATALOG = (Object.keys(OP_DESCRIPTIONS) as Op['op'][]).map((op) => {
  const parameters = describeOpParameters(op);
  return { op, what: OP_DESCRIPTIONS[op], args: formatArgs(parameters, true), parameters };
});
