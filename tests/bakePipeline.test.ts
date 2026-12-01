import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import { emptyProject } from '../src/core/serialize';
import { bakeRaytracedSurface, encodeRadiance, BakeConvergenceError } from '../src/render/raytrace/bake';
import { exportGlb } from '../src/core/export/glb';
import { encodeBakedImages } from '../src/core/export/textureEncoding';
import { srgbToLinear } from '../src/core/color';

function json(buffer: ArrayBuffer) { return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, new DataView(buffer).getUint32(12, true))).trim()); }
function pixels(b: ReturnType<typeof bakeRaytracedSurface>, map: 'albedo' | 'emissive' | 'normal' | 'metallicRoughness') {
  return Array.from(b.atlas.coverage).flatMap((face, i) => face ? [Array.from(b[map].rgba.slice(i * 4, i * 4 + 4))] : []);
}
function decodePng(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint32(16), height = dv.getUint32(20); const parts: Uint8Array[] = [];
  for (let p = 8; p < bytes.length;) {
    const length = dv.getUint32(p), type = new TextDecoder().decode(bytes.slice(p + 4, p + 8));
    if (type === 'IDAT') parts.push(bytes.slice(p + 8, p + 8 + length)); p += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)); const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) { expect(raw[y * (width * 4 + 1)]).toBe(0); rgba.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4); }
  return rgba;
}

