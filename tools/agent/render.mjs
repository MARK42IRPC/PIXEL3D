import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { writeBase64Png } from './workspace.mjs';

class BrowserUnavailable extends Error {}

function findBrowser() {
  const override = process.env.PIXEL3D_BROWSER || process.env.EDGE_PATH;
  if (override) {
    const executablePath = path.resolve(override);
    if (!existsSync(executablePath)) throw new BrowserUnavailable(`找不到指定的浏览器：${executablePath}`);
    return executablePath;
  }
  const windows = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean).flatMap((dir) => [
      path.join(dir, 'Microsoft/Edge/Application/msedge.exe'),
      path.join(dir, 'Google/Chrome/Application/chrome.exe'),
      path.join(dir, 'Chromium/Application/chrome.exe'),
    ]);
  const mac = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
  const linux = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge'];
  const executablePath = [chromium.executablePath(), ...windows, ...mac, ...linux].find((file) => existsSync(file));
  if (!executablePath) throw new BrowserUnavailable('找不到 Chromium、Edge 或 Chrome，请设置 PIXEL3D_BROWSER 为浏览器可执行文件的路径');
  return executablePath;
}

/** Only the requested input and the fixed preview pages are reachable in this browser. */
async function withPage(options, file, kind, run) {
  const { harness, width, height } = options;
  const executablePath = findBrowser();
  const server = await harness.openBrowser({ file, kind });
  let browser;
  const started = performance.now();
  try {
    try {
      browser = await chromium.launch({ executablePath, headless: true, timeout: 30_000, args: options.browserArgs });
    } catch (error) {
      if (kind !== 'bake') throw error;
      throw new BrowserUnavailable(`无法启动 Chromium 进行烘焙：${error.message}`, { cause: error });
    }
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const origin = new URL(server.pageUrl).origin;
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return url.origin === origin || url.protocol === 'blob:' || url.protocol === 'data:' ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const messages = [];
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'warning') messages.push(message.text());
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
    });
    try {
      await page.goto(server.pageUrl, { waitUntil: 'load' });
      if (errors.length) throw new Error(errors[0]);
      const result = await run(page, server.assetUrl);
      if (errors.length) throw new Error(errors[0]);
      return { ...result, messages: messages.slice(0, 8), browser: executablePath, elapsedMs: Math.round(performance.now() - started) };
    } catch (error) {
      const detail = errors.length && !error.message.includes(errors[0]) ? ` · ${errors[0]}` : '';
      const operation = { glb: ' GLB 回读', studio: '预览', bake: '烘焙' }[kind];
      throw new Error(`无头${operation}失败：${error.message}${detail}`, { cause: error });
    }
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
}

function cameraOptions({ focus, target, azimuth, elevation, zoom, tight }) {
  return { focus, target, azimuth, elevation, zoom, tight };
}

export async function renderPreview(options) {
  const { sceneFile, outDir, views, width, height, mode, lighting, showGround, exposure, cols, tileWidth, tileHeight } = options;
  const result = await withPage(options, sceneFile, 'studio', async (page, url) => {
    const summary = await page.evaluate((config) => window.pixel3dAgent.load(config), {
      url, width, height, mode, lighting, showGround, exposure,
    });
    const frames = [];
    mkdirSync(outDir, { recursive: true });
    for (const view of views) {
      const metrics = await page.evaluate(({ view, camera }) => window.pixel3dAgent.render(view, camera), { view, camera: cameraOptions(options) });
      if (metrics.coverage === 0) throw new Error(`视角 ${view} 没有绘制出模型，请检查 --focus 和 --target`);
      const file = path.join(outDir, `${view}.png`);
      await page.locator('canvas').screenshot({ path: file, animations: 'disabled' });
      frames.push({ ...metrics, file });
    }
    const { dataUrl, ...dimensions } = await page.evaluate((config) => window.pixel3dAgent.sheet(config), { cols, tileWidth, tileHeight });
    const sheetPath = path.join(outDir, 'contact-sheet.png');
    writeBase64Png(sheetPath, dataUrl);
    await page.evaluate(() => window.pixel3dAgent.dispose());
    return { summary, views: frames, sheet: { path: sheetPath, width: dimensions.width, height: dimensions.height } };
  });
  return { ...result, browserMessages: result.messages };
}

export async function renderTimelapse({ harness, snapshots, startIndex, focus, width, height }) {
  const { frames } = await withPage({ harness, width, height }, undefined, 'studio', async (page) => {
    const frames = [];
    for (const { project, caption } of snapshots) {
      const index = startIndex + frames.length;
      frames.push(await page.evaluate(({ project, caption, index, focus }) =>
        window.pixel3dAgent.captureTimelapse(project, caption, index, focus), { project, caption, index, focus }));
    }
    return { frames };
  });
  return frames;
}

export async function bakeGlbInBrowser({ harness, project, options }) {
  const browserArgs = options.backend === 'cpu' ? [] : ['--enable-unsafe-webgpu'];
  try {
    return await withPage({ harness, width: 64, height: 64, browserArgs }, undefined, 'bake', async (page) => {
      const { url, ...metadata } = await page.evaluate(async ({ projectFile, bakeOptions }) => {
        const { parseProject } = await import('/src/core/serialize.ts');
        const { exportBakedGlbAsync } = await import('/src/render/raytrace/bakeClient.ts');
        const scene = parseProject(projectFile);
        const { buffer, ...result } = await exportBakedGlbAsync(scene, scene.name, bakeOptions);
        return { ...result, url: URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' })) };
      }, { projectFile: project, bakeOptions: options });
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate((url) => {
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = 'baked.glb';
          anchor.click();
        }, url),
      ]);
      const chunks = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk);
      return { ...metadata, bytes: Buffer.concat(chunks) };
    });
  } catch (error) {
    if (error instanceof BrowserUnavailable && options.backend === 'auto' && options.textureCompression === 'lossless') {
      return { backendReason: error.message };
    }
    throw error;
  }
}

export async function inspectGlb(options) {
  const { glbFile, outDir, views, width, height } = options;
  return withPage(options, glbFile, 'glb', async (page, url) => {
    const summary = await page.evaluate(({ url, width, height }) => window.glbInspector.load(url, width, height), { url, width, height });
    if (!summary.meshes || !summary.triangles || summary.glError) throw new Error('GLB 缺少可渲染网格或 WebGL 初始化异常');
    mkdirSync(outDir, { recursive: true });
    const shots = [];
    for (const view of views) {
      const metrics = await page.evaluate(({ view, camera }) => window.glbInspector.render(view, camera), { view, camera: cameraOptions(options) });
      if (metrics.coverage === 0) throw new Error(`GLB 视图 ${view} 中未绘制出模型`);
      const file = path.join(outDir, `glb-${view}.png`);
      await page.locator('canvas').screenshot({ path: file, animations: 'disabled' });
      shots.push({ ...metrics, file });
    }
    await page.evaluate(() => window.glbInspector.dispose());
    return { summary, views: shots };
  });
}
