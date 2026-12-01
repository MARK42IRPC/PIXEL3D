// Diagnostic only: deliberately retains incomplete buffers for convergence analysis.
import { createServer } from 'vite';
import { mkdirSync, writeFileSync } from 'node:fs';
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, watch: null, hmr: false } });
try {
  const { complexBakeScene } = await vite.ssrLoadModule('/scripts/fixtures/complexBakeScene.ts');
  const { bakeRaytracedSurface } = await vite.ssrLoadModule('/src/render/raytrace/bake.ts');
  const { serializeProject } = await vite.ssrLoadModule('/src/core/serialize.ts');
  const project = complexBakeScene();
  mkdirSync('artifacts/bake-e2e', { recursive: true });
  writeFileSync('artifacts/bake-e2e/complex.pixel3d.json', JSON.stringify(serializeProject(project)));
  let last = 0;
  const baked = bakeRaytracedSurface(project, {
    texelsPerFace: 4, edgeBevel: 0.25, maxSamples: Number(process.argv[2] ?? 16384), requireConvergence: false,
    onProgress(p) { if (p.elapsedMs - last > 10000) { console.log(JSON.stringify(p)); last = p.elapsedMs; } },
  });
  const difficult = [];
  for (const f of baked.atlas.faces) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const pixel = (f.tileY + y) * baked.albedo.width + f.tileX + x;
    const error = [...baked.linear.standardError.slice(pixel * 3, pixel * 3 + 3)];
    const mean = [0, 1, 2].map(c => baked.linear.direct[pixel * 3 + c] + baked.linear.indirect[pixel * 3 + c]);
    const ratio = Math.max(...error.map((e, c) => 2.576 * e / (0.002 + 0.03 * Math.abs(mean[c]))));
    difficult.push({ voxel: f.voxel, normal: f.normal, x, y, samples: baked.linear.sampleCount[pixel], mean, error, ratio });
  }
  difficult.sort((a, b) => b.ratio - a.ratio);
  const result = { report: baked.report, mostDifficult: difficult.slice(0, 40) };
  writeFileSync('artifacts/bake-e2e/preflight.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(baked.report));
} finally { await vite.close(); }
