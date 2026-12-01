import { describe, expect, it } from 'vitest';
import {
  emptyProject,
  parseProject,
  serializeProject,
  type ProjectData,
} from '../src/core/serialize';
import { VoxelWorld } from '../src/core/voxelWorld';

function sample(): ProjectData {
  const project = emptyProject('sample');
  project.world.set(0, 0, 0, 1);
  project.world.set(-33, 4, 70, 6);
  project.materials[0].baseColor = '#123456';
  project.hotbar.slots[2] = 6;
  project.hotbar.active = 4;
  return project;
}

describe('project serialization', () => {
  it('preserves recorded PNG order and accepts projects without a timelapse', () => {
    const project = sample();
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xsp8AAAAASUVORK5CYII=';
    const legacy = serializeProject(project);
    project.timelapse = [{ caption: '手动 · 放置', png }, { caption: 'AI · box', png }];
    expect(parseProject(legacy).timelapse).toBeUndefined();
    expect(parseProject(serializeProject(project)).timelapse).toEqual(project.timelapse);
    expect(() => parseProject({ ...legacy, timelapse: [{ caption: 'bad', png: 'https://localhost/a.png' }] }))
      .toThrow('延时摄影第 1 帧无效');
  });

  it('round-trips voxels, materials and hotbar', () => {
    const original = sample();
    const file = serializeProject(original);
    const parsed = parseProject(JSON.parse(JSON.stringify(file)));
    expect(parsed.name).toBe('sample');
    expect(parsed.world.get(0, 0, 0)).toBe(1);
    expect(parsed.world.get(-33, 4, 70)).toBe(6);
    expect(parsed.world.voxelCount).toBe(2);
    expect(parsed.materials[0].baseColor).toBe('#123456');
    expect(parsed.hotbar.slots[2]).toBe(6);
    expect(parsed.hotbar.active).toBe(4);
  });

  it('round-trips placement randomization and fills defaults for old files', () => {
    const original = sample();
    original.materials[0].randomization = {
      hue: 0.2,
      saturation: 0.4,
      value: 0.6,
      metallic: 0.8,
      roughness: 1,
      emissive: 0.35,
      subsurface: 0,
    };
    const parsed = parseProject(serializeProject(original));
    expect(parsed.materials[0].randomization).toEqual(original.materials[0].randomization);

    const oldFile = serializeProject(sample());
    delete (oldFile.materials[0] as Partial<typeof oldFile.materials[number]>).randomization;
    const migrated = parseProject(oldFile);
    expect(migrated.materials[0].randomization).toEqual({
      hue: 0,
      saturation: 0,
      value: 0,
      metallic: 0,
      roughness: 0,
      emissive: 0,
      subsurface: 0,
    });
  });

  it('rejects foreign files and future versions', () => {
    expect(() => parseProject({ format: 'other', version: 1 })).toThrow();
    const file = serializeProject(sample());
    expect(() => parseProject({ ...file, version: 99 })).toThrow(/版本/);
  });

  it('sanitizes out-of-range values', () => {
    const file = serializeProject(sample());
    file.materials[0].metallic = 7 as number;
    file.materials[0].baseColor = 'nope';
    file.hotbar.slots[0] = 200;
    file.settings.voxelSizeMm = -3;
    const parsed = parseProject(file);
    expect(parsed.materials[0].metallic).toBe(1);
    expect(parsed.materials[0].baseColor).toBe('#888888');
    expect(parsed.hotbar.slots[0]).toBe(0);
    expect(parsed.settings.voxelSizeMm).toBe(1);
  });

  it('rejects corrupt chunk payloads', () => {
    const file = serializeProject(sample());
    file.chunks[0].data = 'AAAA';
    expect(() => parseProject(file)).toThrow(/长度/);
  });

  it('rejects voxels that reference a missing material', () => {
    const file = serializeProject(sample());
    file.materials = file.materials.filter((material) => material.id !== 6);
    expect(() => parseProject(file)).toThrow(/不存在的材质/);
  });

  it('handles an empty world', () => {
    const parsed = parseProject(serializeProject(emptyProject('empty')));
    expect(parsed.world.chunks.size).toBe(0);
    expect(parsed.materials.length).toBeGreaterThan(0);
  });

  it('does not share the world instance', () => {
    const original = sample();
    const parsed = parseProject(serializeProject(original));
    parsed.world.set(9, 9, 9, 2);
    expect(original.world.get(9, 9, 9)).toBe(0);
    expect(parsed.world).not.toBe(original.world);
    expect(parsed.world).toBeInstanceOf(VoxelWorld);
  });
});
