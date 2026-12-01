import { AIR, CHUNK_SIZE, chunkCoord, localCoord, voxelIndex } from '../core/constants';
import type { VoxelWorld } from '../core/voxelWorld';
import type { Box3, Vec3 } from './geometry';

/**
 * Scene metrics an agent can act on.
 *
 * Renders answer "does it look like the brief"; these numbers answer "is the
 * build healthy": how the mass is distributed, whether anything is detached,
 * how many materials carry the palette. Each finding carries a concrete fix so
 * the loop can close without a human reading the render first.
 */

export interface MaterialUsage {
  name: string;
  id: number;
  count: number;
  share: number;
}

export interface Island {
  size: number;
  /** Voxels that sit in the block's bottom layer belong to the ground. */
  grounded: boolean;
  sample: Vec3;
  bounds: Box3;
  topMaterial: string;
}

export interface SceneStats {
  voxels: number;
  chunks: number;
  bounds: Box3 | null;
  size: [number, number, number];
  fillRatio: number;
  byLayer: Array<{ y: number; count: number }>;
  materialUsage: MaterialUsage[];
  exposedFaces: number;
  waterVoxels: number;
  materialCount: number;
  islands: Island[];
  floatingVoxels: number;
  detached: Island[];
  footprintOccupancy: { occupied: number; total: number; ratio: number };
}

export interface SceneCheck {
  id: string;
  level: 'error' | 'warn' | 'info';
  message: string;
  fix: string;
}

export interface SceneAnalysis {
  stats: SceneStats;
  checks: SceneCheck[];
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
}

export interface ViewMetricSummary {
  view: string;
  coverage: number;
  luminanceMean: number;
  luminanceStd: number;
  hueBuckets: number;
  edgeDensity: number;
  clippedHigh?: number;
}

export type ReviewProfile = 'landscape' | 'prop' | 'hard-surface';

export interface QualityOptions {
  /** Expected footprint [width, depth]; a mismatch is reported, not an error. */
  footprint?: [number, number];
  /** Detached mass below this voxel count is treated as decoration, not an error. */
  floatingTolerance?: number;
  /** Subject profile adjusts heuristics (landscape expects terrain/water; hard-surface allows antennas/dominant armor). */
  profile?: ReviewProfile;
  /** Expected 6-connected island count (e.g. 3 for an articulated tank hull/turret/barrel). */
  expectedIslands?: number;
}

