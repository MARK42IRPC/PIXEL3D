import { describe, expect, it } from 'vitest';
import { VoxelBuilder } from '../src/agent/builder';
import { analyzeScene, sliceMap } from '../src/agent/analyze';
import { executeBatch } from '../src/agent/ops';
import { NATURE_PALETTE } from '../src/agent/presets';
import { cameraFor } from '../src/agent/views';

describe('agent integration regressions', () => {
  it('keeps slice symbols numeric and maps every symbol to its material', () => {
    const builder = new VoxelBuilder();
    builder.registerMaterials(NATURE_PALETTE);
    builder.set(0, 0, 0, 'grass_light');
    builder.set(1, 0, 0, 'grass_mid');
    const materialName = (id: number) => builder.materialSeeds().find((material) => material.id === id)?.name ?? '#0';
    const slice = sliceMap(builder.world, 0, { min: [0, 0, 0], max: [1, 0, 0] }, materialName);
    expect(slice.rows).toEqual(['12']);
    expect(slice.legend).toEqual({ '1': 'grass_light', '2': 'grass_mid' });
  });

  it('faces hero camera at landscape center and keeps its fit inside the clipping planes', () => {
    const bounds = { min: [0, -13, 0] as [number, number, number], max: [127, 42, 127] as [number, number, number] };
    const camera = cameraFor(bounds, 'hero', { aspect: 4 / 3 });
    const center = [64, 15, 64];
    expect(camera.target[1]).toBeLessThan(center[1]);
    const expectedDir = [camera.target[0] - camera.position[0], camera.target[1] - camera.position[1], camera.target[2] - camera.position[2]];
    expect(expectedDir[0]).toBeLessThan(0);
    expect(expectedDir[1]).toBeLessThan(0);
    expect(expectedDir[2]).toBeLessThan(0);
    expect(camera.near).toBeGreaterThan(0);
    expect(camera.far).toBeGreaterThan(camera.distance);
  });

  it('rolls back invalid secondary materials before modifying the scene', () => {
    const builder = new VoxelBuilder();
    builder.registerMaterials(NATURE_PALETTE);
    const before = builder.world.voxelCount;
    const batch = executeBatch(builder, [
      { op: 'box', a: [0, 0, 0], b: [0, 0, 0], mat: 'stone' },
      { op: 'box', a: [1, 0, 0], b: [1, 0, 0], mat: 'unknown' },
    ]);
    expect(batch).toMatchObject({ ok: false, errorIndex: 1 });
    expect(builder.world.voxelCount).toBe(before);
  });
});
