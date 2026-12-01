import {
  AIR,
  CHUNK_SIZE,
  CHUNK_VOLUME,
  chunkCoord,
  chunkKey,
  localCoord,
  voxelIndex,
} from './constants';

export interface Chunk {
  cx: number;
  cy: number;
  cz: number;
  material: Uint8Array;
  count: number;
}

export interface VoxelBounds {
  min: [number, number, number];
  max: [number, number, number];
}

export class VoxelWorld {
  readonly chunks = new Map<string, Chunk>();
  readonly materialCounts = new Map<number, number>();

  getChunk(cx: number, cy: number, cz: number): Chunk | undefined {
    return this.chunks.get(chunkKey(cx, cy, cz));
  }

  private ensureChunk(cx: number, cy: number, cz: number): Chunk {
    const key = chunkKey(cx, cy, cz);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = { cx, cy, cz, material: new Uint8Array(CHUNK_VOLUME), count: 0 };
      this.chunks.set(key, chunk);
    }
    return chunk;
  }

  get(x: number, y: number, z: number): number {
    const chunk = this.getChunk(chunkCoord(x), chunkCoord(y), chunkCoord(z));
    if (!chunk) return AIR;
    return chunk.material[voxelIndex(localCoord(x), localCoord(y), localCoord(z))];
  }

  set(x: number, y: number, z: number, material: number): boolean {
    const previous = this.get(x, y, z);
    if (previous === material) return false;
    const chunk = this.ensureChunk(chunkCoord(x), chunkCoord(y), chunkCoord(z));
    const index = voxelIndex(localCoord(x), localCoord(y), localCoord(z));
    chunk.material[index] = material;
    if (previous !== AIR) this.decrementCount(previous, 1);
    if (material !== AIR) this.incrementCount(material, 1);
    chunk.count += (material !== AIR ? 1 : 0) - (previous !== AIR ? 1 : 0);
    if (chunk.count === 0) {
      this.chunks.delete(chunkKey(chunk.cx, chunk.cy, chunk.cz));
    }
    return true;
  }

  private incrementCount(material: number, amount: number): void {
    this.materialCounts.set(material, (this.materialCounts.get(material) ?? 0) + amount);
  }

  private decrementCount(material: number, amount: number): void {
    const next = (this.materialCounts.get(material) ?? 0) - amount;
    if (next <= 0) this.materialCounts.delete(material);
    else this.materialCounts.set(material, next);
  }

  clear(): void {
    this.chunks.clear();
    this.materialCounts.clear();
  }

  get voxelCount(): number {
    let total = 0;
    for (const chunk of this.chunks.values()) total += chunk.count;
    return total;
  }

  get isEmpty(): boolean {
    return this.chunks.size === 0;
  }

  forEachVoxel(callback: (x: number, y: number, z: number, material: number) => void): void {
    for (const chunk of this.chunks.values()) {
      const baseX = chunk.cx * CHUNK_SIZE;
      const baseY = chunk.cy * CHUNK_SIZE;
      const baseZ = chunk.cz * CHUNK_SIZE;
      for (let z = 0; z < CHUNK_SIZE; z++) {
        for (let y = 0; y < CHUNK_SIZE; y++) {
          const row = CHUNK_SIZE * (y + CHUNK_SIZE * z);
          for (let x = 0; x < CHUNK_SIZE; x++) {
            const material = chunk.material[row + x];
            if (material !== AIR) callback(baseX + x, baseY + y, baseZ + z, material);
          }
        }
      }
    }
  }

  bounds(): VoxelBounds | null {
    if (this.isEmpty) return null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    this.forEachVoxel((x, y, z) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    });
    return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
  }
}
