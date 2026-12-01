import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { exportGlb } from '../src/core/export/glb';
import { emptyProject } from '../src/core/serialize';
import { bakeRaytracedSurface } from '../src/render/raytrace/bake';

const require = createRequire(import.meta.url);
const { validateBytes } = require('gltf-validator') as {
  validateBytes(data: Uint8Array, options?: Record<string, unknown>): Promise<{
    issues: { numErrors: number; numWarnings: number };
  }>;
};

describe('baked GLB export', () => {
  it('passes the Khronos validator after regular GLB topology merging', async () => {
    const project = emptyProject('topology');
    for (let x = 0; x < 4; x++) {
      for (let z = 0; z < 4; z++) project.world.set(x, 0, z, 1);
    }
    project.world.set(1, 1, 1, 3);
    const buffer = exportGlb(project, 'topology');
    const report = await validateBytes(new Uint8Array(buffer), { uri: 'topology.glb' });
    expect(report.issues.numErrors).toBe(0);
    expect(report.issues.numWarnings).toBe(0);
  });

  it('passes the Khronos validator with split baseColor, emissive and normal maps', async () => {
    const project = emptyProject('bake');
    for (let x = 0; x < 3; x++) {
      for (let y = 0; y < 2; y++) project.world.set(x, y, 0, 1 + (x % 2));
    }
    const baked = bakeRaytracedSurface(project, {
      texelsPerFace: 4,
      sampleGrid: 2,
      samplesPerPoint: 8,
      edgeBevel: 0.25,
    });
    const buffer = exportGlb(project, 'bake', { baked });
    const report = await validateBytes(new Uint8Array(buffer), { uri: 'bake.glb' });
    expect(report.issues.numErrors).toBe(0);
    expect(report.issues.numWarnings).toBe(0);
  });

  it('passes the validator with thin diffuse transmission in packed PBR alpha', async () => {
    const project = emptyProject('sss');
    for (let x = 0; x < 3; x++) {
      for (let y = 0; y < 2; y++) project.world.set(x, y, 0, 1);
    }
    project.materials[0].subsurface = 0.7;
    const baked = bakeRaytracedSurface(project, {
      texelsPerFace: 4,
      sampleGrid: 2,
      samplesPerPoint: 8,
      edgeBevel: 0.25,
    });
    const buffer = exportGlb(project, 'sss', { baked });
    const report = await validateBytes(new Uint8Array(buffer), { uri: 'sss.glb' });
    expect(report.issues.numErrors).toBe(0);
    expect(report.issues.numWarnings).toBe(0);
  });

  it('passes the validator with placement-randomized material atlases', async () => {
    const project = emptyProject('random-bake');
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 3; y++) project.world.set(x, y, 0, 1);
    }
    project.materials[0].baseColor = '#808080';
    project.materials[0].randomization = {
      hue: 1,
      saturation: 1,
      value: 1,
      metallic: 1,
      roughness: 1,
      emissive: 0,
      subsurface: 0,
    };
    const baked = bakeRaytracedSurface(project, {
      texelsPerFace: 8,
      sampleGrid: 2,
      samplesPerPoint: 8,
      edgeBevel: 0.25,
    });
    const buffer = exportGlb(project, 'random-bake', { baked });
    const report = await validateBytes(new Uint8Array(buffer), { uri: 'random-bake.glb' });
    expect(report.issues.numErrors).toBe(0);
    expect(report.issues.numWarnings).toBe(0);
  });
});
