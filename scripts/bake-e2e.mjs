// Built UI -> built Worker -> download -> PNG/GLB validation -> stock Three.js reload.
// Run npm run build first. Artifacts are reproducible and stay under artifacts/bake-e2e.
import assert from 'node:assert/strict';
import { createServer, preview } from 'vite';
import { chromium } from 'playwright-core';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url);
const { validateBytes } = require('gltf-validator');
const out = resolve('artifacts/bake-e2e'); mkdirSync(out, { recursive: true });
const report = { startedAt: new Date().toISOString(), source: 'production UI + bundled Worker', attempts: [], browserErrors: [], views: [] };
let app, harness, browser;
try {
  app = await preview({ preview: { host: '127.0.0.1', port: 5181, strictPort: true } });
  harness = await createServer({ server: { host: '127.0.0.1', port: 5180, strictPort: true } }); await harness.listen();
  const { complexBakeScene } = await harness.ssrLoadModule('/scripts/fixtures/complexBakeScene.ts');
  const { serializeProject } = await harness.ssrLoadModule('/src/core/serialize.ts');
  const { bakeRaytracedSurface } = await harness.ssrLoadModule('/src/render/raytrace/bake.ts');
  const { encodePng } = await harness.ssrLoadModule('/src/core/export/png.ts');
  const { dilateCharts } = await harness.ssrLoadModule('/src/render/raytrace/bake/atlas.ts');
  const project = complexBakeScene();
  const expected = bakeRaytracedSurface(project, { texelsPerFace: 4, edgeBevel: 0.25, surfaceOnly: true });
  writeFileSync(resolve(out, 'complex.pixel3d.json'), JSON.stringify(serializeProject(project), null, 2));
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1440, height: 1100 } });
  page.on('console', msg => { if (msg.type() === 'error') console.error('BROWSER', msg.text()); });
  page.on('pageerror', error => report.browserErrors.push(error.message));
  const downloads = []; page.on('download', d => downloads.push(d));
  await page.addInitScript(() => {
    window.bakeEvents = []; window.bakeWorkerUrls = []; window.heartbeat = { count: 0, maxGap: 0 };
    let last = performance.now(); setInterval(() => { const now = performance.now(); window.heartbeat.count++; window.heartbeat.maxGap = Math.max(window.heartbeat.maxGap, now - last); last = now; }, 100);
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args); window.bakeWorkerUrls.push(String(args[0]));
        this.addEventListener('message', e => {
          const m = e.data;
          if (m.type === 'result') window.bakeEvents.push({ type: 'result', ...m.result, buffer: undefined });
          else if (m.type === 'error') window.bakeEvents.push(m);
          else if (m.type === 'progress') window.lastBakeProgress = m.progress;
        });
      }
    };
  });
  await page.goto('http://127.0.0.1:5181/');
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles(resolve(out, 'complex.pixel3d.json'));
  await page.locator('.export-report').filter({ hasText: '已打开' }).waitFor();
  assert.equal(await page.getByLabel('烘焙计算设备').inputValue(), 'auto');
  // A larger cancellation-only task leaves enough time to observe a real GPU dispatch.
  await page.getByLabel('光追烘焙分辨率').selectOption('32');
  await page.getByLabel('烘焙计算设备').selectOption('webgpu');
  await page.getByLabel('锐边倒角比例').fill('25');
  const bakeButton = page.getByRole('button', { name: /GLB · 光追烘焙/ });
  await bakeButton.click();
  await page.waitForFunction(() => window.lastBakeProgress?.completed > 8 || window.bakeEvents.length > 0, null, { timeout: 120000 });
  const earlyEvents = await page.evaluate(() => window.bakeEvents);
  assert.equal(earlyEvents.length, 0, `Bake must remain active for cancellation: ${JSON.stringify(earlyEvents)}`);
  assert.equal(await page.evaluate(() => window.lastBakeProgress.backend), 'webgpu');
  await page.locator('.bake-backend').filter({ hasText: 'GPU / WebGPU' }).waitFor();
  await page.locator('.bake-progress').scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(out, 'progress.png') });
  const cancelStart = Date.now(); await page.getByRole('button', { name: '取消烘焙', exact: true }).click();
  await page.locator('.export-report').filter({ hasText: '已取消烘焙' }).waitFor();
  report.cancel = { milliseconds: Date.now() - cancelStart, downloads: downloads.length };
  assert.equal(downloads.length, 0); assert.ok(report.cancel.milliseconds < 2500);
  await page.getByLabel('光追烘焙分辨率').selectOption('4');
  await page.getByLabel('烘焙计算设备').selectOption('auto');
  await page.evaluate(() => { window.lastBakeProgress = null; });
  await bakeButton.click();
  const deadline = Date.now() + 60 * 60 * 1000;
  let handled = 0, lastLog = 0;
  while (!downloads.length) {
    if (Date.now() > deadline) throw new Error('Complex bake exceeded the explicit one-hour E2E deadline');
    const events = await page.evaluate(() => window.bakeEvents);
    while (handled < events.length) {
      const event = events[handled++]; report.attempts.push(event); console.log('BAKE_ATTEMPT', JSON.stringify(event));
      if (event.type === 'error') {
        assert.equal(event.code, 'UNCONVERGED');
        assert.ok(report.attempts.length < 5, 'Even the 1M-sample safety limit did not converge');
        await page.getByRole('button', { name: /增加采样重试/ }).click();
      }
    }
    if (Date.now() - lastLog > 15000) { console.log('PROGRESS', await page.evaluate(() => JSON.stringify(window.lastBakeProgress))); lastLog = Date.now(); }
    await new Promise(r => setTimeout(r, 1000));
  }
  const glbPath = resolve(out, 'RGB Transport Lab-baked.glb'); await downloads[0].saveAs(glbPath);
  report.attempts = await page.evaluate(() => window.bakeEvents);
  report.heartbeat = await page.evaluate(() => window.heartbeat);
  report.workerUrls = await page.evaluate(() => window.bakeWorkerUrls);
  assert.ok(report.workerUrls.every(url => /\/assets\/bake\.worker-[^/]+\.js$/.test(url)), 'Must exercise the built Worker');
  assert.ok(report.heartbeat.count > 3); assert.ok(report.heartbeat.maxGap < 2500);
  await page.locator('.export-report').scrollIntoViewIfNeeded(); await page.screenshot({ path: resolve(out, 'completed.png') });
  const bytes = readFileSync(glbPath), jsonLength = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength)), binOffset = 28 + jsonLength;
  report.validator = await validateBytes(bytes, { uri: 'RGB Transport Lab-baked.glb' });
  assert.equal(report.validator.issues.numErrors, 0); assert.equal(report.validator.issues.numWarnings, 0);
  report.sha256 = createHash('sha256').update(bytes).digest('hex'); report.bytes = bytes.length;
  report.metadata = gltf.extras.pixel3dBake;
  assert.equal(report.metadata.converged, true); assert.equal(report.metadata.pathTruncations, 0);
  assert.equal(report.metadata.backend, 'webgpu'); assert.ok(report.metadata.gpu.dispatches > 0);
  assert.ok(report.metadata.device); assert.ok(!/swiftshader|software|llvmpipe/i.test(report.metadata.device));
  assert.equal(gltf.images.length, 4); assert.equal(gltf.textures.length, 4);
  const attributes = gltf.meshes[0].primitives[0].attributes;
  for (const [semantic, array] of [['POSITION', expected.mesh.positions], ['NORMAL', expected.mesh.normals], ['TEXCOORD_0', expected.mesh.uvs], ['TANGENT', expected.tangents], ['COLOR_0', expected.mesh.colors]]) {
    const accessor = gltf.accessors[attributes[semantic]], view = gltf.bufferViews[accessor.bufferView];
    assert.equal(accessor.componentType, 5126);
    const start = binOffset + view.byteOffset + (accessor.byteOffset ?? 0);
    const actual = Array.from({ length: array.length }, (_, i) => bytes.readFloatLE(start + i * 4));
    assert.deepEqual(actual, [...array]);
  }
  const names = ['BaseColor', 'Emissive', 'MetallicRoughnessSSS', 'Normal'];
  const maps = gltf.images.map((img, i) => {
    assert.equal(img.name, `${project.name}_${names[i]}.png`); assert.equal(img.mimeType, 'image/png'); assert.equal(img.uri, undefined);
    assert.equal(gltf.textures[i].name, `${project.name}_${names[i]}`);
    const view = gltf.bufferViews[img.bufferView], png = bytes.subarray(binOffset + view.byteOffset, binOffset + view.byteOffset + view.byteLength);
    writeFileSync(resolve(out, img.name), png); return decodePng(png);
  });
  for (const m of maps) { assert.equal(m.width, expected.albedo.width); assert.equal(m.height, expected.albedo.height); }
  // Lossless PNGs retain even RGB data underneath zero alpha in the packed PBR map.
  for (const [i, key] of [[0, 'albedo'], [2, 'metallicRoughness'], [3, 'normal']]) assert.deepEqual(maps[i].rgba, expected[key].rgba);
  const padded = new Uint8Array(maps[1].rgba.length);
  for (let pixel = 0; pixel < expected.atlas.coverage.length; pixel++) {
    padded[pixel * 4 + 3] = 255;
    if (expected.atlas.coverage[pixel]) padded.set(maps[1].rgba.subarray(pixel * 4, pixel * 4 + 4), pixel * 4);
  }
  dilateCharts(expected.atlas, [padded]); assert.deepEqual(padded, maps[1].rgba);
  const material = gltf.materials[0];
  assert.equal(material.emissiveTexture.index, 1); assert.equal(material.normalTexture.index, 3);
  assert.equal(material.pbrMetallicRoughness.metallicRoughnessTexture.index, 2);
  assert.equal(material.extensions.KHR_materials_diffuse_transmission.diffuseTransmissionTexture.index, 2);
  assert.equal(material.extensions.KHR_materials_volume, undefined); assert.equal(material.occlusionTexture, undefined);
  assert.equal(gltf.samplers[0].minFilter, 9728); assert.equal(gltf.samplers[0].magFilter, 9728);
  let saturated = 0, red = 0, green = 0, blue = 0;
  for (let i = 0; i < expected.atlas.coverage.length; i++) if (expected.atlas.coverage[i]) {
    const rgb = maps[1].rgba.subarray(i * 4, i * 4 + 3); const m = Math.max(...rgb);
    if (m === 255) saturated++;
    if (m > 30 && rgb[0] > rgb[1] * 1.2 && rgb[0] > rgb[2] * 1.2) red++;
    if (m > 30 && rgb[1] > rgb[0] * 1.2 && rgb[1] > rgb[2] * 1.2) green++;
    if (m > 30 && rgb[2] > rgb[0] * 1.2 && rgb[2] > rgb[1] * 1.2) blue++;
  }
  report.colorTexels = { saturated, red, green, blue }; assert.ok(saturated > 0 && red > 8 && green > 8 && blue > 8);
  // UV continuity on shared coplanar edges and normal/tangent orientation.
  const boundaries = new Map(); let sharedEdges = 0;
  for (const f of expected.atlas.faces) for (let e = 0; e < 4; e++) {
    const a = f.vertex + e, b = f.vertex + (e + 1) % 4;
    const va = [...expected.mesh.positions.slice(a * 3, a * 3 + 3)], vb = [...expected.mesh.positions.slice(b * 3, b * 3 + 3)];
    const key = `${f.chart}|${[va.join(','), vb.join(',')].sort().join('|')}`;
    const uvs = [a, b].map((v, j) => [j ? vb.join(',') : va.join(','), ...expected.mesh.uvs.slice(v * 2, v * 2 + 2)]).sort();
    if (boundaries.has(key)) { assert.deepEqual(uvs, boundaries.get(key)); sharedEdges++; } else boundaries.set(key, uvs);
  }
  report.sharedCoplanarEdges = sharedEdges; assert.ok(sharedEdges > 100);
  // Save readable channel previews (packed alpha is DATA, not display transparency).
  for (const [channel, label] of [[1, 'Roughness'], [2, 'Metallic'], [3, 'SSS']]) {
    const rgba = new Uint8Array(maps[2].rgba.length);
    for (let p = 0; p < rgba.length; p += 4) rgba.set([maps[2].rgba[p + channel], maps[2].rgba[p + channel], maps[2].rgba[p + channel], 255], p);
    writeFileSync(resolve(out, `preview-${label}.png`), encodePng(maps[2].width, maps[2].height, rgba));
  }
  // Load the actual downloaded GLB in the unmodified Three.js GLTFLoader.
  await page.goto('http://127.0.0.1:5180/');
  for (const [view, mode, distance] of [['front', 'baked', 1], ['left', 'baked', 1], ['grazing', 'baked', 1], ['front', 'baked', 1.8], ['front', 'baseColor', 1], ['front', 'normal', 1], ['front', 'pbr', 1]]) {
    const result = await page.evaluate(async ({ view, mode, distance }) => {
      const viewer = await import('/scripts/fixtures/bakeViewer.js');
      return viewer.inspectAndRender('/artifacts/bake-e2e/RGB%20Transport%20Lab-baked.glb', view, mode, distance);
    }, { view, mode, distance });
    assert.equal(result.glError, 0); assert.ok(result.coloredPixels > 100);
    assert.ok(result.meshes.every(m => m.tangent && m.uv));
    assert.ok(result.materials.every(m => m.opaque && m.map && m.emissiveMap && m.normalMap && m.metalnessMap && m.roughnessMap));
    assert.ok(result.materials.every(m => m.diffuseTransmissionImplemented || m.preservedExtensions.KHR_materials_diffuse_transmission?.diffuseTransmissionTexture?.index === 2));
    report.views.push({ view, mode, distance, ...result });
    await page.screenshot({ path: resolve(out, `${mode}-${view}-${distance}.png`) });
  }
  assert.equal(report.browserErrors.length, 0);
  report.completedAt = new Date().toISOString(); report.passed = true;
  console.log('E2E_PASS', JSON.stringify({ bytes: report.bytes, colorTexels: report.colorTexels, heartbeat: report.heartbeat, attempts: report.attempts.length }));
} catch (error) { report.passed = false; report.error = error.stack; console.error(error); process.exitCode = 1; }
finally {
  writeFileSync(resolve(out, 'e2e-report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await harness?.close();
  await new Promise(r => app?.httpServer ? app.httpServer.close(r) : r());
}

function decodePng(bytes) {
  assert.equal(bytes[24], 8); assert.equal(bytes[25], 6); // RGBA8, native lossless encoder
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), parts = [];
  for (let p = 8; p < bytes.length;) {
    const n = bytes.readUInt32BE(p); if (bytes.toString('ascii', p + 4, p + 8) === 'IDAT') parts.push(bytes.subarray(p + 8, p + 8 + n)); p += n + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), rgba = new Uint8Array(width * height * 4), stride = width * 4 + 1;
  for (let y = 0; y < height; y++) { assert.equal(raw[y * stride], 0); rgba.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * width * 4); }
  return { width, height, rgba };
}
