export interface PackItem {
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface PackedAtlas {
  width: number;
  height: number;
}

interface FreeRect { x: number; y: number; width: number; height: number }
interface Placement { x: number; y: number }

/** Free rects above this count are pruned; keeping it small bounds pack cost. */
const PRUNE_THRESHOLD = 192;
/** MaxRects is O(charts × freeRects); beyond this count skyline stays responsive. */
const MAXRECTS_LIMIT = 512;
/** Growth retries before the slower fallback packer takes over. */
const ATTEMPTS = 6;
const MIN_STRIP_ASPECT = 4;
const MIN_STRIP_ATLAS_ASPECT = 1.5;

/**
 * Both packers order items by one of these keys. Several orderings are tried
 * because no single one wins on every chart mix; the first fit wins, so the
 * same project always produces the same atlas.
 */
const ORDERS = ['area', 'long', 'perimeter', 'height', 'width'] as const;
type Order = typeof ORDERS[number];

function compare(order: Order, a: PackItem, b: PackItem): number {
  const areaA = a.width * a.height, areaB = b.width * b.height;
  switch (order) {
    case 'area': return areaB - areaA || Math.max(b.width, b.height) - Math.max(a.width, a.height);
    case 'long': return Math.max(b.width, b.height) - Math.max(a.width, a.height) || areaB - areaA;
    case 'perimeter': return (b.width + b.height) - (a.width + a.height) || areaB - areaA;
    case 'height': return b.height - a.height || b.width - a.width;
    default: return b.width - a.width || b.height - a.height;
  }
}

/** MaxRects with best-short-side-fit: tightest atlas, meant for small chart counts. */
function maxRects(items: readonly PackItem[], side: number, order: Order): Placement[] | null {
  const indices = items.map((_, index) => index).sort((a, b) => compare(order, items[a], items[b]) || a - b);
  let free: FreeRect[] = [{ x: 0, y: 0, width: side, height: side }];
  const placements: Placement[] = new Array(items.length);
  for (const index of indices) {
    const { width, height } = items[index];
    let best: { x: number; y: number; short: number; long: number } | null = null;
    for (const rect of free) {
      if (rect.width < width || rect.height < height) continue;
      const short = Math.min(rect.width - width, rect.height - height);
      const long = Math.max(rect.width - width, rect.height - height);
      if (!best || short < best.short || (short === best.short && long < best.long)) {
        best = { x: rect.x, y: rect.y, short, long };
      }
    }
    if (!best) return null;
    const x = best.x, y = best.y;
    placements[index] = { x, y };
    const next: FreeRect[] = [];
    for (const rect of free) {
      if (x >= rect.x + rect.width || x + width <= rect.x || y >= rect.y + rect.height || y + height <= rect.y) {
        next.push(rect);
        continue;
      }
      if (x > rect.x) next.push({ x: rect.x, y: rect.y, width: x - rect.x, height: rect.height });
      if (x + width < rect.x + rect.width) next.push({ x: x + width, y: rect.y, width: rect.x + rect.width - x - width, height: rect.height });
      if (y > rect.y) next.push({ x: rect.x, y: rect.y, width: rect.width, height: y - rect.y });
      if (y + height < rect.y + rect.height) next.push({ x: rect.x, y: y + height, width: rect.width, height: rect.y + rect.height - y - height });
    }
    free = next.length > PRUNE_THRESHOLD ? prune(next) : next;
  }
  return placements;
}

/** Drops free rects wholly contained by another one; containment cannot be used. */
function prune(rects: FreeRect[]): FreeRect[] {
  return rects.filter((a, i) => !rects.some((b, j) => j !== i
    && b.x <= a.x && b.y <= a.y && b.x + b.width >= a.x + a.width && b.y + b.height >= a.y + a.height
    && (b.width > a.width || b.height > a.height)));
}

/**
 * Skyline bottom-left packing: linear scans over the frontier, so thousands of
 * charts stay cheap. Slightly looser than MaxRects but a good upper bound.
 */
function skyline(items: readonly PackItem[], side: number, order: Order): Placement[] | null {
  const indices = items.map((_, index) => index).sort((a, b) => compare(order, items[a], items[b]) || a - b);
  let xs: number[] = [0], ws: number[] = [side], ys: number[] = [0];
  const placements: Placement[] = new Array(items.length);
  for (const index of indices) {
    const { width, height } = items[index];
    let bestX = -1, bestY = 0, bestTop = Infinity;
    for (let s = 0; s < xs.length && xs[s] + width <= side; s++) {
      let top = 0, remaining = width;
      for (let k = s; remaining > 0 && k < xs.length; k++) { top = Math.max(top, ys[k]); remaining -= ws[k]; }
      if (remaining > 0 || top + height > side) continue;
      // Prefer the lowest top edge; ties go to the leftmost position.
      if (top + height < bestTop) { bestX = xs[s]; bestY = top; bestTop = top + height; }
    }
    if (bestX < 0) return null;
    placements[index] = { x: bestX, y: bestY };
    const nx0 = bestX, nx1 = bestX + width, ny = bestY + height;
    const nextX: number[] = [], nextW: number[] = [], nextY: number[] = [];
    for (let s = 0; s < xs.length; s++) {
      const sx0 = xs[s], sx1 = sx0 + ws[s];
      if (sx1 <= nx0 || sx0 >= nx1) { nextX.push(sx0); nextW.push(ws[s]); nextY.push(ys[s]); continue; }
      if (sx0 < nx0) { nextX.push(sx0); nextW.push(nx0 - sx0); nextY.push(ys[s]); }
      if (sx1 > nx1) { nextX.push(nx1); nextW.push(sx1 - nx1); nextY.push(ys[s]); }
    }
    nextX.push(nx0); nextW.push(width); nextY.push(ny);
    const sorted = nextX.map((_, i) => i).sort((a, b) => nextX[a] - nextX[b]);
    xs = []; ws = []; ys = [];
    for (const i of sorted) {
      const last = xs.length - 1;
      if (last >= 0 && ys[last] === nextY[i] && xs[last] + ws[last] === nextX[i]) ws[last] += nextW[i];
      else { xs.push(nextX[i]); ws.push(nextW[i]); ys.push(nextY[i]); }
    }
  }
  return placements;
}

type Packer = (items: readonly PackItem[], side: number, order: Order) => Placement[] | null;

function tryPack(items: readonly PackItem[], side: number, packer: Packer): Placement[] | null {
  for (const order of ORDERS) {
    const placements = packer(items, side, order);
    if (placements) return placements;
  }
  return null;
}

/**
 * Give aligned, equal-sized strips an atlas elongated in their direction.
 * Try the shortest long edge first and stay within the trimmed square's area.
 */
function tryStripGrid(items: PackItem[], limit: number, atlas: PackedAtlas): PackedAtlas | null {
  if (items.length < 2) return null;
  const { width, height } = items[0];
  const horizontal = width > height;
  const long = Math.max(width, height), short = Math.min(width, height);
  if (short <= 0 || long < short * MIN_STRIP_ASPECT
    || items.some(item => item.width !== width || item.height !== height)) return null;

  const atlasLong = horizontal ? atlas.width : atlas.height;
  const atlasShort = horizontal ? atlas.height : atlas.width;
  if (atlasLong > atlasShort * MIN_STRIP_ATLAS_ASPECT) return null;

  const area = atlas.width * atlas.height;
  const maxAlong = Math.min(items.length, Math.floor(limit / long));
  for (let tilesAlong = 1; tilesAlong <= maxAlong; tilesAlong++) {
    const gridLong = tilesAlong * long;
    const gridShort = Math.ceil(items.length / tilesAlong) * short;
    if (gridShort > limit || gridLong <= gridShort * MIN_STRIP_ATLAS_ASPECT || gridLong * gridShort > area) continue;

    for (const [index, item] of items.entries()) {
      const along = (index % tilesAlong) * long;
      const across = Math.floor(index / tilesAlong) * short;
      item.x = horizontal ? along : across;
      item.y = horizontal ? across : along;
    }
    return horizontal ? { width: gridLong, height: gridShort } : { width: gridShort, height: gridLong };
  }
  return null;
}

/**
 * Packs charts into a tight square and trims the unused margin. A uniform
 * strip set may use a grid of equal or smaller area. Each chart already
 * includes its gutter in width/height, so no extra separation is needed.
 */
export function packAtlas(items: PackItem[], limit: number): PackedAtlas {
  if (items.length === 0) return { width: 0, height: 0 };
  const bound = minimalSquare(items);
  if (bound > limit) {
    const largest = items.reduce((value, item) => Math.max(value, item.width, item.height), 0);
    if (largest > limit) throw new Error('锐边孤岛超出 4096px 图集上限；未降低烘焙精度，请拆分模型');
    throw new Error('图集容量不足；未降低分辨率，请拆分模型');
  }
  const packer = items.length <= MAXRECTS_LIMIT ? maxRects : skyline;

  let placements: Placement[] | null = null;
  for (let side = bound, attempt = 0; attempt < ATTEMPTS && side <= limit; attempt++) {
    placements = tryPack(items, side, packer);
    if (placements) break;
    // Tight squares are rarely feasible at the area bound: growing by a few
    // percent lands on a near-minimal side without many retries.
    side = Math.max(side + 1, Math.ceil(side * 1.04));
  }
  // A large chart mix can still miss; retry with the cheaper packer rather
  // than failing a bake that has room to fit.
  if (!placements) {
    for (let side = bound; side <= limit; side = Math.min(limit + 1, Math.ceil(side * 1.15))) {
      placements = tryPack(items, side, skyline);
      if (placements) break;
    }
  }
  if (!placements) throw new Error('图集容量不足；未降低分辨率，请拆分模型');

  for (const [index, placement] of placements.entries()) {
    items[index].x = placement.x;
    items[index].y = placement.y;
  }
  let width = 0, height = 0;
  for (const item of items) {
    width = Math.max(width, item.x + item.width);
    height = Math.max(height, item.y + item.height);
  }
  const atlas = { width, height };
  return tryStripGrid(items, limit, atlas) ?? atlas;
}

function minimalSquare(items: readonly PackItem[]): number {
  let largest = 0, area = 0;
  for (const item of items) { largest = Math.max(largest, item.width, item.height); area += item.width * item.height; }
  return Math.max(largest, Math.ceil(Math.sqrt(area)));
}
