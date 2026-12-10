import { markerCellKey } from '../core/markers';
import type { VoxelBuilder, WriteRegion } from './builder';
import { unionBox, type Box3, type Vec3 } from './geometry';
import { getAgentMarkers } from './markers';

export type RotationAxis = 'x' | 'y' | 'z';
export type ArrayCollision = 'skip' | 'replace' | 'error';

type Sample = { cell: Vec3; id: number };

export function markerKeys(builder: VoxelBuilder): ReadonlySet<string> {
  const keys = new Set<string>();
  const markers = getAgentMarkers(builder.world);
  if (markers?.origin) keys.add(markerCellKey(...markers.origin));
  if (markers?.mirrorOrigin) keys.add(markerCellKey(...markers.mirrorOrigin));
  for (const { cell } of markers?.empties ?? []) keys.add(markerCellKey(...cell));
  return keys;
}

function sourceSamples(builder: VoxelBuilder, box: Box3): Map<string, Sample> {
  const samples = new Map<string, Sample>();
  for (let x = box.min[0]; x <= box.max[0]; x++) {
    for (let y = box.min[1]; y <= box.max[1]; y++) {
      for (let z = box.min[2]; z <= box.max[2]; z++) {
        const id = builder.idAt(x, y, z);
        if (id !== 0) samples.set(markerCellKey(x, y, z), { cell: [x, y, z], id });
      }
    }
  }
  return samples;
}

function rotation(axis: RotationAxis, pivot: Vec3, degrees: number): (cell: Vec3) => Vec3 {
  // Cyclic plane indices implement the right-hand rule, including +X -> -Z about +Y.
  const i = axis === 'x' ? 1 : axis === 'y' ? 2 : 0;
  const j = (i + 1) % 3;
  const quarter = degrees / 90;
  const exact = Number.isInteger(quarter) ? ((quarter % 4) + 4) % 4 : -1;
  const angle = degrees * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  // Symmetric tie-breaking in the pivot's local frame; tolerate floating-point noise at .5.
  const snap = (value: number) => Math.sign(value) * Math.floor(Math.abs(value) + 0.5 + 1e-9);
  return (cell) => {
    const a = cell[i] - pivot[i], b = cell[j] - pivot[j];
    const target: Vec3 = [...cell];
    if (exact >= 0) {
      target[i] = pivot[i] + [a, -b, -a, b][exact];
      target[j] = pivot[j] + [b, a, -b, -a][exact];
    } else {
      target[i] = pivot[i] + snap(a * cos - b * sin);
      target[j] = pivot[j] + snap(a * sin + b * cos);
    }
    return target;
  };
}

function applyWrites(builder: VoxelBuilder, writes: Iterable<Sample>, protect: boolean): WriteRegion {
  const result: WriteRegion = { placed: 0, removed: 0, box: null };
  for (const { cell, id } of writes) {
    if (!builder.setId(...cell, id, { protect })) continue;
    if (id === 0) result.removed++;
    else result.placed++;
    result.box = unionBox(result.box, { min: cell, max: cell });
  }
  return result;
}

export function rotateRegion(builder: VoxelBuilder, box: Box3, axis: RotationAxis, pivot: Vec3, turns: number, protect = true): WriteRegion {
  if (turns % 4 === 0) return { placed: 0, removed: 0, box: null };
  const transform = rotation(axis, pivot, (turns % 4) * 90);
  const source = sourceSamples(builder, box);
  const targets = new Map<string, Sample>();
  const markers = markerKeys(builder);
  for (const { cell, id } of source.values()) {
    const dest = transform(cell);
    const key = markerCellKey(...dest);
    const before = builder.idAt(...dest);
    if (markers.has(key) && (before !== id || !source.has(key))) throw new Error(`旋转目标与标记重叠：[${dest}]`);
    if (protect && before !== 0 && !source.has(key)) {
      throw new Error(`旋转目标与选区外体素重叠：[${dest}]；设 protect:false 可覆盖体素`);
    }
    targets.set(key, { cell: dest, id });
  }
  for (const [key, { cell, id }] of source) {
    const final = targets.get(key)?.id ?? 0;
    if (protect && final !== id && builder.isProtected(...cell)) {
      throw new Error(`旋转会修改保护区中的体素：[${cell}]；设 protect:false 可覆盖体素`);
    }
    if (!targets.has(key)) targets.set(key, { cell, id: 0 });
  }
  return applyWrites(builder, targets.values(), protect);
}

export function arrayRegion(
  builder: VoxelBuilder, box: Box3, axis: RotationAxis, pivot: Vec3, count: number,
  sweep = 360, collision: ArrayCollision = 'skip', protect = true,
): WriteRegion {
  const source = count > 1 ? sourceSamples(builder, box) : new Map<string, Sample>();
  const markers = markerKeys(builder);
  const targets = new Map<string, Sample>();
  const divisor = Math.abs(sweep) === 360 ? count : count - 1;
  for (let step = 1; step < count && source.size > 0; step++) {
    const transform = rotation(axis, pivot, (sweep * step) / divisor);
    for (const { cell, id } of source.values()) {
      const dest = transform(cell);
      const key = markerCellKey(...dest);
      const pending = targets.get(key);
      const before = pending?.id ?? builder.idAt(...dest);
      // Same material can coalesce (e.g. points on the axis) without a conflict.
      if (markers.has(key)) {
        if (collision === 'error') throw new Error(`径向阵列目标与标记重叠：[${dest}]`);
        continue;
      }
      if (before === id) continue;
      if (before !== 0) {
        if (collision === 'error') throw new Error(`径向阵列目标与体素重叠：[${dest}]`);
        if (collision === 'skip' || source.has(key) || (protect && !pending && builder.isProtected(...dest))) continue;
      }
      targets.set(key, { cell: dest, id });
    }
  }
  return applyWrites(builder, targets.values(), protect);
}
