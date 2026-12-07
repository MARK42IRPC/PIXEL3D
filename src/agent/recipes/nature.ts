import type { VoxelBuilder } from '../builder';
import type { RecipeResult } from '../ops';
import type { Box3, Vec3 } from '../geometry';
import { boxContains, boxFrom, unionBox } from '../geometry';
import { mulberry32, valueNoise3, hashString } from '../noise';
import { discCells, ellipsoidCells, lineCells } from '../shapes';
import { makeMask } from '../terrain';
import { isRandomPlacementActive, normalizeRandomPlacement, placementKey, randomPlacementMoves, type RandomPlacementSettings } from '../../core/randomPlacement';
import { hash3, hashSeed, waterMaterial, type LandscapeResult } from './landscape';

/**
 * Props for a pond landscape: the hero tree, lotus, rocks, reeds, bushes,
 * flowers, mushrooms and paths.
 *
 * Every recipe reports the box it touched, and every recipe is deterministic in
 * (seed, params). Nothing reads the world except to avoid overwriting a floor
 * it did not create, so props stay independent and order-insensitive.
 */

/**
 * A prop is authored into a per-material cell list first and written in one
 * pass. That keeps `placed` honest (cells blocked by an existing voxel are not
 * counted) and lets a single recipe emit several materials cheaply.
 */
class CellCollector {
  private readonly groups = new Map<string, Vec3[]>();

  add(cell: Vec3, material: string): void {
    const list = this.groups.get(material);
    if (list) list.push(cell);
    else this.groups.set(material, [cell]);
  }

  get size(): number {
    let total = 0;
    for (const list of this.groups.values()) total += list.length;
    return total;
  }

  commit(
    builder: VoxelBuilder,
    options: { mode?: 'replace' | 'fill'; protect?: boolean } = {},
  ): RecipeResult {
    let placed = 0;
    let box: Box3 | null = null;
    for (const [material, cells] of this.groups) {
      const written = builder.paint(cells, material, {
        mode: options.mode ?? 'replace',
        protect: options.protect ?? true,
      });
      placed += written.region.placed;
      if (written.region.box) box = unionBox(box, written.region.box);
    }
    return { placed, removed: 0, box };
  }
}

// ---------------------------------------------------------------- tree ----

export interface BranchSpec {
  from: Vec3;
  to: Vec3;
  radius: number;
}

export interface FoliageSpec {
  center: Vec3;
  radii: Vec3;
  seed: number;
  /** Branch tip this clump must stay attached to. */
  link: Vec3;
  /** Lower noise makes the very top of the crown full instead of spiky. */
  noise?: number;
}

export interface TreePlan {
  base: Vec3;
  height: number;
  trunk: BranchSpec[];
  branches: BranchSpec[];
  foliage: FoliageSpec[];
  roots: BranchSpec[];
}

export interface TreeParams {
  x: number;
  z: number;
  /** Ground level; when omitted the tree stands on the batch's terrain. */
  y?: number;
  height?: number;
  trunkRadius?: number;
  seed?: string | number;
  /** Crown radius in cells. */
  crown?: number;
  /** Extra limbs. */
  primaries?: number;
  /** 0..1; how much air the leaf clusters leave between them. */
  airiness?: number;
  barkMaterials?: [string, string, string];
  leafMaterials?: [string, string, string, string];
  /** Split trunks (a double-stemmed hero tree). */
  splitAt?: number;
  lean?: number;
  /** Foliage density multiplier on cluster radius. */
  fill?: number;
  /** Optional shared placement jitter on the crown surface, never on structural wood. */
  foliageOffset?: Omit<RandomPlacementSettings, 'enabled'>;
}

const TREE_DEFAULTS = {
  height: 30,
  trunkRadius: 2.4,
  crown: 13,
  primaries: 4,
  airiness: 0.45,
  fill: 1,
};

