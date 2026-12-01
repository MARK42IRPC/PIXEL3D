// Production UI -> bundled bake Worker / ordinary GLB -> actual download and image decode.
import assert from 'node:assert/strict';
import { createServer, preview } from 'vite';
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const { validateBytes } = createRequire(import.meta.url)('gltf-validator');
const out = resolve('artifacts/texture-compression'); mkdirSync(out, { recursive: true });
const report = { startedAt: new Date().toISOString(), cases: [], pageErrors: [] };
let app, harness, browser;
try {
  app = await preview({ preview: { host: '127.0.0.1', port: 5183, strictPort: true } });
  harness = await createServer({ server: { host: '127.0.0.1', port: 5184, strictPort: true } }); await harness.listen();
  const { complexBakeScene } = await harness.ssrLoadModule('/scripts/fixtures/complexBakeScene.ts');
  const { serializeProject } = await harness.ssrLoadModule('/src/core/serialize.ts');
  const { bakeRaytracedSurface } = await harness.ssrLoadModule('/src/render/raytrace/bake.ts');
  const project = complexBakeScene();
  const expected = bakeRaytracedSurface(project, { texelsPerFace: 4, edgeBevel: 0.25, surfaceOnly: true });
  const ordinary = bakeRaytracedSurface(project, { texelsPerFace: 8, surfaceOnly: true });
  const source = resolve(out, 'compression.pixel3d.json'); writeFileSync(source, JSON.stringify(serializeProject(project)));
  browser = await chromium.launch({ executablePath: process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1440, height: 1100 } });
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.exportEvent = null; window.workerUrls = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args); window.workerUrls.push(String(args[0]));
        this.addEventListener('message', e => { if (e.data.type === 'error' || e.data.type === 'result') window.exportEvent = { type: e.data.type, code: e.data.code, message: e.data.message }; });
      }
    };
  });
  await page.goto('http://127.0.0.1:5183/');
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles(source);
  await page.locator('.export-report').filter({ hasText: '已打开' }).waitFor();
  const select = page.getByLabel('贴图压缩');
  assert.deepEqual(await select.locator('option').evaluateAll(items => items.map(o => o.value)), ['lossless', 'jpeg-95', 'jpeg-85', 'jpeg-70']);
  assert.equal(await select.inputValue(), 'lossless');
  await page.getByLabel('光追烘焙分辨率').selectOption('4');
  await page.getByLabel('锐边倒角比例').fill('25');
  await page.getByLabel('烘焙计算设备').selectOption('webgpu');
  const jpegHashes = new Set(); let geometryHash;
  for (const compression of ['lossless', 'jpeg-95', 'jpeg-85', 'jpeg-70', 'ordinary-jpeg-85']) {
    const regular = compression.startsWith('ordinary-'), selected = regular ? 'jpeg-85' : compression;
    const wanted = regular ? ordinary : expected, jpeg = selected !== 'lossless';
    await select.selectOption(selected);
    const download = page.waitForEvent('download', { timeout: 120000 });
    // Observe the production Worker without bypassing UI settings or the download path.
    await page.evaluate(() => { window.exportEvent = null; });
    const button = regular ? page.locator('.export-card').filter({ has: page.locator('.export-title', { hasText: /^GLB$/ }) }) : page.getByRole('button', { name: /GLB · 光追烘焙/ });
    await button.click();
    if (!regular) for (let attempt = 0; ; attempt++) {
      await page.waitForFunction(() => window.exportEvent !== null, null, { timeout: 120000 });
      const event = await page.evaluate(() => window.exportEvent);
      if (event.type === 'result') break;
      assert.equal(event.code, 'UNCONVERGED', event.message); assert.ok(attempt < 4);
      await page.evaluate(() => { window.exportEvent = null; });
      await page.getByRole('button', { name: /增加采样重试/ }).click();
    }
    const file = await download, path = resolve(out, `${compression}.glb`); await file.saveAs(path);
    await page.locator('.export-report').filter({ hasText: '已导出' }).waitFor();
    assert.ok((await page.locator('.export-report').innerText()).includes(jpeg ? `JPEG ${selected.slice(5)}%` : 'PNG'));
    const bytes = readFileSync(path), n = bytes.readUInt32LE(12), gltf = JSON.parse(bytes.toString('utf8', 20, 20 + n));
    const metadata = gltf.extras.pixel3dBake;
    if (!regular) { assert.equal(metadata.backend, 'webgpu'); assert.equal(metadata.converged, true); }
    else assert.equal(metadata.mode, 'surface');
    const validation = await validateBytes(bytes, { uri: `${compression}.glb` });
    assert.equal(validation.issues.numErrors, 0); assert.equal(validation.issues.numWarnings, 0);
    assert.equal(gltf.images.length, 4); assert.equal(gltf.textures.length, 4);
    const names = ['BaseColor', 'Emissive', 'MetallicRoughnessSSS', 'Normal'];
    const maps = ['albedo', 'emissive', 'metallicRoughness', 'normal'];
    const images = [];
    for (const [i, image] of gltf.images.entries()) {
      const isJpeg = jpeg && i < 2, mimeType = isJpeg ? 'image/jpeg' : 'image/png';
      assert.equal(image.mimeType, mimeType); assert.equal(image.name, `${project.name}_${names[i]}.${isJpeg ? 'jpg' : 'png'}`);
      assert.equal(image.uri, undefined); assert.equal(metadata.textureEncoding[names[i]].mimeType, mimeType);
      assert.equal(metadata.textureEncoding[names[i]].quality, isJpeg ? Number(selected.slice(5)) / 100 : undefined);
      const view = gltf.bufferViews[image.bufferView], data = bytes.subarray(28 + n + view.byteOffset, 28 + n + view.byteOffset + view.byteLength);
      const hash = createHash('sha256').update(data).digest('hex');
      if (isJpeg) {
        assert.deepEqual([...data.subarray(0, 3)], [255, 216, 255]);
        const dimensions = await page.evaluate(async ({ bytes, mimeType }) => {
          const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mimeType }));
          const size = [bitmap.width, bitmap.height]; bitmap.close(); return size;
        }, { bytes: [...data], mimeType });
        assert.deepEqual(dimensions, [wanted.albedo.width, wanted.albedo.height]);
        if (!regular && i === 0) jpegHashes.add(hash);
      } else {
        const decoded = decodePng(data); assert.deepEqual([decoded.width, decoded.height], [wanted.albedo.width, wanted.albedo.height]);
        if (i !== 1 || regular) assert.deepEqual(decoded.rgba, wanted[maps[i]].rgba);
      }
      images.push({ name: image.name, mimeType, bytes: data.length, sha256: hash });
    }
    if (!regular) {
      const first = gltf.bufferViews[gltf.images[0].bufferView].byteOffset;
      const hash = createHash('sha256').update(bytes.subarray(28 + n, 28 + n + first)).digest('hex');
      geometryHash ??= hash; assert.equal(hash, geometryHash, 'Compression must not alter mesh, UV, tangents or vertex colors');
    }
    assert.equal(gltf.materials[0].extensions.KHR_materials_diffuse_transmission.diffuseTransmissionTexture.index, 2);
    report.cases.push({ compression, bytes: bytes.length, images, backend: metadata.backend, validatorErrors: 0, validatorWarnings: 0, passed: true });
    console.log('COMPRESSION_PASS', compression, bytes.length, images.map(i => `${i.mimeType}:${i.bytes}`).join(' '));
  }
  assert.equal(jpegHashes.size, 3, 'All JPEG choices must affect actual encoded image bytes');
  report.workerUrls = await page.evaluate(() => window.workerUrls);
  assert.ok(report.workerUrls.length >= 4 && report.workerUrls.every(url => /\/assets\/bake\.worker-[^/]+\.js$/.test(url)));
  await select.scrollIntoViewIfNeeded(); await page.screenshot({ path: resolve(out, 'compression-settings.png') });
  assert.equal(report.pageErrors.length, 0); report.passed = true;
} catch (error) { report.passed = false; report.error = error.stack; process.exitCode = 1; console.error(error); }
finally {
  report.completedAt = new Date().toISOString(); writeFileSync(resolve(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await harness?.close(); await new Promise(r => app?.httpServer ? app.httpServer.close(r) : r());
}
function decodePng(bytes) {
  assert.equal(bytes[24], 8); assert.equal(bytes[25], 6);
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), parts = [];
  for (let p = 8; p < bytes.length;) { const n = bytes.readUInt32BE(p); if (bytes.toString('ascii', p + 4, p + 8) === 'IDAT') parts.push(bytes.subarray(p + 8, p + 8 + n)); p += n + 12; }
  const raw = inflateSync(Buffer.concat(parts)), rgba = new Uint8Array(width * height * 4), stride = width * 4 + 1;
  for (let y = 0; y < height; y++) { assert.equal(raw[y * stride], 0); rgba.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * width * 4); }
  return { width, height, rgba };
}
