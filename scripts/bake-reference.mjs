// Cross-check actual downloaded texels with fixed-budget, independently seeded paths.
// This checks convergence/encoding, not a second physical solver. Area-light validation
// in bakeTransport.test.ts separately uses independent AABB visibility and quadrature.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, watch: null, hmr: false } });
const report = { samplesPerProbe: 131072, probes: [], description: 'Fixed-budget independent seeds, no adaptive stopping; same transport solver' };
try {
  const { complexBakeScene } = await vite.ssrLoadModule('/scripts/fixtures/complexBakeScene.ts');
  const { bakeRaytracedSurface, encodeRadiance } = await vite.ssrLoadModule('/src/render/raytrace/bake.ts');
  const { TransportScene, sampleTransport, xorshift32 } = await vite.ssrLoadModule('/src/render/raytrace/bake/transport.ts');
  const { surfaceNormal, worldNormal } = await vite.ssrLoadModule('/src/render/raytrace/bake/surface.ts');
  const { buildRtScene } = await vite.ssrLoadModule('/src/render/raytrace/core.ts');
  const p = complexBakeScene(), surface = bakeRaytracedSurface(p, { texelsPerFace: 4, edgeBevel: 0.25, surfaceOnly: true });
  const transport = new TransportScene(buildRtScene(p.world, p.materials), surface.atlas.faces);
  const probes = [
    ['floor blue', [3, 0, 1], [0, 1, 0], 1, 1],
    ['floor red', [1, 0, 3], [0, 1, 0], 2, 2],
    ['floor green', [5, 0, 4], [0, 1, 0], 2, 2],
    ['occluded floor', [2, 0, 3], [0, 1, 0], 1, 1],
    ['canopy difficult edge', [4, 4, 3], [0, -1, 0], 0, 0],
    ['baffle back', [2, 2, 2], [0, 0, 1], 2, 1],
    ['glossy metal', [1, 1, 1], [0, 1, 0], 1, 1],
    ['rough metal', [4, 1, 1], [0, 1, 0], 1, 1],
    ['SSS front', [4, 1, 3], [0, 0, -1], 1, 1],
    ['SSS back', [4, 1, 3], [0, 0, 1], 1, 1],
  ];
  for (const [name, voxel, normal, x, y] of probes) {
    const f = surface.atlas.faces.find(f => f.voxel.join() === voxel.join() && f.normal.join() === normal.join());
    assert.ok(f, `Missing ${name}`);
    const rng = xorshift32(987654 + report.probes.length * 317), mean = [0, 0, 0], m2 = [0, 0, 0], direct = [0, 0, 0], indirect = [0, 0, 0];
    let truncated = 0;
    for (let i = 0; i < report.samplesPerProbe; i++) {
      const u = (x + rng()) / 4, v = (y + rng()) / 4;
      const hit = { position: f.p.map((c, a) => c + f.u[a] * u + f.v[a] * v), normal: f.normal, voxel: f.voxel, materialId: f.materialId, t: 0 };
      const value = sampleTransport(transport, hit, worldNormal(f, surfaceNormal(p.world, f, u, v, 0.25)), f.appearance, rng);
      truncated += Number(value.truncated);
      for (let c = 0; c < 3; c++) {
        direct[c] += value.direct[c] / report.samplesPerProbe; indirect[c] += value.indirect[c] / report.samplesPerProbe;
        const total = value.direct[c] + value.indirect[c], delta = total - mean[c]; mean[c] += delta / (i + 1); m2[c] += delta * (total - mean[c]);
      }
    }
    const stderr = m2.map(v => Math.sqrt(v / (report.samplesPerProbe - 1) / report.samplesPerProbe));
    assert.equal(truncated, 0);
    report.probes.push({ name, voxel, normal, x, y, direct, indirect, emission: f.appearance.emissive, mean, stderr,
      pixel: (f.tileY + y) * surface.albedo.width + f.tileX + x });
    console.log('REFERENCE', name, mean);
  }
  // Optional comparison after E2E: references can be computed while a Worker runs.
  try {
    const bytes = readFileSync('artifacts/bake-e2e/RGB Transport Lab-baked.glb'), n = bytes.readUInt32LE(12);
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + n)), view = gltf.bufferViews[gltf.images[1].bufferView];
    report.comparedGlbSha256 = createHash('sha256').update(bytes).digest('hex');
    report.comparedBackend = gltf.extras.pixel3dBake.backend ?? 'cpu';
    const png = bytes.subarray(28 + n + view.byteOffset, 28 + n + view.byteOffset + view.byteLength), parts = [];
    for (let offset = 8; offset < png.length;) { const n = png.readUInt32BE(offset); if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') parts.push(png.subarray(offset + 8, offset + 8 + n)); offset += n + 12; }
    const raw = inflateSync(Buffer.concat(parts)), w = png.readUInt32BE(16);
    for (const probe of report.probes) {
      const offset = Math.floor(probe.pixel / w) * (w * 4 + 1) + 1 + probe.pixel % w * 4;
      probe.actualBytes = [...raw.subarray(offset, offset + 3)]; probe.expectedBytes = probe.mean.map((m, c) => encodeRadiance(m + probe.emission[c]));
      probe.toleranceBytes = probe.mean.map((m, c) => {
        const tolerance = 0.002 + 0.03 * Math.abs(m) + 5 * probe.stderr[c], total = m + probe.emission[c];
        return Math.max(encodeRadiance(total + tolerance) - encodeRadiance(total), encodeRadiance(total) - encodeRadiance(total - tolerance)) + 1;
      });
      probe.passed = probe.actualBytes.every((v, c) => Math.abs(v - probe.expectedBytes[c]) <= probe.toleranceBytes[c]);
    }
    report.comparedGlb = true; report.passed = report.probes.every(p => p.passed);
    assert.equal(report.passed, true, 'Exported texels differ from high-sample reference');
  } catch (e) { if (e.code !== 'ENOENT') throw e; report.comparedGlb = false; }
} finally {
  writeFileSync('artifacts/bake-e2e/reference-report.json', JSON.stringify(report, null, 2)); await vite.close();
}
