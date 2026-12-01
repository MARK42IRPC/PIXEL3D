export const CHUNK_SIZE = 32;
export const CHUNK_VOLUME = CHUNK_SIZE * CHUNK_SIZE * CHUNK_SIZE;
export const AIR = 0;
export const MAX_MATERIALS = 255;
export const DEFAULT_WORLD_ORIGIN: readonly [number, number, number] = [-64, -64, -64];
export const DEFAULT_WORLD_SIZE = 128;

export function chunkKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

export function floorDiv(value: number, divisor: number): number {
  return Math.floor(value / divisor);
}

export function mod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

export function chunkCoord(value: number): number {
  return floorDiv(value, CHUNK_SIZE);
}

export function localCoord(value: number): number {
  return mod(value, CHUNK_SIZE);
}

export function voxelIndex(x: number, y: number, z: number): number {
  return x + CHUNK_SIZE * (y + CHUNK_SIZE * z);
}