/** Planning pass: pure geometry, so it can be inspected before it is written. */
export function planTree(params: TreeParams): TreePlan {
  const rng = mulberry32(hashString(`tree:${params.seed ?? `${params.x},${params.y},${params.z}`}`));
  const height = Math.round(params.height ?? TREE_DEFAULTS.height);
  const trunkRadius = params.trunkRadius ?? TREE_DEFAULTS.trunkRadius;
  const crown = params.crown ?? TREE_DEFAULTS.crown;
  const primaries = Math.max(2, Math.round(params.primaries ?? TREE_DEFAULTS.primaries));
  const airiness = params.airiness ?? TREE_DEFAULTS.airiness;
  const fill = params.fill ?? TREE_DEFAULTS.fill;
  const lean = params.lean ?? 0;
  const base: Vec3 = [Math.round(params.x), Math.round(params.y ?? 0), Math.round(params.z)];
  const branches: BranchSpec[] = [];
  const foliage: FoliageSpec[] = [];
  const roots: BranchSpec[] = [];

  // Trunk: a tapered, slightly leaning cylinder built from short segments so a
  // lean never leaves a stair-stepped hole.
  const splitAt = params.splitAt ?? Math.round(height * 0.55);
  const trunkTopY = base[1] + splitAt;
  const leanX = Math.round(lean * splitAt * 0.35);
  const leanZ = Math.round(lean * splitAt * 0.15);
  const segments = Math.max(2, Math.ceil(splitAt / 4));
  for (let i = 0; i < segments; i++) {
    const t0 = i / segments;
    const t1 = (i + 1) / segments;
    const from: Vec3 = [base[0] + Math.round(leanX * t0), base[1] + Math.round(splitAt * t0), base[2] + Math.round(leanZ * t0)];
    const to: Vec3 = [base[0] + Math.round(leanX * t1), base[1] + Math.round(splitAt * t1), base[2] + Math.round(leanZ * t1)];
    branches.push({ from, to, radius: lerp(trunkRadius, trunkRadius * 0.62, t1) + (rng() - 0.5) * 0.25 });
  }

  // Roots: short and thick, mostly buried, so the tree meets the ground.
  const rootCount = 5 + Math.floor(rng() * 3);
  for (let i = 0; i < rootCount; i++) {
    const angle = (i / rootCount) * Math.PI * 2 + rng() * 0.5;
    const reach = trunkRadius * 2.6 + rng() * 2.4;
    roots.push({
      from: [base[0], base[1] + 1, base[2]],
      to: [
        base[0] + Math.round(Math.cos(angle) * reach),
        base[1] - Math.round(1 + rng() * 2),
        base[2] + Math.round(Math.sin(angle) * reach),
      ],
      radius: Math.max(1.1, trunkRadius * 0.5),
    });
  }

  // Two leaders continue from the split, each fanning into secondaries.
  const top: Vec3 = [base[0] + leanX, trunkTopY, base[2] + leanZ];
  const leaders = 2;
  for (let leader = 0; leader < leaders; leader++) {
    const leaderAngle = -Math.PI / 2 + leader * Math.PI + (rng() - 0.5) * 0.6;
    const leaderLength = Math.round((height - splitAt) * (0.55 + rng() * 0.2));
    const leaderRadius = trunkRadius * 0.66;
    const tiers = Math.max(2, Math.round(leaderLength / 6));
    let cursor: Vec3 = [...top];
    for (let tier = 0; tier < tiers; tier++) {
      const t = (tier + 1) / tiers;
      const angle = leaderAngle + (rng() - 0.5) * 0.9;
      const horizontal = leaderLength * (0.55 + t * 0.55);
      const next: Vec3 = [
        Math.round(top[0] + Math.cos(angle) * horizontal * 0.6),
        Math.round(top[1] + leaderLength * t * 0.95),
        Math.round(top[2] + Math.sin(angle) * horizontal * 0.6),
      ];
      branches.push({ from: cursor, to: next, radius: Math.max(1, lerp(leaderRadius, 0.8, t)) });
      cursor = next;
      foliage.push(...crownClusters(next, crown * (0.72 - t * 0.22) * fill, airiness, rng));
    }
  }

  // Primaries: four to six limbs around the crown, each ending in clusters.
  for (let index = 0; index < primaries; index++) {
    const angle = (index / primaries) * Math.PI * 2 + rng() * 0.7;
    const start: Vec3 = [
      base[0] + Math.round(leanX * 0.8) + Math.round(Math.cos(angle) * trunkRadius * 0.4),
      base[1] + Math.round(splitAt * (0.5 + rng() * 0.3)),
      base[2] + Math.round(leanZ * 0.8) + Math.round(Math.sin(angle) * trunkRadius * 0.4),
    ];
    const reach = crown * (0.75 + rng() * 0.35);
    const rise = height * (0.18 + rng() * 0.16);
    const end: Vec3 = [
      Math.round(start[0] + Math.cos(angle) * reach),
      Math.round(start[1] + rise),
      Math.round(start[2] + Math.sin(angle) * reach),
    ];
    branches.push({ from: start, to: end, radius: Math.max(1.1, trunkRadius * 0.46) });
    foliage.push(...crownClusters(end, crown * 0.66 * fill, airiness, rng));

    // One or two forks per limb keep the silhouette from looking like a pinwheel.
    const forks = 1 + (rng() > 0.5 ? 1 : 0);
    for (let fork = 0; fork < forks; fork++) {
      const forkAngle = angle + (fork === 0 ? -1 : 1) * (0.5 + rng() * 0.5);
      const mid: Vec3 = [
        Math.round(lerp(start[0], end[0], 0.6)),
        Math.round(lerp(start[1], end[1], 0.6)),
        Math.round(lerp(start[2], end[2], 0.6)),
      ];
      const forkEnd: Vec3 = [
        Math.round(mid[0] + Math.cos(forkAngle) * reach * 0.55),
        Math.round(mid[1] + rise * 0.55),
        Math.round(mid[2] + Math.sin(forkAngle) * reach * 0.55),
      ];
      branches.push({ from: mid, to: forkEnd, radius: Math.max(0.9, trunkRadius * 0.3) });
      foliage.push(...crownClusters(forkEnd, crown * 0.48 * fill, airiness, rng));
    }
  }

  // A crown cap so the tree does not end in a flat hole between limbs.
  foliage.push({
    center: [base[0] + leanX, base[1] + height, base[2] + leanZ],
    radii: [crown * 0.55 * fill, crown * 0.34 * fill, crown * 0.55 * fill],
    seed: Math.floor(rng() * 100000),
    link: [base[0] + leanX, base[1] + height - 3, base[2] + leanZ],
    noise: 0.3,
  });

  return { base, height, trunk: branches.slice(0, segments), branches, foliage, roots };
}

