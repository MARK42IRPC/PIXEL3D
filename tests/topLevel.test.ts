import { describe, expect, it } from 'vitest';
import { buildBrickGrid, traceBricks } from '../src/render/raytrace/topLevel';
import { VoxelWorld } from '../src/core/voxelWorld';

describe('brick grid', () => {
  it('marks only the bricks that contain voxels', () => {
    const world = new VoxelWorld();
    world.set(4, 0, 0, 1);
    world.set(40, 0, 0, 1);
    const grid = buildBrickGrid(world, [0, 0, 0], [64, 16, 16]);
    expect(grid.bricks[0]).toBe(1);
    expect(grid.bricks[1]).toBe(0);
    expect(grid.bricks[5]).toBe(1);
  });

  it('jumps over empty bricks to the first solid brick', () => {
    const world = new VoxelWorld();
    world.set(4, 0, 0, 1);
    world.set(40, 0, 0, 1);
    const grid = buildBrickGrid(world, [0, 0, 0], [64, 16, 16]);
    const hit = traceBricks(grid, [1.5, 0.5, 0.5], [1, 0, 0]);
    expect(hit).not.toBeNull();
    expect(hit!.min[0]).toBe(0);
    expect(hit!.normal).toEqual([-1, 0, 0]);
  });

  it('misses when the ray travels through empty space', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    const grid = buildBrickGrid(world, [-8, -8, -8], [64, 16, 16]);
    expect(traceBricks(grid, [-6, 8, -4], [1, 0, 0])).toBeNull();
  });
});
