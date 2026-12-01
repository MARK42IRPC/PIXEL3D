import { describe, expect, it } from 'vitest';
import { exportGlb } from '../src/core/export/glb';
import { exportStl } from '../src/core/export/stl';
import { emptyProject } from '../src/core/serialize';
import { BAKED_THICKNESS_DEPTH, bakeRaytracedSurface, wallThickness } from '../src/render/raytrace/bake';
import { toneMap } from '../src/render/raytrace/core';
import { meshWorld } from '../src/core/mesher';

function glbJson(buffer: ArrayBuffer): Record<string, unknown> {
  const view = new DataView(buffer);
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(buffer.byteLength);
  const jsonLength = view.getUint32(12, true);
  const jsonBytes = new Uint8Array(buffer, 20, jsonLength);
  return JSON.parse(new TextDecoder().decode(jsonBytes).trim());
}

function uniqueRgb(rgba: Uint8Array): Set<string> {
  const colors = new Set<string>();
  for (let i = 0; i < rgba.length; i += 4) {
    colors.add(`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`);
  }
  return colors;
}

function triangleCount(json: Record<string, unknown>): number {
  const accessors = json.accessors as Array<{ count: number }>;
  const primitives = (json.meshes as Array<{
    primitives: Array<{ indices: number }>;
  }>)[0].primitives;
  return primitives.reduce(
    (total, primitive) => total + accessors[primitive.indices].count / 3,
    0,
  );
}

describe('exporters', () => {
  it('refuses to export an empty scene', () => {
    expect(() => exportGlb(emptyProject())).toThrow(/还没有体素/);
    expect(() => exportStl(emptyProject())).toThrow(/还没有体素/);
  });

  it('writes a valid GLB header, JSON chunk and PBR factors', () => {
    const project = emptyProject('probe');
    project.world.set(0, 0, 0, 1);
    project.world.set(1, 0, 0, 6);
    project.materials[0].baseColor = '#804020';
    project.materials[0].metallic = 0.25;
    project.materials[0].roughness = 0.4;
    project.materials[5].emissiveIntensity = 3;

    const buffer = exportGlb(project, 'probe');
    const json = glbJson(buffer);
    const primitives = (json.meshes as Array<{ primitives: unknown[] }>)[0].primitives;
    expect(primitives).toHaveLength(2);
    expect((json.materials as unknown[]).length).toBe(2);
    expect(json.extensionsUsed).toEqual(['KHR_materials_emissive_strength']);

    const material = (json.materials as Array<Record<string, any>>)[0];
    expect(material.pbrMetallicRoughness.metallicFactor).toBeCloseTo(0.25, 6);
    expect(material.pbrMetallicRoughness.roughnessFactor).toBeCloseTo(0.4, 6);
    // #804020 in linear light, alpha last.
    expect(material.pbrMetallicRoughness.baseColorFactor[0]).toBeCloseTo(0.2158, 3);
    expect(material.pbrMetallicRoughness.baseColorFactor[3]).toBe(1);

    const binLength = new DataView(buffer).getUint32(20 + new DataView(buffer).getUint32(12, true), true);
    expect(20 + new DataView(buffer).getUint32(12, true) + 8 + binLength).toBe(buffer.byteLength);
  });

  it('writes a binary STL with the expected triangle count and Z-up bounds', () => {
    const project = emptyProject();
    for (let x = 0; x < 2; x++) {
      for (let y = 0; y < 3; y++) {
        for (let z = 0; z < 4; z++) project.world.set(x, y, z, 1);
      }
    }
    const { buffer, stats } = exportStl(project, { mmPerVoxel: 2 });
    const view = new DataView(buffer);
    expect(view.getUint32(80, true)).toBe(stats.triangles);
    expect(buffer.byteLength).toBe(84 + stats.triangles * 50);
    expect(stats.sizeMm).toEqual([4, 6, 8]);

    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 84; i < buffer.byteLength; i += 50) {
      for (let corner = 0; corner < 3; corner++) {
        const z = view.getFloat32(i + 12 + corner * 12 + 8, true);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
    }
    expect(minZ).toBeCloseTo(0, 5);
    expect(maxZ).toBeCloseTo(6, 5);
  });

  it('merges coplanar voxel faces in a regular GLB export', () => {
    const project = emptyProject('topology');
    for (let x = 0; x < 8; x++) {
      for (let z = 0; z < 8; z++) project.world.set(x, 0, z, 1);
    }
    const unmerged = meshWorld(project.world, {
      local: false,
      uvScale: 1,
      ao: true,
      materials: project.materials,
    });
    const json = glbJson(exportGlb(project, 'topology'));
    const optimizedTriangles = triangleCount(json);
    expect(optimizedTriangles).toBeLessThan(unmerged.indices.length / 3);
    expect(optimizedTriangles).toBeLessThanOrEqual(unmerged.indices.length / 3 * 0.5);
    expect((json.meshes as Array<{ primitives: unknown[] }>)[0].primitives).toHaveLength(1);
  });

});
