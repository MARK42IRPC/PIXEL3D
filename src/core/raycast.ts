export interface RayHit {
  x: number;
  y: number;
  z: number;
  material: number;
  normal: [number, number, number];
  distance: number;
}

export interface Ray {
  origin: [number, number, number];
  direction: [number, number, number];
}

type VoxelSampler = (x: number, y: number, z: number) => number;

/**
 * Amanatides & Woo voxel traversal. `origin` and `direction` are in voxel
 * units; direction does not need to be normalized. Returns the first solid
 * voxel and the face normal pointing back toward the ray origin.
 */
export function raycastVoxels(
  ray: Ray,
  sample: VoxelSampler,
  maxDistance = 256,
): RayHit | null {
  const [ox, oy, oz] = ray.origin;
  const [dx, dy, dz] = ray.direction;
  const length = Math.hypot(dx, dy, dz);
  if (length === 0) return null;

  const nx = dx / length;
  const ny = dy / length;
  const nz = dz / length;

  let x = Math.floor(ox);
  let y = Math.floor(oy);
  let z = Math.floor(oz);

  const stepX = nx > 0 ? 1 : nx < 0 ? -1 : 0;
  const stepY = ny > 0 ? 1 : ny < 0 ? -1 : 0;
  const stepZ = nz > 0 ? 1 : nz < 0 ? -1 : 0;

  const tDeltaX = stepX === 0 ? Infinity : Math.abs(1 / nx);
  const tDeltaY = stepY === 0 ? Infinity : Math.abs(1 / ny);
  const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(1 / nz);

  let tMaxX = stepX === 0 ? Infinity : boundaryDistance(ox, x, nx);
  let tMaxY = stepY === 0 ? Infinity : boundaryDistance(oy, y, ny);
  let tMaxZ = stepZ === 0 ? Infinity : boundaryDistance(oz, z, nz);

  let distance = 0;
  let normal: [number, number, number] = [0, 0, 0];

  while (distance <= maxDistance) {
    const material = sample(x, y, z);
    if (material !== 0) {
      return { x, y, z, material, normal, distance };
    }
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX;
      distance = tMaxX;
      tMaxX += tDeltaX;
      normal = [-stepX, 0, 0];
    } else if (tMaxY < tMaxZ) {
      y += stepY;
      distance = tMaxY;
      tMaxY += tDeltaY;
      normal = [0, -stepY, 0];
    } else {
      z += stepZ;
      distance = tMaxZ;
      tMaxZ += tDeltaZ;
      normal = [0, 0, -stepZ];
    }
  }
  return null;
}

function boundaryDistance(origin: number, cell: number, direction: number): number {
  const boundary = direction > 0 ? cell + 1 : cell;
  return (boundary - origin) / direction;
}