const NEIGHBOURS: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export function analyzeScene(world: VoxelWorld, materialName: (id: number) => string): SceneStats {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const mats: number[] = [];
  const occupiedColumns = new Set<string>();
  const names = new Map<number, string>();
  const counts = new Map<number, number>();
  const layers = new Map<number, number>();
  let water = 0;
  let minX = Infinity; let minY = Infinity; let minZ = Infinity;
  let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity;

  world.forEachVoxel((x, y, z, material) => {
    xs.push(x); ys.push(y); zs.push(z); mats.push(material);
    occupiedColumns.add(`${x},${z}`);
    counts.set(material, (counts.get(material) ?? 0) + 1);
    layers.set(y, (layers.get(y) ?? 0) + 1);
    if (!names.has(material)) names.set(material, materialName(material));
    if (names.get(material)?.startsWith('water_')) water += 1;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  });

  const voxels = xs.length;
  const bounds: Box3 | null = voxels ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
  const size: [number, number, number] = bounds ? [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1] : [0, 0, 0];
  const fillRatio = size[0] && size[1] && size[2]
    ? Math.round((voxels / (size[0] * size[1] * size[2])) * 1000) / 1000
    : 0;

  // Exposure: faces that touch air. Computed from the arrays, not the world,
  // so this pass costs one hash per neighbour instead of six full lookups.
  const index = new Map<string, number>();
  for (let i = 0; i < voxels; i++) index.set(`${xs[i]},${ys[i]},${zs[i]}`, i);
  let exposed = 0;
  for (let i = 0; i < voxels; i++) {
    for (const [dx, dy, dz] of NEIGHBOURS) {
      if (!index.has(`${xs[i] + dx},${ys[i] + dy},${zs[i] + dz}`)) exposed += 1;
    }
  }

  // Connectivity: an island is a 6-connected group. Anything that does not
  // reach the bottom layer is not necessarily wrong (a lily pad on water is
  // separate from a geometric point of view), so it is reported, not judged.
  const visited = new Uint8Array(voxels);
  const islands: Island[] = [];
  const queue: number[] = [];
  for (let start = 0; start < voxels; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    queue.length = 0;
    queue.push(start);
    let islandSize = 0;
    let grounded = false;
    const sample: Vec3 = [xs[start], ys[start], zs[start]];
    let bMinX = xs[start], bMinY = ys[start], bMinZ = zs[start];
    let bMaxX = xs[start], bMaxY = ys[start], bMaxZ = zs[start];
    const islandMats = new Map<number, number>();
    for (let head = 0; head < queue.length; head++) {
      const at = queue[head];
      islandSize += 1;
      const vx = xs[at], vy = ys[at], vz = zs[at];
      if (vy <= minY) grounded = true;
      if (vx < bMinX) bMinX = vx; if (vy < bMinY) bMinY = vy; if (vz < bMinZ) bMinZ = vz;
      if (vx > bMaxX) bMaxX = vx; if (vy > bMaxY) bMaxY = vy; if (vz > bMaxZ) bMaxZ = vz;
      islandMats.set(mats[at], (islandMats.get(mats[at]) ?? 0) + 1);
      for (const [dx, dy, dz] of NEIGHBOURS) {
        const key = `${vx + dx},${vy + dy},${vz + dz}`;
        const next = index.get(key);
        if (next === undefined || visited[next]) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }
    let topId = mats[start];
    let topCount = 0;
    for (const [id, count] of islandMats) {
      if (count > topCount) { topCount = count; topId = id; }
    }
    islands.push({
      size: islandSize,
      grounded,
      sample,
      bounds: { min: [bMinX, bMinY, bMinZ], max: [bMaxX, bMaxY, bMaxZ] },
      topMaterial: names.get(topId) ?? materialName(topId),
    });
  }
  islands.sort((a, b) => b.size - a.size);
  const detached = islands.filter((island) => !island.grounded);
  const floatingVoxels = detached.reduce((sum, island) => sum + island.size, 0);
  const totalColumns = size[0] * size[2];
  const footprintOccupancy = { occupied: occupiedColumns.size, total: totalColumns, ratio: totalColumns ? occupiedColumns.size / totalColumns : 0 };

  const materialUsage = [...counts.entries()]
    .map(([id, count]) => ({ id, name: materialName(id), count, share: Math.round((count / Math.max(1, voxels)) * 1000) / 10 }))
    .sort((a, b) => b.count - a.count);

  return {
    voxels,
    chunks: world.chunks.size,
    bounds,
    size,
    fillRatio,
    byLayer: [...layers.entries()].sort((a, b) => a[0] - b[0]).map(([y, count]) => ({ y, count })),
    materialUsage,
    exposedFaces: exposed,
    waterVoxels: water,
    materialCount: materialUsage.length,
    islands,
    floatingVoxels,
    detached,
    footprintOccupancy,
  };
}

export function qualityChecks(world: VoxelWorld, stats: SceneStats, options: QualityOptions = {}): SceneCheck[] {
  const checks: SceneCheck[] = [];
  if (!stats.voxels) {
    checks.push({ id: 'empty', level: 'error', message: '场景是空的', fix: '先运行 apply，用 landscape 铺地形' });
    return checks;
  }
  const [width, height, depth] = stats.size;
  if (options.footprint) {
    const [expectedWidth, expectedDepth] = options.footprint;
    if (width !== expectedWidth || depth !== expectedDepth) {
      checks.push({
        id: 'footprint',
        level: 'warn',
        message: `足迹 ${width}×${depth} 不等于目标 ${expectedWidth}×${expectedDepth}`,
        fix: '确认 landscape.size 与 origin 对齐，且没有被后续操作裁掉；round 会切掉四角',
      });
    }
  }
  const profile: ReviewProfile = options.profile ?? 'landscape';
  const isLandscape = profile === 'landscape';
  const layers = stats.byLayer;
  const topLayers = layers.slice(-3);
  const topMass = topLayers.reduce((sum, layer) => sum + layer.count, 0);
  if (isLandscape && topMass > stats.voxels * 0.55) {
    checks.push({
      id: 'flat',
      level: 'warn',
      message: `体素集中在顶部 3 层（${Math.round((topMass / stats.voxels) * 100)}%），块像一块平板`,
      fix: '增加 mesas/relief，或把树、岩石的高度拉开',
    });
  }
  if (isLandscape && layers.length && layers[layers.length - 1].count < 6) {
    checks.push({
      id: 'thin-top',
      level: 'warn',
      message: `最高一层只有 ${layers[layers.length - 1].count} 格，形状收得过分尖`,
      fix: '降低 tree.height 或增大树冠 crown，让顶部有体积',
    });
  }
  if (isLandscape && height < 12) {
    checks.push({ id: 'low', level: 'warn', message: `最高点只有 ${height} 格，剪影偏平`, fix: '提高树高或抬升边缘 relief' });
  }
  const waterShare = stats.waterVoxels / stats.voxels;
  if (isLandscape && stats.waterVoxels === 0) {
    checks.push({ id: 'no-water', level: 'info', message: '没有水体', fix: '给 landscape.pond 一个轮廓即可得到荷塘' });
  } else if (isLandscape && waterShare > 0.45) {
    checks.push({
      id: 'water-heavy',
      level: 'warn',
      message: `水占 ${Math.round(waterShare * 100)}%，陆地太少`,
      fix: '缩小 pond.radius 或减小 pond.depth（depth 越浅，水面颜色越亮）',
    });
  }
  const minMaterials = isLandscape ? 6 : 4;
  if (stats.materialCount < minMaterials) {
    checks.push({
      id: 'palette',
      level: 'warn',
      message: `只用到 ${stats.materialCount} 种材质，画面偏单调`,
      fix: isLandscape
        ? '为草地/树冠/岩石补充中间色，例如 grass_dark、leaf_light、rock_moss'
        : '补充结构金属、刻线或灯光材质，拉出层次',
    });
  }
  const dominant = stats.materialUsage[0];
  const dominantLimit = isLandscape ? 55 : 75;
  if (dominant && dominant.share > dominantLimit) {
    checks.push({
      id: 'dominant',
      level: 'warn',
      message: `材质 ${dominant.name} 占 ${dominant.share}%，其它元素被淹没`,
      fix: isLandscape
        ? '打散草地配色，或增大水面/树冠的占比'
        : '用副装甲色、深色刻线或金属构件打破大面积纯色',
    });
  }
  if (options.expectedIslands !== undefined) {
    if (stats.islands.length !== options.expectedIslands) {
      checks.push({
        id: 'islands',
        level: 'error',
        message: `当前有 ${stats.islands.length} 个独立孤岛，与预期 ${options.expectedIslands} 个不符`,
        fix: '运行 inspect --islands 查看每个孤岛的包围盒与体素数，调整部件间隙或焊接误断处',
      });
    }
  } else {
    const tolerance = options.floatingTolerance ?? 40;
    const detached = stats.islands.filter((island) => !island.grounded && island.size >= tolerance);
    if (detached.length) {
      const largest = detached[0];
      checks.push({
        id: 'floating',
        level: largest.size > 200 ? 'error' : 'warn',
        message: `有 ${detached.length} 块与地面不相连的体量（最大 ${largest.size} 格 @ ${largest.sample.join(',')}）`,
        fix: '检查部件是否误悬空；若是刻意独立拆件，请传 --expected-islands <N>',
      });
    }
  }
  void world;
  return checks;
}

export function scoreAnalysis(checks: SceneCheck[]): { score: number; grade: SceneAnalysis['grade'] } {
  let score = 100;
  for (const check of checks) {
    if (check.level === 'error') score -= 24;
    else if (check.level === 'warn') score -= 8;
    else score -= 2;
  }
  score = Math.max(0, Math.min(100, score));
  const grade = score >= 90 ? 'A' : score >= 78 ? 'B' : score >= 62 ? 'C' : 'D';
  return { score, grade };
}

/**
 * Renders and geometry disagree in useful ways: a build can be structurally
 * fine and still be invisible from the camera the agent asked for.
 */
export function renderChecks(views: ViewMetricSummary[], requested: string[] = []): SceneCheck[] {
  const checks: SceneCheck[] = [];
  if (!views.length) return checks;
  const byView = new Map(views.map((view) => [view.view, view]));
  const hero = byView.get('hero') ?? views[0];
  if (hero.coverage < 0.08) {
    checks.push({
      id: 'hero-empty',
      level: 'error',
      message: `主视图（${hero.view}）主体只占 ${(hero.coverage * 100).toFixed(1)}%`,
      fix: '相机太远或主体太小；调大 --zoom，或确认场景不是只建在画面角落',
    });
  } else if (hero.coverage > 0.94) {
    checks.push({
      id: 'hero-cropped',
      level: 'warn',
      message: `主视图主体占 ${(hero.coverage * 100).toFixed(1)}%，画面被撑满`,
      fix: '调小 --zoom 或调整视角，让边缘留白',
    });
  }
  for (const view of requested) {
    const metric = byView.get(view);
    if (metric && metric.coverage < 0.03) {
      checks.push({
        id: `empty-${view}`,
        level: 'warn',
        message: `${view} 视角几乎看不到模型（${(metric.coverage * 100).toFixed(1)}%）`,
        fix: '该方向缺少形体；补充背面的剪影或调整构图',
      });
    }
  }
  if (hero.luminanceStd < 0.07) {
    checks.push({
      id: 'flat-light',
      level: 'warn',
      message: `主视图亮度标准差 ${hero.luminanceStd.toFixed(3)}，光比太平`,
      fix: '换 --lighting sunset/golden 增加方向光，或增加高差让阴影出现',
    });
  }
  if (hero.hueBuckets < 3) {
    checks.push({
      id: 'monochrome',
      level: 'warn',
      message: `主视图只有 ${hero.hueBuckets} 个主色相，颜色单一`,
      fix: '为花朵/水面/树冠补充不同色相，或提高材质的色调随机',
    });
  }
  if (hero.edgeDensity < 0.02) {
    checks.push({
      id: 'detail-thin',
      level: 'info',
      message: `主视图边缘密度 ${(hero.edgeDensity * 100).toFixed(1)}%，细节偏少`,
      fix: '补充小体量道具（芦苇、野花、碎石）让轮廓有节奏',
    });
  }
  if ((hero.clippedHigh ?? 0) > 0.12) {
    checks.push({
      id: 'overexposed',
      level: 'warn',
      message: `主视图 ${(hero.clippedHigh! * 100).toFixed(1)}% 的像素接近纯白`,
      fix: '降低曝光或使用更柔和的 lighting',
    });
  }
  return checks;
}

export function reviewScene(
  world: VoxelWorld,
  materialName: (id: number) => string,
  options: QualityOptions = {},
  views: ViewMetricSummary[] = [],
  requested: string[] = [],
): SceneAnalysis {
  const stats = analyzeScene(world, materialName);
  const checks = [...qualityChecks(world, stats, options), ...renderChecks(views, requested)];
  const { score, grade } = scoreAnalysis(checks);
  return { stats, checks, score, grade };
}

/** Column profile, for "why does the tree look planted in a hole" debugging. */
export function columnProfile(world: VoxelWorld, x: number, z: number, materialName: (id: number) => string): Array<{ y: number; material: string }> {
  const out: Array<{ y: number; material: string }> = [];
  const cx = chunkCoord(x);
  const cz = chunkCoord(z);
  const lx = localCoord(x);
  const lz = localCoord(z);
  for (const chunk of world.chunks.values()) {
    if (chunk.cx !== cx || chunk.cz !== cz) continue;
    for (let y = 0; y < CHUNK_SIZE; y++) {
      const material = chunk.material[voxelIndex(lx, y, lz)];
      if (material !== AIR) out.push({ y: chunk.cy * CHUNK_SIZE + y, material: materialName(material) });
    }
  }
  out.sort((a, b) => b.y - a.y);
  return out;
}

/** Slice at a height: printable ASCII map, cheap for an agent to read. */
export function sliceMap(
  world: VoxelWorld,
  y: number,
  bounds: Box3,
  materialName: (id: number) => string,
): { rows: string[]; legend: Record<string, string> } {
  const symbols = new Map<number, string>();
  const legend: Record<string, string> = {};
  const palette = '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz+*#@&%$';
  const rows: string[] = [];
  for (let z = bounds.min[2]; z <= bounds.max[2]; z++) {
    let row = '';
    for (let x = bounds.min[0]; x <= bounds.max[0]; x++) {
      const id = world.get(x, y, z);
      if (id === AIR) {
        row += '.';
        continue;
      }
      let symbol = symbols.get(id);
      if (!symbol) {
        symbol = palette[symbols.size] ?? String.fromCharCode(0x0391 + symbols.size - palette.length);
        symbols.set(id, symbol);
        legend[symbol] = materialName(id);
      }
      row += symbol;
    }
    rows.push(row);
  }
  return { rows, legend };
}
