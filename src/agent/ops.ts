import { CHUNK_SIZE, chunkCoord, localCoord, voxelIndex } from '../core/constants';
import { boxFrom, normalizeBox, unionBox, type Box3, type Vec3 } from './geometry';
import { validateOp, MAX_BATCH_WORK, MAX_OPS } from './recipes/opSchema';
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

/** The compact list an agent needs to discover the vocabulary. */
export const OP_CATALOG: ReadonlyArray<{ op: string; what: string; args: string }> = [
  { op: 'box', what: '长方体（可空心）', args: 'a,b,mat[,hollow,mode,protect]' },
  { op: 'wedge', what: '斜坡/楔形装甲（可倒置）', args: 'a,b,facing(+x|-x|+z|-z),mat[,invert,mode,protect]' },
  { op: 'ellipsoid', what: '椭球（有机噪声/空心）', args: 'center,radii,mat[,noise,noiseScale,seed,hollow]' },
  { op: 'cylinder', what: '圆柱/圆台/圆筒环', args: 'base,radius,height,mat[,topRadius,innerRadius,axis,noise,seed]' },
  { op: 'line', what: '粗线段（枝干/藤蔓）', args: 'from,to,radius,mat' },
  { op: 'disc', what: '单层圆盘/圆环（叶/甲板/星环）', args: 'center,radius,mat[,innerRadius,axis,edgeNoise,seed]' },
  { op: 'clear', what: '清空盒内体素', args: 'box[,protect]' },
  { op: 'flatten', what: '整列压平到某高度', args: 'box,height[,mat,protect]' },
  { op: 'mirror', what: '以盒中线镜像一半', args: 'box,axis(x|z)[,protect]' },
  { op: 'repaint', what: '仅给盒内已有体素换材质，可指定原材质', args: 'box,mat[,from,protect]' },
  { op: 'copy', what: '复制/线性阵列盒内非空体素', args: 'box,offset[,count,protect]' },
  { op: 'move', what: '移动盒内非空体素，支持源目标重叠', args: 'box,offset[,protect]' },
  { op: 'setProjectSettings', what: '更新指定的工程设置', args: '[voxelSizeMm,connectivity(faces|edges|floating),symmetryMode(odd|even),originMode(odd|even),mirrorFacing(normal|+x|-x|+y|-y|+z|-z)]' },
  { op: 'setOrigin', what: '设置或移动场景原点标记', args: 'cell' },
  { op: 'clearOrigin', what: '清除场景原点标记', args: '' },
  { op: 'setMirrorOrigin', what: '设置或移动编辑器镜像原点标记', args: 'cell [forward]' },
  { op: 'clearMirrorOrigin', what: '清除编辑器镜像原点标记', args: '' },
  { op: 'placeEmpty', what: '放置空物体标记（rotation 为局部 XYZ 角度）', args: 'cell[,name,forward,rotation,anchor]' },
  { op: 'editEmpty', what: '按坐标修改空物体名称、局部 XYZ 角度或锚点', args: 'cell[,name,rotation,anchor]' },
  { op: 'removeEmpty', what: '按坐标移除空物体标记', args: 'cell' },
  { op: 'landscape', what: '地形：草坡/湖底/岸线/水/小径/(圆角)，仅填空格', args: '[origin,clip,params{size,base,seed,pond,streams,paths,mesas,plinth}]' },
  { op: 'pond', what: '重铺同批地形的水柱和池底', args: '[params{depth,refill,seed}]' },
  { op: 'tree', what: '程序化大树（干/枝/根/叶团）', args: 'params{x,z,y?,height,crown,airiness,splitAt,lean,primaries,trunkRadius,seed}' },
  { op: 'bloom', what: '荷花（花瓣壳层+花心+花茎）', args: 'params{x,z,y?,stem,radius,layers,petalScale}' },
  { op: 'pad', what: '莲叶（缺口/叶脉/上翘）', args: 'params{x,z,y,radius,notchAngle,cup}' },
  { op: 'lilyCluster', what: '一簇不重叠的莲叶', args: 'params{x,z,y,spread,count}' },
  { op: 'rock', what: '岩石（噪声+苔藓）', args: 'params{x,y,z,radius,height,moss}' },
  { op: 'reeds', what: '芦苇/香蒲丛', args: 'params{x,z,y,radius,count,minHeight,maxHeight}' },
  { op: 'bush', what: '灌木丛', args: 'params{x,y,z,radius,berries}' },
  { op: 'flowers', what: '野花散布（用地形地表）', args: 'params{box,count,colors,height}' },
  { op: 'mushroom', what: '蘑菇', args: 'params{x,y,z,capRadius}' },
  { op: 'path', what: '蜿蜒小径（铺在地表上）', args: 'params{from,to,width,bend,material}' },
];
