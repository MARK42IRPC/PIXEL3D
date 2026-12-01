import { describe, expect, it } from 'vitest';
import { VoxelWorld } from '../src/core/voxelWorld';

describe('VoxelWorld', () => {
  it('stores negative coordinates and reads them back', () => {
    const world = new VoxelWorld();
    world.set(-1, -33, 64, 7);
    expect(world.get(-1, -33, 64)).toBe(7);
    expect(world.get(0, 0, 0)).toBe(0);
    expect(world.voxelCount).toBe(1);
  });

  it('drops empty chunks', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    expect(world.chunks.size).toBe(1);
    world.set(0, 0, 0, 0);
    expect(world.chunks.size).toBe(0);
    expect(world.isEmpty).toBe(true);
  });

  it('tracks per-material counts across edits', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    world.set(1, 0, 0, 1);
    world.set(2, 0, 0, 2);
    expect(world.materialCounts.get(1)).toBe(2);
    world.set(0, 0, 0, 2);
    expect(world.materialCounts.get(1)).toBe(1);
    expect(world.materialCounts.get(2)).toBe(2);
    world.set(1, 0, 0, 0);
    expect(world.materialCounts.get(1)).toBeUndefined();
  });

  it('reports bounds over negative space', () => {
    const world = new VoxelWorld();
    world.set(-5, -2, 3, 1);
    world.set(2, 4, 9, 1);
    const bounds = world.bounds();
    expect(bounds).toEqual({ min: [-5, -2, 3], max: [2, 4, 9] });
  });

  it('setting the same value is a no-op', () => {
    const world = new VoxelWorld();
    expect(world.set(0, 0, 0, 1)).toBe(true);
    expect(world.set(0, 0, 0, 1)).toBe(false);
    expect(world.voxelCount).toBe(1);
  });
});
