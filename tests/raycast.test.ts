import { describe, expect, it } from 'vitest';
import { raycastVoxels } from '../src/core/raycast';
import { VoxelWorld } from '../src/core/voxelWorld';

describe('raycastVoxels', () => {
  it('hits the first solid voxel from +X and reports the entry normal', () => {
    const world = new VoxelWorld();
    world.set(5, 0, 0, 3);
    const hit = raycastVoxels(
      { origin: [-2, 0.5, 0.5], direction: [1, 0, 0] },
      (x, y, z) => world.get(x, y, z),
    );
    expect(hit).not.toBeNull();
    expect([hit!.x, hit!.y, hit!.z]).toEqual([5, 0, 0]);
    expect(hit!.material).toBe(3);
    expect(hit!.normal).toEqual([-1, 0, 0]);
    expect(hit!.distance).toBeCloseTo(7, 5);
  });

  it('works with negative coordinates below zero', () => {
    const world = new VoxelWorld();
    world.set(-3, -7, -9, 2);
    const hit = raycastVoxels(
      { origin: [-2.5, -5.5, -8.5], direction: [0, -1, 0] },
      (x, y, z) => world.get(x, y, z),
    );
    expect(hit).not.toBeNull();
    expect([hit!.x, hit!.y, hit!.z]).toEqual([-3, -7, -9]);
    expect(hit!.normal).toEqual([0, 1, 0]);
  });

  it('crosses chunk boundaries and ignores empty chunks', () => {
    const world = new VoxelWorld();
    world.set(63, 0, 0, 1);
    const hit = raycastVoxels(
      { origin: [-40.25, 0.5, 0.5], direction: [1, 0, 0] },
      (x, y, z) => world.get(x, y, z),
    );
    expect(hit).not.toBeNull();
    expect(hit!.x).toBe(63);
  });

  it('returns null when the ray misses everything', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    const hit = raycastVoxels(
      { origin: [0, 10, 0], direction: [0, 1, 0] },
      (x, y, z) => world.get(x, y, z),
      32,
    );
    expect(hit).toBeNull();
  });

  it('does not normalize away direction magnitude for distance', () => {
    const world = new VoxelWorld();
    world.set(3, 0, 0, 1);
    const hit = raycastVoxels(
      { origin: [0.5, 0.5, 0.5], direction: [6, 0, 0] },
      (x, y, z) => world.get(x, y, z),
    );
    expect(hit!.distance).toBeCloseTo(2.5, 5);
  });
});
