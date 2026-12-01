// Real hardware GPU vs f64 CPU, independent quadrature, energy and transport gates.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
const out = 'artifacts/bake-gpu'; mkdirSync(out, { recursive: true });
const report = { startedAt: new Date().toISOString(), cases: [] };
const server = await createServer({ server: { host: '127.0.0.1', port: 5182, strictPort: true } });
await server.listen(); let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const page = await browser.newPage();
  await page.exposeFunction('recordGpuCheck', result => { report.cases.push(result); console.log('GPU_CHECK', JSON.stringify(result)); });
  await page.goto('http://127.0.0.1:5182/');
  await page.evaluate(async () => {
    const { emptyProject } = await import('/src/core/serialize.ts');
    const { bakeRaytracedSurface: cpuBake } = await import('/src/render/raytrace/bake.ts');
    const { bakeRaytracedSurfaceGpu: gpuBake } = await import('/src/render/raytrace/bake/gpu.ts');
    const { complexBakeScene } = await import('/scripts/fixtures/complexBakeScene.ts');
    const check = (v, why) => { if (!v) throw new Error(why); };
    const record = result => window.recordGpuCheck({ ...result, passed: true });
    const options = { texelsPerFace: 1, samplesPerPoint: 32768, requireConvergence: false };
    const make = (shift = [0, 0, 0]) => {
      const p = emptyProject('GPU area reference');
      Object.assign(p.materials[0], { baseColor: '#ffffff', metallic: 0, roughness: 0.7, subsurface: 0, emissive: '#000000', emissiveIntensity: 0 });
      Object.assign(p.materials[8], { baseColor: '#000000', metallic: 0, roughness: 0.7, subsurface: 0, emissive: '#ffffff', emissiveIntensity: 1 });
      p.world.set(...shift, 1); p.world.set(3 + shift[0], 5 + shift[1], shift[2], 9); return p;
    };
    const at = (b, voxel, normal) => {
      const f = b.atlas.faces.find(f => f.voxel.join() === voxel.join() && f.normal.join() === normal.join());
      check(f, 'Probe face missing'); const pixel = f.tileY * b.albedo.width + f.tileX;
      return { f, direct: [...b.linear.direct.slice(pixel * 3, pixel * 3 + 3)], indirect: [...b.linear.indirect.slice(pixel * 3, pixel * 3 + 3)],
        rgba: [...b.emissive.rgba.slice(pixel * 4, pixel * 4 + 4)] };
    };
    async function compare(name, p, extra = {}) {
      const cpu = cpuBake(p, { ...options, ...extra, seed: 417 });
      const gpu = await gpuBake(p, { ...options, ...extra, seed: 791 });
      check(gpu.report.backend === 'webgpu' && gpu.report.gpu.dispatches > 0, `${name}: actual GPU required`);
      check(gpu.report.pathTruncations === 0, `${name}: truncated paths`);
      let channels = 0, maxAbsoluteError = 0, maxToleranceFraction = 0;
      for (const f of cpu.atlas.faces) for (let y = 0; y < cpu.texelsPerFace; y++) for (let x = 0; x < cpu.texelsPerFace; x++) {
        const pixel = (f.tileY + y) * cpu.albedo.width + f.tileX + x;
        for (let c = 0; c < 3; c++) {
          const i = pixel * 3 + c, tolerance = 0.00002 + 5 * Math.hypot(cpu.linear.standardError[i], gpu.linear.standardError[i]);
          for (const term of ['direct', 'indirect']) {
            const difference = Math.abs(cpu.linear[term][i] - gpu.linear[term][i]);
            check(difference <= tolerance, `${name} ${term} face ${f.id} channel ${c}: diff ${difference} exceeds ${tolerance}`);
            maxAbsoluteError = Math.max(maxAbsoluteError, difference); maxToleranceFraction = Math.max(maxToleranceFraction, difference / tolerance); channels++;
          }
        }
      }
      for (const key of ['albedo', 'metallicRoughness', 'normal']) check(cpu[key].rgba.every((v, i) => v === gpu[key].rgba[i]), `${name}: changed ${key}`);
      await record({ name, channels, maxAbsoluteError, maxToleranceFraction, cpu: cpu.report, gpu: gpu.report }); return gpu;
    }
    // Independent receiver/light-area midpoint quadrature and slab/AABB visibility.
    // No DDA, BSDF sampling or MIS calls. White receiver has F0=.04 and no SSS.
    function areaReference(p, baked, receiver) {
      const cells = []; p.world.forEachVoxel((x, y, z) => cells.push([x, y, z]));
      const lights = baked.atlas.faces.filter(f => f.appearance.emissive[0] > 0);
      const receiverGrid = 12, lightGrid = 32; let value = 0;
      for (let sy = 0; sy < receiverGrid; sy++) for (let sx = 0; sx < receiverGrid; sx++) {
        const s = receiver.p.map((v, a) => v + receiver.u[a] * (sx + 0.5) / receiverGrid + receiver.v[a] * (sy + 0.5) / receiverGrid);
        for (const f of lights) for (let y = 0; y < lightGrid; y++) for (let x = 0; x < lightGrid; x++) {
          const target = f.p.map((v, a) => v + f.u[a] * (x + 0.5) / lightGrid + f.v[a] * (y + 0.5) / lightGrid);
          const d = target.map((v, a) => v - s[a]), r2 = d.reduce((v, c) => v + c * c, 0), r = Math.sqrt(r2);
          const ni = receiver.normal.reduce((v, c, a) => v + c * d[a] / r, 0), nl = -f.normal.reduce((v, c, a) => v + c * d[a] / r, 0);
          if (ni <= 0 || nl <= 0) continue;
          let blocked = false;
          for (const cell of cells) {
            let lo = 1e-6, hi = 1 - 1e-6;
            for (let a = 0; a < 3; a++) {
              if (d[a] === 0) { if (s[a] <= cell[a] || s[a] >= cell[a] + 1) { hi = -1; break; } }
              else { const ta = (cell[a] - s[a]) / d[a], tb = (cell[a] + 1 - s[a]) / d[a]; lo = Math.max(lo, Math.min(ta, tb)); hi = Math.min(hi, Math.max(ta, tb)); }
            }
            if (hi > lo) { blocked = true; break; }
          }
          if (!blocked) value += 0.96 ** 2 * (1 - (1 - ni) ** 5) / Math.PI * ni * nl / r2 * f.appearance.emissive[0] / (receiverGrid ** 2 * lightGrid ** 2);
        }
      }
      return value;
    }
    const p = make(), clear = await compare('area light clear', p), clearProbe = at(clear, [0, 0, 0], [0, 1, 0]);
    let expected = areaReference(p, clear, clearProbe.f);
    check(Math.abs(clearProbe.direct[0] - expected) <= 0.0001 + 0.03 * expected, 'Clear independent quadrature failed');
    await record({ name: 'independent clear quadrature', expected, actual: clearProbe.direct[0] });
    p.world.set(1, 3, 0, 1);
    const blocked = await compare('partial occlusion', p), blockedProbe = at(blocked, [0, 0, 0], [0, 1, 0]);
    expected = areaReference(p, blocked, blockedProbe.f);
    check(Math.abs(blockedProbe.direct[0] - expected) <= 0.0001 + 0.03 * expected, 'Blocked independent quadrature failed');
    check(blockedProbe.direct[0] < 0.8 * clearProbe.direct[0], 'Partial shadow missing');
    await record({ name: 'independent blocked quadrature', expected, actual: blockedProbe.direct[0] });
    await compare('negative translated coordinates', make([-12345, -3456, -7890]));
    const energyProject = make(); energyProject.materials[8].emissiveIntensity = 8;
    const high = await gpuBake(energyProject, { ...options, seed: 791 });
    const ratio = at(high, [0, 0, 0], [0, 1, 0]).direct[0] / clearProbe.direct[0];
    check(Math.abs(ratio - 8) < 0.0001, 'Source energy was clipped in transport');
    check(at(high, [3, 5, 0], [0, 1, 0]).rgba.slice(0, 3).every(v => v === 255), 'Final source emission was not clamped');
    await record({ name: 'unclamped 8x source / final clamp', ratio });
    const sss = make(); sss.world.clear(); sss.world.set(0, 0, 0, 1); sss.world.set(0, 3, 0, 9);
    const opaque = await gpuBake(sss, options);
    check(at(opaque, [0, 0, 0], [0, -1, 0]).indirect.every(v => v === 0), 'Opaque back leaked light');
    sss.materials[0].subsurface = 0.8;
    const transmitted = await compare('thin transmission enter and exit', sss);
    check(at(transmitted, [0, 0, 0], [0, -1, 0]).indirect.every(v => v > 0.001), 'SSS back transmission missing');
    const metal = make(); metal.materials[0].metallic = 1;
    const m = await gpuBake(metal, options);
    check(at(m, [0, 0, 0], [0, 1, 0]).rgba.slice(0, 3).every(v => v === 0), 'First-surface specular baked into emissive');
    const black = make(); black.materials[8].emissiveIntensity = 0;
    const noLights = await gpuBake(black, options);
    check(noLights.report.gpu.dispatches === 0 && noLights.report.converged, 'Unlit path should skip integration');
    check(noLights.emissive.rgba.every((v, i) => i % 4 === 3 || v === 0), 'Black environment added fill light');
    await record({ name: 'pure metal and unlit fast paths' });
    await compare('complex RGB / glossy and rough metal / SSS', complexBakeScene(), { samplesPerPoint: 16384 });
    // Hundreds of millions of paths cover tied edges and bevel normal f32 rounding.
    const stress = await gpuBake(complexBakeScene(), { texelsPerFace: 4, edgeBevel: 0.25, samplesPerPoint: 65536, requireConvergence: false });
    check(stress.report.pathTruncations === 0 && stress.report.converged, 'Complex bevel stress failed');
    await record({ name: 'complex bevel 232M path stress', gpu: stress.report });
  });
  assert.ok(report.cases.length >= 10); report.passed = report.cases.every(c => c.passed);
} catch (error) { report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error); }
finally {
  report.completedAt = new Date().toISOString(); writeFileSync(`${out}/numerical-report.json`, JSON.stringify(report, null, 2));
  await browser?.close(); await server.close();
}