function crownClusters(center: Vec3, radius: number, airiness: number, rng: () => number): FoliageSpec[] {
  const count = 2 + Math.floor(rng() * 3);
  const clusters: FoliageSpec[] = [];
  for (let i = 0; i < count; i++) {
    const spread = radius * (0.35 + rng() * 0.4);
    const angle = rng() * Math.PI * 2;
    clusters.push({
      center: [
        Math.round(center[0] + Math.cos(angle) * spread),
        Math.round(center[1] + (rng() - 0.3) * radius * 0.45),
        Math.round(center[2] + Math.sin(angle) * spread),
      ],
      radii: [
        Math.max(2, radius * (0.42 + rng() * 0.28) * (1 - airiness * 0.25)),
        Math.max(2, radius * (0.3 + rng() * 0.2) * (1 - airiness * 0.2)),
        Math.max(2, radius * (0.42 + rng() * 0.28) * (1 - airiness * 0.25)),
      ],
      seed: Math.floor(rng() * 100000),
      link: center,
    });
  }
  return clusters;
}

export function buildTree(builder: VoxelBuilder, params: TreeParams): RecipeResult {
  const collector = new CellCollector();
  const plan = planTree(params);
  const [bark, barkDark, barkLight] = params.barkMaterials ?? ['bark', 'bark_dark', 'bark_light'];
  const [leafLight, leafMid, leafDark, leafDeep] = params.leafMaterials ?? ['leaf_light', 'leaf_mid', 'leaf_dark', 'leaf_deep'];
  const seed = hashSeed(`foliage:${params.seed ?? `${params.x},${params.y},${params.z}`}`);

  for (const branch of plan.trunk) {
    for (const cell of lineCells(branch.from, branch.to, branch.radius)) {
      const n = valueNoise3(cell[0] / 2.2, cell[1] / 3.4, cell[2] / 2.2, seed);
      collector.add(cell, n > 0.72 ? barkLight : n < 0.3 ? barkDark : bark);
    }
  }
  for (const root of plan.roots) {
    for (const cell of lineCells(root.from, root.to, root.radius)) {
      collector.add(cell, valueNoise3(cell[0] / 2, cell[1] / 2, cell[2] / 2, seed + 5) > 0.55 ? barkDark : bark);
    }
  }
  for (const branch of plan.branches.slice(plan.trunk.length)) {
    for (const cell of lineCells(branch.from, branch.to, Math.max(0.75, branch.radius))) {
      collector.add(cell, valueNoise3(cell[0] / 2.2, cell[1] / 2.6, cell[2] / 2.2, seed + 9) > 0.7 ? barkLight : bark);
    }
  }

  const offset = normalizeRandomPlacement({ ...params.foliageOffset, enabled: !!params.foliageOffset });
  const jitter = isRandomPlacementActive(offset);
  const canopy = new Map<string, { cell: Vec3; material: string }>();
  const addLeaf = (cell: Vec3, material: string) => {
    if (jitter) canopy.set(placementKey(cell), { cell, material });
    else collector.add(cell, material);
  };
  const airiness = params.airiness ?? TREE_DEFAULTS.airiness;
  for (const cluster of plan.foliage) {
    // Weld: without this, a clump whose centre sits a few cells off the branch
    // tip can be separated by the noise erosion and hang in the air.
    for (const cell of lineCells(cluster.link, cluster.center, 1.3)) {
      addLeaf(cell, leafDeep);
    }
    for (const cell of ellipsoidCells(cluster.center, cluster.radii, {
      noise: cluster.noise ?? 0.55 + airiness * 0.5,
      noiseScale: 2.4,
      seed: cluster.seed,
    })) {
      const heightFraction = (cell[1] - cluster.center[1]) / Math.max(1, cluster.radii[1]);
      const rim = Math.hypot((cell[0] - cluster.center[0]) / cluster.radii[0], (cell[2] - cluster.center[2]) / cluster.radii[2]);
      const noise = valueNoise3(cell[0] / 2.6, cell[1] / 2.6, cell[2] / 2.6, cluster.seed + 3);
      // Coarse patches, then a rim/underside pass so the crown reads as volume
      // with light on top and shade underneath, not as a uniform green blob.
      let material: string;
      if (noise > 0.64) material = leafLight;
      else if (noise > 0.42) material = leafMid;
      else if (noise > 0.2) material = leafDark;
      else material = leafDeep;
      if (heightFraction > 0.45 && noise > 0.3) material = leafLight;
      if (heightFraction < -0.4 || (rim > 0.85 && noise < 0.5)) material = leafDeep;
      addLeaf(cell, material);
    }
  }

  if (jitter) {
    const faceSteps: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const neighbors = ([x, y, z]: readonly [number, number, number]): Vec3[] =>
      faceSteps.map(([dx, dy, dz]) => [x + dx, y + dy, z + dz]);
    const fringe = [...canopy.values()].filter(({ cell }) =>
      neighbors(cell).filter((point) => canopy.has(placementKey(point))).length < 4);
    const fringeKeys = new Set(fringe.map(({ cell }) => placementKey(cell)));
    // Keep the woody structure and dense foliage in place; migrated leaves must touch the crown.
    const moves = randomPlacementMoves(fringe.map(({ cell }) => cell), offset, seed, (target) =>
      !canopy.has(placementKey(target)) && builder.idAt(...target) === 0 && neighbors(target).some((point) => {
        const key = placementKey(point);
        return canopy.has(key) && !fringeKeys.has(key);
      }));
    for (const { cell, material } of canopy.values()) {
      const target = moves.get(placementKey(cell));
      collector.add(target ? [...target] : cell, material);
    }
  }
  const result = collector.commit(builder);
  result.label = `树 @${plan.base.join(',')} 高 ${plan.height}`;
  return result;
}

