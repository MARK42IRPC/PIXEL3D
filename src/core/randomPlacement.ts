export const OFFSET_DIRECTIONS = ['+x', '-x', '+y', '-y', '+z', '-z'] as const;
export type OffsetDirection = typeof OFFSET_DIRECTIONS[number];
export type PlacementPoint = readonly [number, number, number];
export type PlacementCopies = (x: number, y: number, z: number) => readonly PlacementPoint[];

export interface RandomPlacementSettings {
  enabled: boolean;
  kernelRadius: number;
  distance: number;
  probability: number;
  direction: OffsetDirection | null;
}

export const MAX_KERNEL_RADIUS = 32;
export const MAX_OFFSET_DISTANCE = 16;
export const DEFAULT_RANDOM_PLACEMENT: RandomPlacementSettings = {
  enabled: false, kernelRadius: 2, distance: 1, probability: 25, direction: null,
};

export function normalizeRandomPlacement(patch: Partial<RandomPlacementSettings>): RandomPlacementSettings {
  const settings = { ...DEFAULT_RANDOM_PLACEMENT, ...patch };
  const clamp = (value: number, min: number, max: number, fallback: number) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
  return {
    enabled: settings.enabled,
    kernelRadius: clamp(settings.kernelRadius, 0, MAX_KERNEL_RADIUS, DEFAULT_RANDOM_PLACEMENT.kernelRadius),
    distance: clamp(settings.distance, 0, MAX_OFFSET_DISTANCE, DEFAULT_RANDOM_PLACEMENT.distance),
    probability: clamp(settings.probability, 0, 100, DEFAULT_RANDOM_PLACEMENT.probability),
    direction: settings.direction && OFFSET_DIRECTIONS.includes(settings.direction) ? settings.direction : null,
  };
}

export function isRandomPlacementActive(settings: RandomPlacementSettings): boolean {
  return settings.enabled && settings.probability > 0 && settings.distance > 0;
}

export const placementKey = ([x, y, z]: PlacementPoint): string => `${x},${y},${z}`;

function seededRandom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const offsetsCache = new Map<string, PlacementPoint[]>();

function offsetVectors(distance: number, direction: OffsetDirection | null): PlacementPoint[] {
  const key = `${distance}:${direction}`;
  const cached = offsetsCache.get(key);
  if (cached) return cached;
  const offsets: PlacementPoint[] = [];
  if (direction) {
    const axis = OFFSET_DIRECTIONS.indexOf(direction) >> 1;
    const sign = direction[0] === '+' ? 1 : -1;
    for (let i = 1; i <= distance; i++) {
      const delta: [number, number, number] = [0, 0, 0];
      delta[axis] = sign * i;
      offsets.push(delta);
    }
  } else {
    for (let x = -distance; x <= distance; x++) {
      for (let y = -distance; y <= distance; y++) {
        for (let z = -distance; z <= distance; z++) {
          const lengthSq = x * x + y * y + z * z;
          if (lengthSq > 0 && lengthSq <= distance * distance) offsets.push([x, y, z]);
        }
      }
    }
  }
  offsetsCache.set(key, offsets);
  return offsets;
}

/** Returns successful source-to-target moves; omitted sources keep their original positions. */
export function randomPlacementMoves(
  cells: Iterable<PlacementPoint>,
  settings: RandomPlacementSettings,
  seed: number,
  canMoveTo: (point: PlacementPoint) => boolean,
  copies?: PlacementCopies,
): Map<string, PlacementPoint> {
  const moves = new Map<string, PlacementPoint>();
  if (!isRandomPlacementActive(settings)) return moves;
  const random = seededRandom(seed);
  const offsets = offsetVectors(settings.distance, settings.direction);
  const width = settings.kernelRadius * 2 + 1;
  const occupied = new Set<string>();
  const groups = new Map<string, Array<{ cell: PlacementPoint; keys: string[] }>>();
  for (const cell of cells) {
    if (occupied.has(placementKey(cell))) continue;
    const keys = (copies?.(...cell) ?? [cell]).map(placementKey);
    for (const key of keys) occupied.add(key);
    const [x, y, z] = cell;
    const bucket = placementKey([Math.floor(x / width), Math.floor(y / width), Math.floor(z / width)]);
    const group = groups.get(bucket) ?? [];
    if (!groups.has(bucket)) groups.set(bucket, group);
    group.push({ cell, keys });
  }
  for (const group of groups.values()) {
    // Stochastic rounding preserves the requested probability even in sparse kernels.
    const expected = group.length * settings.probability / 100;
    const count = Math.floor(expected) + Number(random() < expected % 1);
    for (let i = 0; i < count; i++) {
      const pick = i + Math.floor(random() * (group.length - i));
      [group[i], group[pick]] = [group[pick], group[i]];
      const { cell, keys } = group[i];
      const first = Math.floor(random() * offsets.length);
      // Bound work for dense stamps and large radii; an obstructed move stays put.
      for (let attempt = 0; attempt < Math.min(offsets.length, 24); attempt++) {
        const [dx, dy, dz] = offsets[(first + attempt) % offsets.length];
        const target: PlacementPoint = [cell[0] + dx, cell[1] + dy, cell[2] + dz];
        const targets = copies?.(...target) ?? [target];
        if (targets.length !== keys.length || targets.some((point) => occupied.has(placementKey(point)) || !canMoveTo(point))) continue;
        for (const key of keys) occupied.delete(key);
        for (const point of targets) occupied.add(placementKey(point));
        moves.set(placementKey(cell), target);
        break;
      }
    }
  }
  return moves;
}
