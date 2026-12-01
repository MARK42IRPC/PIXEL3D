export type Vec3 = [number, number, number];

/** Inclusive voxel box in world coordinates. */
export interface Box3 {
  min: Vec3;
  max: Vec3;
}

export function normalizeBox(a: readonly number[], b: readonly number[]): Box3 {
  if (a.length !== 3 || b.length !== 3 || ![...a, ...b].every(Number.isSafeInteger)) {
    throw new Error('盒子两端需要整数坐标 [x, y, z]');
  }
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
}

/** Accepts `[x0, y0, z0, x1, y1, z1]`. */
export function boxFrom(value: readonly number[]): Box3 {
  if (value.length !== 6) throw new Error('box 需要 6 个数字：[x0, y0, z0, x1, y1, z1]');
  return normalizeBox(value.slice(0, 3), value.slice(3, 6));
}

export function boxSize(box: Box3): Vec3 {
  return [
    box.max[0] - box.min[0] + 1,
    box.max[1] - box.min[1] + 1,
    box.max[2] - box.min[2] + 1,
  ];
}

export function boxCenter(box: Box3): Vec3 {
  return [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ];
}

export function boxContains(box: Box3, x: number, y: number, z: number): boolean {
  return (
    x >= box.min[0] && x <= box.max[0]
    && y >= box.min[1] && y <= box.max[1]
    && z >= box.min[2] && z <= box.max[2]
  );
}

export function expandBox(box: Box3, amount: number): Box3 {
  return {
    min: [box.min[0] - amount, box.min[1] - amount, box.min[2] - amount],
    max: [box.max[0] + amount, box.max[1] + amount, box.max[2] + amount],
  };
}

export function unionBox(a: Box3 | null, b: Box3): Box3 {
  if (!a) return b;
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

export function intersectBox(a: Box3, b: Box3): Box3 | null {
  const min: Vec3 = [
    Math.max(a.min[0], b.min[0]),
    Math.max(a.min[1], b.min[1]),
    Math.max(a.min[2], b.min[2]),
  ];
  const max: Vec3 = [
    Math.min(a.max[0], b.max[0]),
    Math.min(a.max[1], b.max[1]),
    Math.min(a.max[2], b.max[2]),
  ];
  if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) return null;
  return { min, max };
}

export function boxVolume(box: Box3): number {
  const size = boxSize(box);
  return size[0] * size[1] * size[2];
}
