/**
 * The editor's build plane. Voxel cells occupy [x, x+1], so the top face of
 * the hidden y=-1 layer is y=0; a block placed on this plane lands in cell y=0.
 */
export const GROUND_Y = 0;
export const GROUND_EXTENT = 120;

export interface GroundHit {
  /** Cell below the plane, matching the normal voxel hit convention. */
  x: number;
  y: number;
  z: number;
  distance: number;
}

export function pickGroundPlane(
  origin: [number, number, number],
  direction: [number, number, number],
  maxDistance = 200,
): GroundHit | null {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = direction;
  if (dy >= -1e-6) return null;

  const distance = (GROUND_Y - oy) / dy;
  if (!Number.isFinite(distance) || distance <= 0 || distance > maxDistance) return null;

  const px = ox + dx * distance;
  const pz = oz + dz * distance;
  const x = Math.floor(px);
  const z = Math.floor(pz);
  if (Math.abs(x) > GROUND_EXTENT || Math.abs(z) > GROUND_EXTENT) return null;
  return { x, y: Math.floor(GROUND_Y) - 1, z, distance };
}