// ---------------------------------------------------------------- lotus ----

export interface BloomParams {
  x: number;
  z: number;
  /** Base y: the water surface the stem rises from. */
  y: number;
  /** Stem height above `y`; the flower head centers at y + stem. */
  stem?: number;
  /** Flower head radius in cells. */
  radius?: number;
  seed?: string | number;
  /** Layer count of the petal shell. */
  layers?: number;
  petalScale?: number;
  materials?: { petal?: string; petalLight?: string; petalDeep?: string; core?: string; stem?: string };
}

/**
 * A lotus bloom: a thin, gently leaning stem and a cupped ring of petals with a
 * bright stamen core. Petals are built as connected lines from the head centre,
 * so no petal can float, and the tips widen so the flower reads at 960 px.
 */
export function buildLotusBloom(builder: VoxelBuilder, params: BloomParams): RecipeResult {
  const collector = new CellCollector();
  const rng = mulberry32(hashString(`bloom:${params.seed ?? `${params.x},${params.z}`}`));
  const x = Math.round(params.x);
  const z = Math.round(params.z);
  const waterY = Math.round(params.y);
  const stem = Math.max(2, Math.min(16, Math.round(params.stem ?? 5)));
  const radius = Math.max(1.8, params.radius ?? 3.6);
  const layers = Math.max(1, Math.min(3, Math.round(params.layers ?? 2)));
  const petalScale = params.petalScale ?? 1;
  const materials = {
    petal: params.materials?.petal ?? 'lotus_petal',
    petalLight: params.materials?.petalLight ?? 'lotus_petal_light',
    petalDeep: params.materials?.petalDeep ?? 'lotus_petal_deep',
    core: params.materials?.core ?? 'lotus_core',
    stem: params.materials?.stem ?? 'lotus_pad_dark',
  };

  const leanX = rng() > 0.5 ? 1 : -1;
  const leanZ = rng() > 0.5 ? 1 : -1;
  const head: Vec3 = [x + leanX, waterY + stem, z + leanZ];

  // Stem: two thin, 6-connected segments. Radius 0.5 keeps a single cell per
  // step, which is what makes a lotus stem read as a stem and not a pillar.
  const elbow: Vec3 = [
    Math.round((x + head[0]) / 2),
    waterY + Math.max(1, Math.round(stem * 0.5)),
    Math.round((z + head[2]) / 2),
  ];
  for (const cell of lineCells([x, waterY, z], elbow, 0.55)) collector.add(cell, materials.stem);
  for (const cell of lineCells(elbow, head, 0.55)) collector.add(cell, materials.stem);

  // Petals: three rings at most, each a set of cupped lines with a broad tip.
  for (let layer = 0; layer < layers; layer++) {
    const ring = radius * (1 - layer * 0.26) * petalScale;
    const count = layer === 0 ? 7 : layer === 1 ? 5 : 4;
    const rotation = layer * 0.48 + rng() * 0.25;
    const rise = 1.1 + layer * 0.85;
    for (let petal = 0; petal < count; petal++) {
      const angle = (petal / count) * Math.PI * 2 + rotation;
      const outwardX = Math.cos(angle);
      const outwardZ = Math.sin(angle);
      const tangentX = -outwardZ;
      const tangentZ = outwardX;
      const tip: Vec3 = [
        head[0] + Math.round(outwardX * ring),
        head[1] + Math.round(rise * (1 + rng() * 0.15)),
        head[2] + Math.round(outwardZ * ring),
      ];
      for (const cell of lineCells(head, tip, 0.8)) collector.add(cell, materials.petal);
      // Broad tip: a three-cell fan makes the petal read as a petal from above.
      const width = layer === 0 ? 1 : 0;
      for (let offset = -width; offset <= width; offset++) {
        if (offset === 0) continue;
        const edge: Vec3 = [tip[0] + Math.round(tangentX * offset), tip[1], tip[2] + Math.round(tangentZ * offset)];
        for (const cell of lineCells(tip, edge, 0)) collector.add(cell, materials.petal);
      }
      collector.add(tip, materials.petalLight);
      // A darker underside one cell below the tip gives the cup depth.
      collector.add([tip[0], tip[1] - 1, tip[2]], materials.petalDeep);
    }
  }

  // Receptacle and stamen core: the disc sits inside the petal ring.
  for (const cell of discCells([head[0], head[1] + 1, head[2]], Math.max(1, radius * 0.3), 1, 0.4)) {
    collector.add(cell, materials.core);
  }
  collector.add([head[0], head[1] + 2, head[2]], materials.core);

  const result = collector.commit(builder);
  result.label = `荷花 @${x},${z} 高 ${stem}`;
  return result;
}
export interface PadParams {
  x: number;
  z: number;
  /** Water-surface y. */
  y: number;
  radius?: number;
  /** Rotation of the characteristic notch, radians. */
  notchAngle?: number;
  seed?: string | number;
  /** Cup the leaf upward. */
  cup?: number;
  material?: string;
  darkMaterial?: string;
  stem?: boolean;
}

