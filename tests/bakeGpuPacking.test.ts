import { describe, expect, it } from 'vitest';
import { emptyProject } from '../src/core/serialize';
import { bakeRaytracedSurface } from '../src/render/raytrace/bake';
import { ALIAS_BUDGET, FACE_WORDS, GpuBakeUnavailable, lookupHash, normalCode, packGpuScene, writeAliasTable } from '../src/render/raytrace/bake/gpuPacking';
import { buildRtScene } from '../src/render/raytrace/core';
import { complexBakeScene } from '../scripts/fixtures/complexBakeScene';

describe('GPU transport packing', () => {
  it('preserves every exposed face, material and voxel identity in the complex scene', () => {
    const p = complexBakeScene(), baked = bakeRaytracedSurface(p, { surfaceOnly: true, texelsPerFace: 1 });
    const packed = packGpuScene(p, baked, 1), scene = buildRtScene(p.world, p.materials);
    const f32 = new Float32Array(packed.faceData), u32 = new Uint32Array(packed.faceData);
    for (let i = 0; i < scene.voxels.length; i++) expect((packed.voxels[i >>> 2] >>> ((i & 3) * 8)) & 255).toBe(scene.voxels[i]);
    for (const f of baked.atlas.faces) {
      const cell = f.voxel.map((v, a) => v - scene.origin[a]);
      const key = (cell[0] + packed.size[0] * (cell[1] + packed.size[1] * cell[2])) * 6 + normalCode(f.normal) + 1;
      let slot = lookupHash(key) & packed.lookupMask;
      while (packed.lookup[slot * 2] && packed.lookup[slot * 2] !== key) slot = (slot + 1) & packed.lookupMask;
      expect(packed.lookup[slot * 2 + 1]).toBe(f.id);
      const o = f.id * FACE_WORDS;
      expect([...u32.slice(o + 24, o + 27)]).toEqual(cell);
      expect([...f32.slice(o, o + 3)]).toEqual(f.p.map((v, a) => v - scene.origin[a]));
      expect(f32[o + 7]).toBeCloseTo(f.appearance.roughness, 6);
      expect(f32[o + 11]).toBeCloseTo(f.appearance.metallic, 6);
      expect(f32[o + 15]).toBeCloseTo(f.appearance.subsurface, 6);
      for (let c = 0; c < 3; c++) expect(f32[o + 20 + c]).toBeCloseTo(f.appearance.emissive[c], 6);
    }
  });

  it.each([[1, 3, 9, 0, 2], [1e-9, 1, 10000], [1], [2, 2, 2]])('alias table reproduces the normalized distribution: %j', (...weights) => {
    const n = weights.length, buffer = new ArrayBuffer(n * 16), total = weights.reduce((s, w) => s + w, 0);
    writeAliasTable(weights, buffer, 0);
    const f = new Float32Array(buffer), u = new Uint32Array(buffer), actual = Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      expect(f[i * 4]).toBeGreaterThanOrEqual(0); expect(f[i * 4]).toBeLessThanOrEqual(1);
      expect(u[i * 4 + 1]).toBeLessThan(n);
      actual[i] += f[i * 4] / n; actual[u[i * 4 + 1]] += (1 - f[i * 4]) / n;
      expect(f[i * 4 + 2]).toBeCloseTo(weights[i] / total, 7);
    }
    for (let i = 0; i < n; i++) expect(actual[i]).toBeCloseTo(weights[i] / total, 7);
  });

  it('uses a bounded global proposal without dropping sources when local tables exceed budget', () => {
    const p = emptyProject();
    for (let x = 0; x < 20; x++) for (let z = 0; z < 10; z++) p.world.set(x * 2, 0, z * 2, 9);
    const baked = bakeRaytracedSurface(p, { surfaceOnly: true, texelsPerFace: 1 });
    const packed = packGpuScene(p, baked, 1);
    expect(packed.localDistributions).toBe(false); expect(packed.lightIds.length).toBe(baked.faceCount);
    expect(packed.aliases.byteLength).toBeLessThan(ALIAS_BUDGET);
    const f = new Float32Array(packed.aliases);
    for (let i = 0; i < packed.lightIds.length; i++) expect(f[i * 4 + 2]).toBeGreaterThan(0);
  });

  it('rebases negative coordinates and rejects spans beyond the GPU precision guard', () => {
    const p = emptyProject(); p.world.set(-12345, -3456, -7890, 1);
    let baked = bakeRaytracedSurface(p, { surfaceOnly: true, texelsPerFace: 1 });
    let packed = packGpuScene(p, baked, 1);
    expect([...new Uint32Array(packed.faceData).slice(24, 27)]).toEqual([1, 1, 1]);
    p.world.set(5000, -3456, -7890, 1);
    baked = bakeRaytracedSurface(p, { surfaceOnly: true, texelsPerFace: 1 });
    expect(() => packGpuScene(p, baked, 1)).toThrow(GpuBakeUnavailable);
  });
});
