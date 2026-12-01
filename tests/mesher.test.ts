import { describe, expect, it } from 'vitest';
import { meshChunk, meshWorld } from '../src/core/mesher';
import { createDefaultMaterials } from '../src/core/materials';
import { VoxelWorld } from '../src/core/voxelWorld';

describe('mesher', () => {
  it('emits six quads for an isolated voxel', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    const mesh = meshChunk(world, 0, 0, 0);
    expect(mesh.positions.length / 3).toBe(24);
    expect(mesh.indices.length).toBe(36);
    expect(mesh.quadCount).toBe(6);
    expect(mesh.groups).toHaveLength(1);
  });

  it('culls shared faces between neighbours', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    world.set(1, 0, 0, 1);
    const mesh = meshChunk(world, 0, 0, 0);
    expect(mesh.quadCount).toBe(10);
  });

  it('culls faces correctly across a chunk boundary', () => {
    const world = new VoxelWorld();
    world.set(31, 0, 0, 1);
    world.set(32, 0, 0, 2);
    const left = meshChunk(world, 0, 0, 0);
    const right = meshChunk(world, 1, 0, 0);
    // Each voxel loses its touching face: 5 quads each.
    expect(left.quadCount).toBe(5);
    expect(right.quadCount).toBe(5);
    expect(left.groups.map((group) => group.material)).toEqual([1]);
    expect(right.groups.map((group) => group.material)).toEqual([2]);
  });

  it('groups faces by material', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    world.set(5, 0, 0, 2);
    const mesh = meshChunk(world, 0, 0, 0);
    expect(mesh.groups).toHaveLength(2);
    expect(mesh.groups.map((group) => group.material).sort()).toEqual([1, 2]);
    expect(mesh.groups.reduce((sum, group) => sum + group.count, 0)).toBe(mesh.indices.length);
  });

  it('emits world-space positions when local=false', () => {
    const world = new VoxelWorld();
    world.set(32, 0, 0, 1);
    const mesh = meshWorld(world, { local: false });
    let minX = Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) minX = Math.min(minX, mesh.positions[i]);
    expect(minX).toBe(32);
  });

  it('is empty for an empty world', () => {
    const mesh = meshWorld(new VoxelWorld());
    expect(mesh.quadCount).toBe(0);
    expect(mesh.groups).toHaveLength(0);
  });

  it('merges coplanar faces into rectangles without losing coverage', () => {
    const world = new VoxelWorld();
    for (let x = 0; x < 2; x++) {
      for (let y = 0; y < 2; y++) world.set(x, y, 0, 1);
    }
    const mesh = meshWorld(world, { local: false, ao: false, mergeCoplanar: true });
    expect(mesh.quadCount).toBe(6);
    expect(mesh.positions.length / 3).toBe(24);
    expect(mesh.indices.length).toBe(36);
    for (const index of mesh.indices) {
      expect(index).toBeLessThan(mesh.positions.length / 3);
    }

    const top: Array<[number, number, number]> = [];
    for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
      if (mesh.normals[vertex * 3 + 1] === 1) {
        top.push([
          mesh.positions[vertex * 3],
          mesh.positions[vertex * 3 + 1],
          mesh.positions[vertex * 3 + 2],
        ]);
      }
    }
    expect(top).toHaveLength(4);
    expect(top.every(([, y]) => y === 2)).toBe(true);
    expect(Math.min(...top.map(([x]) => x))).toBe(0);
    expect(Math.max(...top.map(([x]) => x))).toBe(2);
    expect(Math.min(...top.map(([, , z]) => z))).toBe(0);
    expect(Math.max(...top.map(([, , z]) => z))).toBe(1);
  });

  it('keeps a single voxel at six quads when topology merging is enabled', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    const mesh = meshWorld(world, { local: false, ao: false, mergeCoplanar: true });
    expect(mesh.quadCount).toBe(6);
  });

  it('does not merge across material boundaries', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    world.set(1, 0, 0, 2);
    const mesh = meshWorld(world, { local: false, ao: false, mergeCoplanar: true });
    expect(mesh.quadCount).toBe(10);
    expect(mesh.groups).toHaveLength(2);
  });

  it('emits per-voxel material attributes for placement randomization', () => {
    const world = new VoxelWorld();
    world.set(0, 0, 0, 1);
    world.set(4, 0, 0, 1);
    const materials = createDefaultMaterials();
    materials[0].baseColor = '#808080';
    materials[0].randomization = {
      hue: 1,
      saturation: 1,
      value: 1,
      metallic: 1,
      roughness: 1,
      emissive: 1,
      subsurface: 0,
    };
    const mesh = meshChunk(world, 0, 0, 0, { materials });
    const colors = new Set<string>();
    for (let i = 0; i < mesh.indices.length; i += 6) {
      const vertex = mesh.indices[i];
      colors.add([
        mesh.albedos[vertex * 3],
        mesh.albedos[vertex * 3 + 1],
        mesh.albedos[vertex * 3 + 2],
      ].map((value) => value.toFixed(4)).join(','));
    }
    expect(colors.size).toBeGreaterThan(1);
    expect(mesh.metalness.length).toBe(mesh.positions.length / 3);
    expect(mesh.roughness.length).toBe(mesh.positions.length / 3);
    expect(mesh.emissive.length).toBe(mesh.positions.length);
  });
});
