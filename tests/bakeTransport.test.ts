import { describe, expect, it } from 'vitest';
import { emptyProject, type ProjectData } from '../src/core/serialize';
import { meshWorld } from '../src/core/mesher';
import { buildRtScene, normalize, type Vec3 } from '../src/render/raytrace/core';
import { buildSurfaceAtlas } from '../src/render/raytrace/bake/atlas';
import { TransportScene, traceSurface, sampleTransport, xorshift32, dot, type SurfaceHit } from '../src/render/raytrace/bake/transport';
import { complexBakeScene } from '../scripts/fixtures/complexBakeScene';

function setup(p: ProjectData) {
  const atlas = buildSurfaceAtlas(meshWorld(p.world, { local: false, materials: p.materials }), p.materials, 1);
  return new TransportScene(buildRtScene(p.world, p.materials), atlas.faces);
}
const receiver: SurfaceHit = { position: [0.6, 1, 0.5], normal: [0, 1, 0], voxel: [0, 0, 0], materialId: 1, t: 0 };
function mean(t: TransportScene, surface = receiver, depth = 64, samples = 16384, seed = 1) {
  const result = { direct: [0, 0, 0], indirect: [0, 0, 0], truncated: 0 };
  const rng = xorshift32(seed);
  for (let i = 0; i < samples; i++) {
    const value = sampleTransport(t, surface, surface.normal, t.appearance(surface), rng, depth);
    for (let c = 0; c < 3; c++) { result.direct[c] += value.direct[c] / samples; result.indirect[c] += value.indirect[c] / samples; }
    result.truncated += Number(value.truncated);
  }
  return result;
}
function white(p: ProjectData) { Object.assign(p.materials[0], { baseColor: '#ffffff', metallic: 0, roughness: 1, emissive: '#000000', emissiveIntensity: 0, subsurface: 0 }); }
function source(p: ProjectData) { Object.assign(p.materials[8], { baseColor: '#000000', metallic: 0, emissive: '#ffffff', emissiveIntensity: 1 }); }

/** Independent segment/AABB visibility and midpoint area quadrature, no DDA/MIS. */
function directReference(p: ProjectData, t: TransportScene, s = receiver, grid = 64, channel = 0): number {
  const cells: Vec3[] = []; p.world.forEachVoxel((x, y, z) => cells.push([x, y, z]));
  let result = 0;
  for (const light of t.lights) for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
    const f = light.face;
    const target = f.p.map((v, a) => v + f.u[a] * (x + 0.5) / grid + f.v[a] * (y + 0.5) / grid) as Vec3;
    const d = target.map((v, a) => v - s.position[a]) as Vec3, r2 = dot(d, d), wi = normalize(d);
    const ni = dot(s.normal, wi), nl = -dot(f.normal, wi);
    if (ni <= 0 || nl <= 0) continue;
    let blocked = false;
    for (const cell of cells) {
      let lo = 1e-6, hi = 1 - 1e-6;
      for (let a = 0; a < 3; a++) {
        if (d[a] === 0) { if (s.position[a] <= cell[a] || s.position[a] >= cell[a] + 1) { hi = -1; break; } }
        else { const ta = (cell[a] - s.position[a]) / d[a], tb = (cell[a] + 1 - s.position[a]) / d[a]; lo = Math.max(lo, Math.min(ta, tb)); hi = Math.min(hi, Math.max(ta, tb)); }
      }
      if (hi > lo) { blocked = true; break; }
    }
    if (!blocked) {
      const m = t.appearance(s), f0 = 0.04 * (1 - m.metallic) + m.baseColor[channel] * m.metallic;
      const diffuse = m.baseColor[channel] * (1 - m.metallic) * (1 - f0) * (1 - (f0 + (1 - f0) * (1 - ni) ** 5)) * (1 - m.subsurface) / Math.PI;
      result += diffuse * ni * nl / r2 * f.appearance.emissive[channel] / (grid * grid);
    }
  }
  return result;
}