describe('four-map accurate bake contract', () => {
  it.each([0, 0.25, 0.5, 1, 2, 8])('clamps only final linear emission %s, without tone mapping', intensity => {
    const p = emptyProject(); p.world.set(0, 0, 0, 1);
    Object.assign(p.materials[0], { emissive: '#ffffff', emissiveIntensity: intensity });
    const b = bakeRaytracedSurface(p, { texelsPerFace: 2, surfaceOnly: true });
    expect(pixels(b, 'emissive').every(c => c[0] === encodeRadiance(intensity))).toBe(true);
    const decoded = srgbToLinear(pixels(b, 'emissive')[0][0] / 255);
    expect(Math.abs(decoded - Math.min(1, intensity))).toBeLessThan(0.005);
    if (intensity >= 1) expect(pixels(b, 'emissive')[0][0]).toBe(255);
  });
  it('preserves random voxel identity on all surface samples', () => {
    const p = emptyProject(); p.world.set(0, 0, 0, 1);
    Object.assign(p.materials[0], { emissive: '#404040', emissiveIntensity: 0.2 }); p.materials[0].randomization.emissive = 1;
    const a = bakeRaytracedSurface(p, { texelsPerFace: 4, surfaceOnly: true });
    const b = bakeRaytracedSurface(p, { texelsPerFace: 4, minSamples: 8, maxSamples: 8 });
    expect(pixels(b, 'emissive')).toEqual(pixels(a, 'emissive'));
    expect(new Set(pixels(b, 'emissive').map(c => c.join(','))).size).toBe(1);
  });
  it('creates continuous coplanar charts and cuts ninety-degree sharp edges', () => {
    const p = emptyProject(); for (let x = 0; x < 4; x++) for (let z = 0; z < 3; z++) p.world.set(x, 0, z, 1 + x % 2);
    const b = bakeRaytracedSurface(p, { texelsPerFace: 4, surfaceOnly: true });
    expect(b.atlas.charts).toHaveLength(6);
    const top = b.atlas.faces.filter(f => f.normal[1] === 1);
    expect(new Set(top.map(f => f.chart)).size).toBe(1);
    expect(top.length).toBe(12);
    const first = top.find(f => f.voxel[0] === 0 && f.voxel[2] === 0)!;
    const neighbor = top.find(f => f.voxel[0] === 1 && f.voxel[2] === 0)!;
    expect(Math.abs(neighbor.tileY - first.tileY)).toBe(4);
    expect(b.atlas.coverage.filter(v => v > 0).length).toBe(b.faceCount * 16);
  });
  it('keeps disconnected coplanar regions separate and preserves holes', () => {
    const p = emptyProject(); for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) if (x !== 1 || z !== 1) p.world.set(x, 0, z, 1);
    p.world.set(8, 0, 0, 1);
    const b = bakeRaytracedSurface(p, { texelsPerFace: 4, surfaceOnly: true });
    const top = b.atlas.faces.filter(f => f.normal[1] === 1);
    expect(new Set(top.map(f => f.chart)).size).toBe(2);
    const chart = b.atlas.charts[top.find(f => f.voxel[0] === 0)!.chart];
    expect(b.atlas.coverage[(chart.y + 4 + 6) * b.atlas.width + chart.x + 4 + 6]).toBe(0);
  });
  it('dilates a four-pixel gutter only from the owning chart', () => {
    const p = emptyProject(); p.world.set(0, 0, 0, 1); p.world.set(4, 0, 0, 2);
    p.materials[0].baseColor = '#ff0000'; p.materials[1].baseColor = '#0000ff';
    const b = bakeRaytracedSurface(p, { texelsPerFace: 2, surfaceOnly: true });
    for (const c of b.atlas.charts) {
      const f = b.atlas.faces[c.faces[0]], wanted = f.materialId === 1 ? [255, 0, 0] : [0, 0, 255];
      for (let y = c.y; y < c.y + c.height; y++) for (let x = c.x; x < c.x + c.width; x++)
        expect(Array.from(b.albedo.rgba.slice((y * b.albedo.width + x) * 4, (y * b.albedo.width + x) * 4 + 3))).toEqual(wanted);
    }
  });
  it('outputs exactly four named lossless images with correct PBR alpha and extension binding', async () => {
    const p = emptyProject('Color Lab'); p.world.set(0, 0, 0, 1);
    Object.assign(p.materials[0], { metallic: 0.6, roughness: 0.3, subsurface: 0.7 });
    const b = bakeRaytracedSurface(p, { texelsPerFace: 4, surfaceOnly: true });
    expect(pixels(b, 'metallicRoughness').every(c => c.join(',') === '0,77,153,179')).toBe(true);
    expect(pixels(b, 'normal').every(c => c.join(',') === '128,128,255,255')).toBe(true);
    const encodedImages = await encodeBakedImages(b), buffer = exportGlb(p, p.name, { baked: b, encodedImages });
    const gltf = json(buffer);
    expect(gltf.images.map((i: any) => i.name)).toEqual(['Color Lab_BaseColor.png', 'Color Lab_Emissive.png', 'Color Lab_MetallicRoughnessSSS.png', 'Color Lab_Normal.png']);
    expect(gltf.textures.map((t: any) => t.source)).toEqual([0, 1, 2, 3]);
    const material = gltf.materials[0];
    expect(material.pbrMetallicRoughness.metallicRoughnessTexture.index).toBe(2);
    expect(material.normalTexture.index).toBe(3);
    expect(material.extensions.KHR_materials_diffuse_transmission.diffuseTransmissionTexture.index).toBe(2);
    expect(material.extensions.KHR_materials_volume).toBeUndefined();
    expect(material.occlusionTexture).toBeUndefined();
    expect(gltf.samplers[0].minFilter).toBe(9728);
    expect(gltf.samplers[0].magFilter).toBe(9728);
    const binOffset = 28 + new DataView(buffer).getUint32(12, true);
    for (const [i, texture] of [b.albedo, b.emissive, b.metallicRoughness, b.normal].entries()) {
      const view = gltf.bufferViews[gltf.images[i].bufferView];
      expect(decodePng(new Uint8Array(buffer, binOffset + view.byteOffset, view.byteLength))).toEqual(texture.rgba);
    }
    expect(Array.from(b.mesh.colors).every(v => v === 1)).toBe(true);
  });
  it('keeps AO only in BaseColor and preserves normal/tangent handedness', () => {
    const p = emptyProject(); p.world.set(0, 0, 0, 1); p.world.set(1, 0, 0, 1); p.world.set(1, 1, 0, 1);
    p.materials[0].baseColor = '#808080';
    const b = bakeRaytracedSurface(p, { texelsPerFace: 8, edgeBevel: 0.25 });
    expect(pixels(b, 'albedo').some(c => c[0] < 128)).toBe(true);
    expect(pixels(b, 'emissive').every(c => c[0] + c[1] + c[2] === 0)).toBe(true);
    expect(pixels(b, 'normal').some(c => c[0] !== 128 || c[1] !== 128)).toBe(true);
    for (const f of b.atlas.faces) expect(Array.from(b.tangents.slice(f.vertex * 4, f.vertex * 4 + 4))).toEqual([...f.u, 1]);
  });
  it('never silently reduces requested resolution', () => {
    const p = emptyProject(); for (let x = 0; x < 160; x++) p.world.set(x, 0, 0, 1);
    expect(() => bakeRaytracedSurface(p, { texelsPerFace: 32, surfaceOnly: true })).toThrow(/未降低/);
  });
  it('blocks nonconverged export and emits truthful progress', () => {
    const p = emptyProject(); p.world.set(0, 0, 0, 1); p.world.set(0, 3, 0, 9);
    const progress: string[] = [];
    const options = { texelsPerFace: 1, samplesPerPoint: 1, onProgress: (p: any) => progress.push(p.phase) };
    expect(() => bakeRaytracedSurface(p, options)).toThrow(BakeConvergenceError);
    const b = bakeRaytracedSurface(p, { ...options, requireConvergence: false });
    expect(b.report.unconvergedTexels).toBeGreaterThan(0);
    expect(() => exportGlb(p, 'incomplete', { baked: b })).toThrow(/未收敛/);
    expect(progress).toContain('integrate');
  });
  it.each([0, 0.25, 0.5, 1, 2, 8])('ordinary factor GLB preserves intensity %s', intensity => {
    const p = emptyProject(); p.world.set(0, 0, 0, 1); p.materials[0].emissive = '#ffffff'; p.materials[0].emissiveIntensity = intensity;
    const m = json(exportGlb(p)).materials[0];
    expect(m.emissiveFactor[0] * (m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1)).toBe(intensity);
  });
});
