import type { VoxelWorld } from '../core/voxelWorld';

/** A small, deterministic scene so the first launch is not an empty void. */
export function buildDemoScene(world: VoxelWorld): void {
  const groundSize = 13;
  for (let x = -groundSize; x <= groundSize; x++) {
    for (let z = -groundSize; z <= groundSize; z++) {
      const edge = Math.abs(x) === groundSize || Math.abs(z) === groundSize;
      world.set(x, -1, z, edge ? 1 : 2);
    }
  }

  // A low plinth with a copper core and an emissive crystal on top.
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      world.set(x, 0, z, 10);
    }
  }
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      world.set(x, 1, z, 8);
    }
  }
  for (let y = 2; y <= 4; y++) {
    world.set(0, y, 0, 9);
  }
  world.set(1, 4, 0, 9);
  world.set(-1, 3, 0, 9);

  // Four pillars of differing PBR materials.
  const pillarMaterials: Array<[number, number, number]> = [
    [-9, -9, 6],
    [9, -9, 7],
    [-9, 9, 5],
    [9, 9, 11],
  ];
  for (const [px, pz, material] of pillarMaterials) {
    for (let y = 0; y < 4; y++) {
      world.set(px, y, pz, material);
    }
    world.set(px, 4, pz, 3);
  }

  // An oak arch to make shadows and AO readable.
  for (let x = -12; x <= -6; x++) {
    world.set(x, 0, -12, 4);
    world.set(x, 1, -12, 4);
  }
  for (let y = 2; y < 6; y++) {
    world.set(-12, y, -12, 4);
    world.set(-6, y, -12, 4);
  }
  for (let x = -12; x <= -6; x++) {
    world.set(x, 6, -12, 4);
  }

  // Low foliage clumps, connected to the ground so the scene stays manifold.
  for (let i = 0; i < 16; i++) {
    const angle = i * 2.399;
    const radius = 9 + (i % 3);
    const x = Math.round(Math.cos(angle) * radius);
    const z = Math.round(Math.sin(angle) * radius);
    // Three in a line is still a small clump but cannot touch another clump
    // only along an edge, which would make the exported surface non-manifold.
    for (let ox = -1; ox <= 1; ox++) {
      if (world.get(x + ox, 0, z) === 0) world.set(x + ox, 0, z, 5);
    }
    if (world.get(x, 1, z) === 0) world.set(x, 1, z, 5);
  }
}