describe('reference light transport', () => {
  it('traces both solid entry and exit, respects finite segments and negative coordinates', () => {
    const p = emptyProject(); p.world.set(-1, 0, -1, 1); const t = setup(p);
    const entry = traceSurface(t.scene, [-0.5, 3, -0.5], [0, -1, 0])!;
    expect(entry.position).toEqual([-0.5, 1, -0.5]); expect(entry.normal).toEqual([0, 1, 0]);
    const exit = traceSurface(t.scene, [-0.5, 0.5, -0.5], [0, 1, 0])!;
    expect(exit.t).toBe(0.5); expect(exit.normal).toEqual([0, 1, 0]);
    expect(traceSurface(t.scene, [-0.5, 3, -0.5], [0, -1, 0], 1.9)).toBeNull();
  });
  it('matches independent area quadrature with and without a partially occluding voxel', () => {
    const p = emptyProject(); white(p); source(p); p.world.set(0, 0, 0, 1); p.world.set(3, 5, 0, 9);
    const clear = setup(p), expectedClear = directReference(p, clear), actualClear = mean(clear).direct[0];
    p.world.set(1, 3, 0, 1);
    const blocked = setup(p), expectedBlocked = directReference(p, blocked), actualBlocked = mean(blocked).direct[0];
    console.log('AREA_REFERENCE', { expectedClear, actualClear, expectedBlocked, actualBlocked });
    expect(Math.abs(actualClear / expectedClear - 1)).toBeLessThan(0.06);
    expect(Math.abs(actualBlocked / expectedBlocked - 1)).toBeLessThan(0.08);
    expect(actualBlocked / actualClear).toBeLessThan(0.8);
  });
  it('finds ceiling-mediated indirect light that cannot reach the receiver directly', () => {
    const p = emptyProject(); white(p); source(p); p.world.set(0, 1, 0, 9); p.world.set(2, 1, 0, 1);
    for (let x = -1; x <= 4; x++) for (let z = -2; z <= 2; z++) p.world.set(x, 4, z, 1);
    const t = setup(p), surface: SurfaceHit = { ...receiver, position: [2.5, 2, 0.5], voxel: [2, 1, 0] };
    const direct = mean(t, surface, 1, 8192), full = mean(t, surface, 64, 8192);
    expect(direct.direct[0] + direct.indirect[0]).toBe(0);
    expect(full.indirect[0]).toBeGreaterThan(0.005); expect(full.truncated).toBe(0);
  });
  it('retains true source power throughout transport, before output clipping', () => {
    const p = emptyProject(); white(p); source(p); p.world.set(0, 0, 0, 1); p.world.set(3, 5, 0, 9);
    const a = mean(setup(p), receiver, 64, 4096).direct[0]; p.materials[8].emissiveIntensity = 8;
    const b = mean(setup(p), receiver, 64, 4096).direct[0];
    expect(b / a).toBeCloseTo(8, 10);
  });
  it('transmits light through both boundaries of a thin diffuse shell only when SSS is enabled', () => {
    const p = emptyProject(); white(p); source(p); p.world.set(0, 0, 0, 1); p.world.set(0, 3, 0, 9);
    const s: SurfaceHit = { ...receiver, position: [0.5, 0, 0.5], normal: [0, -1, 0] };
    const opaque = mean(setup(p), s, 64, 8192);
    p.materials[0].subsurface = 0.8; const thin = mean(setup(p), s, 64, 16384);
    expect(opaque.direct[0] + opaque.indirect[0]).toBe(0);
    expect(thin.indirect[0]).toBeGreaterThan(0.001);
    expect(thin.truncated).toBe(0);
  });
  it('keeps view-dependent first-surface metal reflection in runtime PBR', () => {
    const p = emptyProject(); white(p); source(p); p.world.set(0, 0, 0, 1); p.world.set(0, 3, 0, 9);
    p.materials[0].metallic = 1; const result = mean(setup(p), receiver, 64, 128);
    expect(result.direct).toEqual([0, 0, 0]); expect(result.indirect).toEqual([0, 0, 0]);
  });
  it('matches independent RGB area integration in the complex multicolor fixture', () => {
    const p = complexBakeScene(), t = setup(p);
    for (const voxel of [[3, 0, 1], [1, 0, 3], [5, 0, 4]] as Vec3[]) {
      const s: SurfaceHit = { ...receiver, voxel, position: [voxel[0] + 0.5, 1, voxel[2] + 0.5] };
      const actual = mean(t, s, 64, 32768, 991);
      for (let c = 0; c < 3; c++) {
        const expected = directReference(p, t, s, 48, c);
        expect(Math.abs(actual.direct[c] - expected)).toBeLessThan(0.0003 + 0.06 * expected);
      }
      expect(actual.indirect.reduce((a, b) => a + b, 0)).toBeGreaterThan(0.001);
      expect(actual.truncated).toBe(0);
    }
  }, 30000);
});