export function buildLotusPad(builder: VoxelBuilder, params: PadParams): RecipeResult {
  const collector = new CellCollector();
  const x = Math.round(params.x);
  const z = Math.round(params.z);
  const y = Math.round(params.y);
  const radius = Math.max(1.6, params.radius ?? 4);
  const cup = params.cup ?? 0.18;
  const material = params.material ?? 'lotus_pad';
  const darkMaterial = params.darkMaterial ?? 'lotus_pad_dark';
  const seed = hashSeed(`pad:${params.seed ?? `${x},${z}`}`);
  const notch = params.notchAngle ?? 0.6;
  const notchWidth = Math.max(0.28, 2.2 / radius);

  for (const [cx, cy, cz] of discCells([x, y + 1, z], radius, 1, 0.35, seed)) {
    const dx = cx - x;
    const dz = cz - z;
    const angle = Math.atan2(dz, dx);
    let delta = Math.abs(((angle - notch + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    delta = Math.PI - delta;
    if (delta < notchWidth) continue;
    const r = Math.hypot(dx, dz) / radius;
    const lift = Math.round(Math.pow(Math.max(0, r - 0.45), 2) * radius * cup * 2.4);
    // A cupped rim that only moves up one cell at a time is edge-connected.
    // Fill the column beneath it so the leaf stays a single 6-connected sheet.
    for (let level = 1; level <= Math.max(0, lift); level++) {
      collector.add([cx, cy + level - 1, cz], darkMaterial);
    }
    const cell: Vec3 = [cx, cy + lift, cz];
    // Radial veins: every third ring gets a lighter cell so the leaf reads as
    // a leaf from above, where the player looks most.
    const ring = Math.round(r * 3);
    const spoke = Math.round((angle / (Math.PI * 2)) * 12);
    const vein = hash3(spoke, ring, 3, seed) < 0.35 || (ring % 2 === 0 && hash3(spoke, 1, ring, seed) < 0.4);
    collector.add(cell, vein ? material : darkMaterial);
  }
  if (params.stem !== false) {
    collector.add([x, y, z], 'lotus_pad_dark');
  }

  const result = collector.commit(builder);
  result.label = `莲叶 @${x},${z} r${radius}`;
  return result;
}

export interface LilyClusterParams {
  x: number;
  z: number;
  y: number;
  /** Scatter radius. */
  spread?: number;
  count?: number;
  seed?: string | number;
  minRadius?: number;
  maxRadius?: number;
}

/** Several pads scattered without overlapping, in one call. */
export function buildLilyCluster(builder: VoxelBuilder, params: LilyClusterParams): RecipeResult {
  const rng = mulberry32(hashString(`lily:${params.seed ?? `${params.x},${params.z}`}`));
  const count = Math.max(1, Math.round(params.count ?? 5));
  const spread = params.spread ?? 7;
  const taken: Array<{ x: number; z: number; r: number }> = [];
  let placedTotal = 0;
  let box: Box3 | null = null;
  for (let i = 0; i < count; i++) {
    const radius = lerp(params.minRadius ?? 2.6, params.maxRadius ?? 4.2, rng());
    let px = params.x;
    let pz = params.z;
    let ok = false;
    for (let attempt = 0; attempt < 24 && !ok; attempt++) {
      const angle = rng() * Math.PI * 2;
      const distance = Math.sqrt(rng()) * spread;
      px = Math.round(params.x + Math.cos(angle) * distance);
      pz = Math.round(params.z + Math.sin(angle) * distance);
      ok = taken.every((other) => Math.hypot(other.x - px, other.z - pz) > other.r + radius + 1);
    }
    if (!ok) continue;
    taken.push({ x: px, z: pz, r: Math.ceil(radius) });
    const pad = buildLotusPad(builder, {
      x: px,
      z: pz,
      y: params.y,
      radius,
      seed: `${params.seed ?? 'lily'}:${i}`,
      notchAngle: rng() * Math.PI * 2,
    });
    placedTotal += pad.placed;
    if (pad.box) box = unionBox(box, pad.box);
  }
  return { placed: placedTotal, removed: 0, box, label: `荷叶簇 ${taken.length} 片` };
}

// ---------------------------------------------------------------- pond ----

export interface PondParams {
  /** Uniform water thickness; omitted preserves the existing profile. */
  depth?: number;
  /** By default existing water is recolored; false only fills newly wet cells. */
  refill?: boolean;
  seed?: string | number;
  terrain?: Pick<LandscapeResult, 'surface' | 'surfaceMask' | 'waterMask' | 'waterColumn' | 'pondDepthMap'>;
  base?: number;
  origin?: Vec3;
  clip?: Box3 | null;
}

/** Regrade the existing landscape water outline without overwriting props. */
export function buildPond(builder: VoxelBuilder, params: PondParams): RecipeResult {
  const terrain = params.terrain;
  if (!terrain) throw new Error('pond 需要同一批次里更早的 landscape（提供 pond 轮廓）');
  const base = params.base ?? 0;
  const [originX, , originZ] = params.origin ?? [0, 0, 0];
  const seed = hashSeed(`pond:${params.seed ?? 'pond'}`);
  const result: RecipeResult = { placed: 0, removed: 0, box: null, label: '重铺水体与池底' };
  const substrate = new Set(['pebble', 'sand', 'dirt', 'stone', 'rock']);
  for (let x = 0; x < terrain.waterMask.length; x++) for (let z = 0; z < terrain.waterMask[x].length; z++) {
    if (!terrain.waterMask[x][z]) continue;
    const wx = originX + x;
    const wz = originZ + z;
    const thickness = params.depth ?? terrain.waterColumn[x][z];
    const bed = base - thickness;
    const bottom = Math.min(bed, terrain.surfaceMask[x][z] ? terrain.surface[x][z] : base - terrain.waterColumn[x][z]);
    let depth = 0;
    terrain.surfaceMask[x][z] = false;
    for (let y = base; y >= bottom; y--) {
      if (params.clip && !boxContains(params.clip, wx, y, wz)) continue;
      const before = builder.nameAt(wx, y, wz);
      const isWater = before.startsWith('water_');
      const target = y > bed ? waterMaterial(x, z, base - y, thickness, seed) : y === bed ? 'pebble' : 'stone';
      if (!(isWater && y > bed && params.refill === false) && (before === 'air' || isWater || substrate.has(before))) {
        if (builder.set(wx, y, wz, target)) {
          result.placed++;
          result.box = unionBox(result.box, { min: [wx, y, wz], max: [wx, y, wz] });
        }
      }
      const after = builder.nameAt(wx, y, wz);
      if (after.startsWith('water_')) depth++;
      else if (after !== 'air' && !terrain.surfaceMask[x][z]) {
        terrain.surfaceMask[x][z] = true;
        terrain.surface[x][z] = y;
      }
    }
    terrain.waterColumn[x][z] = depth;
    terrain.pondDepthMap[x][z] = depth;
    terrain.waterMask[x][z] = depth > 0;
  }
  return result;
}
// ---------------------------------------------------------------- rocks ----

export interface RockParams {
  x: number;
  y: number;
  z: number;
  radius?: number;
  height?: number;
  seed?: string | number;
  material?: string;
  mossMaterial?: string;
  moss?: number;
  /** Rocks are lumpy; this controls the lump size. */
  noiseScale?: number;
}

export function buildRock(builder: VoxelBuilder, params: RockParams): RecipeResult {
  const collector = new CellCollector();
  const x = Math.round(params.x);
  const y = Math.round(params.y);
  const z = Math.round(params.z);
  const radius = params.radius ?? 3;
  const height = params.height ?? radius * 0.8;
  const seed = hashSeed(`rock:${params.seed ?? `${x},${y},${z}`}`);
  const material = params.material ?? 'rock';
  const mossMaterial = params.mossMaterial ?? 'rock_moss';
  const mossAmount = params.moss ?? 0.35;
  const noiseScale = params.noiseScale ?? 1.6;

  const center: Vec3 = [x, y + Math.round(height * 0.35), z];
  for (const cell of ellipsoidCells(center, [radius, height, radius * (0.75 + hash3(x, y, z, seed) * 0.4)], {
    noise: 0.7,
    noiseScale,
    seed,
  })) {
    const top = (cell[1] - center[1]) / height;
    const n = valueNoise3(cell[0] / 1.8, cell[1] / 1.8, cell[2] / 1.8, seed + 3);
    const isMoss = top > 0.15 && n < mossAmount;
    collector.add(cell, isMoss ? mossMaterial : n > 0.78 ? 'rock' : material);
  }

  const result = collector.commit(builder);
  result.label = `岩石 @${x},${y},${z}`;
  return result;
}

// ---------------------------------------------------------------- reeds ----

export interface ReedsParams {
  x: number;
  z: number;
  y: number;
  radius?: number;
  count?: number;
  seed?: string | number;
  minHeight?: number;
  maxHeight?: number;
  width?: number;
  /** Optional per-stem ground probe injected by the batch. */
  surface?: (x: number, z: number) => number | null;
}

export function buildReeds(builder: VoxelBuilder, params: ReedsParams): RecipeResult {
  const collector = new CellCollector();
  const rng = mulberry32(hashString(`reeds:${params.seed ?? `${params.x},${params.z}`}`));
  const count = Math.max(1, Math.round(params.count ?? 8));
  const radius = params.radius ?? 4;
  const width = Math.max(1, Math.round(params.width ?? 2));
  const minHeight = params.minHeight ?? 3;
  const maxHeight = params.maxHeight ?? 8;

  for (let i = 0; i < count; i++) {
    const angle = rng() * Math.PI * 2;
    const distance = Math.sqrt(rng()) * radius;
    const x = Math.round(params.x + Math.cos(angle) * distance);
    const z = Math.round(params.z + Math.sin(angle) * distance);
    const height = Math.round(lerp(minHeight, maxHeight, rng()));
    const bendX = rng() > 0.5 ? 1 : -1;
    const baseY = params.surface ? params.surface(x, z) : Math.round(params.y);
    if (baseY === null) continue;
    const tip: Vec3 = [x + bendX * Math.round(1 + rng() * 2), baseY + height, z + (rng() > 0.5 ? 1 : 0)];
    for (const cell of lineCells([x, baseY, z], tip, 0.85)) {
      const h = cell[1] - baseY;
      const material = h < 2 ? 'reed' : h > height * 0.55 ? 'reed' : 'grass_dark';
      collector.add(cell, material);
      if (h < height * 0.6) for (let extra = 1; extra < width; extra++) {
        collector.add([cell[0] - bendX * extra, cell[1], cell[2]], material);
      }
    }
    if (rng() > 0.55) {
      // Cattail head sits on the actual tip cell, which may be leaned sideways.
      collector.add([tip[0], tip[1], tip[2]], 'cattail');
      collector.add([tip[0], tip[1] + 1, tip[2]], 'cattail');
    }
  }

  const result = collector.commit(builder);
  result.label = `芦苇 @${params.x},${params.z}`;
  return result;
}

// --------------------------------------------------------------- bushes ----

export interface BushParams {
  x: number;
  y: number;
  z: number;
  radius?: number;
  seed?: string | number;
  height?: number;
  material?: string;
  berries?: number;
  berryMaterial?: string;
}

export function buildBush(builder: VoxelBuilder, params: BushParams): RecipeResult {
  const collector = new CellCollector();
  const rng = mulberry32(hashString(`bush:${params.seed ?? `${params.x},${params.z}`}`));
  const radius = params.radius ?? 3.4;
  const height = params.height ?? radius * 0.8;
  const seed = hashSeed(`bush:${params.seed ?? params.x}`);
  const center: Vec3 = [Math.round(params.x), Math.round(params.y) + Math.round(height * 0.55), Math.round(params.z)];
  const clusters = 2 + Math.floor(rng() * 3);
  const leaves: Vec3[] = [];
  for (let i = 0; i < clusters; i++) {
    const offset: Vec3 = [
      center[0] + Math.round((rng() - 0.5) * radius * 1.3),
      center[1] + Math.round((rng() - 0.4) * height * 0.5),
      center[2] + Math.round((rng() - 0.5) * radius * 1.3),
    ];
    for (const cell of ellipsoidCells(offset, [radius * 0.7, height * 0.7, radius * 0.7], {
      noise: 0.6,
      noiseScale: 2,
      seed: seed + i * 31,
    })) {
      const n = valueNoise3(cell[0] / 2, cell[1] / 2, cell[2] / 2, seed + 7);
      const up = (cell[1] - center[1]) / height;
      collector.add(cell, up > 0.35 ? 'leaf_light' : n > 0.6 ? 'leaf_mid' : n > 0.3 ? 'leaf_dark' : 'leaf_deep');
      leaves.push(cell);
    }
  }
  // Berries replace outer leaf cells instead of hanging in the air beside the
  // bush; a one-voxel berry in mid-air is exactly the kind of stray speck that
  // ruins a clean voxel silhouette.
  const berries = params.berries ?? 2;
  for (let i = 0; i < berries && leaves.length > 8; i++) {
    const pick = leaves[Math.floor((leaves.length * 0.55) + rng() * (leaves.length * 0.45 - 1))];
    collector.add(pick, params.berryMaterial ?? 'flower_red');
  }
  void params.material;
  const result = collector.commit(builder);
  result.label = `灌木 @${params.x},${params.z}`;
  return result;
}

// -------------------------------------------------------------- flowers ----

export interface FlowerPatchParams {
  /** Patch footprint box [x0, y0, z0, x1, y1, z1]; y is the ground to stand on. */
  box: number[];
  count?: number;
  seed?: string | number;
  colors?: string[];
  /** Required: the surface to place flowers on. */
  surface?: (x: number, z: number) => number | null;
  height?: number[];
  /** Skip columns where this returns true (water, paths, under the tree). */
  skip?: (x: number, z: number) => boolean;
}

export function buildFlowerPatch(builder: VoxelBuilder, params: FlowerPatchParams): RecipeResult {
  const collector = new CellCollector();
  const rng = mulberry32(hashString(`flowers:${params.seed ?? params.box.join(',')}`));
  const { min: [x0, groundY, z0], max: [x1, , z1] } = boxFrom(params.box);
  const count = Math.max(1, params.count ?? 40);
  const colors = params.colors ?? ['flower_white', 'flower_yellow', 'flower_blue', 'flower_red'];
  const [minHeight, maxHeight] = params.height ?? [1, 3];
  const surface = params.surface;
  const skip = params.skip;
  const spanX = x1 - x0;
  const spanZ = z1 - z0;

  for (let i = 0; i < count; i++) {
    const x = Math.round(x0 + rng() * spanX);
    const z = Math.round(z0 + rng() * spanZ);
    if (skip?.(x, z)) continue;
    const y = surface ? surface(x, z) : groundY;
    if (y === null || y === undefined) continue;
    const height = Math.round(lerp(minHeight, maxHeight, rng()));
    const color = colors[Math.floor(rng() * colors.length)];
    for (let h = 1; h <= height; h++) collector.add([x, y + h, z], 'grass_dark');
    collector.add([x, y + height + 1, z], color);
    if (height >= 3 && rng() > 0.6) collector.add([x + (rng() > 0.5 ? 1 : -1), y + height, z], color);
  }

  const result = collector.commit(builder);
  result.label = `野花 ×${count}`;
  return result;
}

export interface MushroomParams {
  x: number;
  y: number;
  z: number;
  capRadius?: number;
  seed?: string | number;
  capMaterial?: string;
  stemMaterial?: string;
}

export function buildMushroom(builder: VoxelBuilder, params: MushroomParams): RecipeResult {
  const collector = new CellCollector();
  const rng = mulberry32(hashString(`mushroom:${params.seed ?? `${params.x},${params.z}`}`));
  const x = Math.round(params.x);
  const y = Math.round(params.y);
  const z = Math.round(params.z);
  const radius = params.capRadius ?? 1.6;
  const stemHeight = 1 + Math.round(rng() * 2);
  for (let h = 1; h <= stemHeight; h++) collector.add([x, y + h, z], params.stemMaterial ?? 'mushroom_stem');
  const capY = y + stemHeight + 1;
  for (const cell of discCells([x, capY, z], radius, 1, 0.5, hashSeed(String(params.seed ?? x)))) {
    collector.add(cell, params.capMaterial ?? 'mushroom_cap');
  }
  collector.add([x, capY, z], params.stemMaterial ?? 'mushroom_stem');
  const result = collector.commit(builder);
  result.label = `蘑菇 @${x},${z}`;
  return result;
}

export interface PathParams {
  from: [number, number];
  to: [number, number];
  width?: number;
  bend?: number;
  material?: string;
  belowMaterial?: string;
  seed?: string | number;
  surface?: (x: number, z: number) => number | null;
}

export function buildPath(builder: VoxelBuilder, params: PathParams): RecipeResult {
  const collector = new CellCollector();
  const surface = params.surface;
  if (!surface) throw new Error('path 需要 terrain.surface（先运行 landscape）');
  const width = Math.max(1, params.width ?? 3);
  const radius = width / 2;
  const material = params.material ?? 'path_stone';
  const below = params.belowMaterial ?? 'path_dirt';
  const steps = Math.ceil((Math.hypot(params.to[0] - params.from[0], params.to[1] - params.from[1]) + 2 * Math.abs(params.bend ?? 0)) * 2) + 1;
  const seed = hashSeed(`path:${params.seed ?? params.from.join(',')}`);
  for (let step = 0; step <= steps; step++) {
    const t = step / steps;
    const cx = params.from[0] + (params.to[0] - params.from[0]) * t + Math.sin(t * Math.PI) * (params.bend ?? 0);
    const cz = params.from[1] + (params.to[1] - params.from[1]) * t + Math.sin(t * Math.PI) * (params.bend ?? 0) * 0.4;
    for (let ox = -Math.ceil(radius); ox <= Math.ceil(radius); ox++) {
      for (let oz = -Math.ceil(radius); oz <= Math.ceil(radius); oz++) {
        const distance = Math.hypot(ox, oz);
        if (distance > radius - 0.2) continue;
        if (distance > 0 && distance > radius - 1 && hash3(ox, 2, oz, seed) < 0.4) continue;
        const x = Math.round(cx) + ox;
        const z = Math.round(cz) + oz;
        const y = surface(x, z);
        if (y === null || y === undefined) continue;
        collector.add([x, y, z], material);
        if (params.belowMaterial !== undefined && builder.idAt(x, y - 1, z) !== 0) collector.add([x, y - 1, z], below);
        if (hash3(x, y, z, seed + 11) > 0.8) collector.add([x, y + 1, z], 'pebble');
      }
    }
  }
  const result = collector.commit(builder);
  result.label = '小径';
  return result;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Exposed so the quality pass can reuse the same shoreline test. */
export function shorelineMask(water: boolean[][], x: number, z: number): boolean {
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      if (water[x + ox]?.[z + oz]) return true;
    }
  }
  return false;
}

export { makeMask };
