#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startHarness, relativeToRoot } from './harness.mjs';
import { describeCli } from './help.mjs';
import {
  atomicWrite, commitScene, DEFAULT_PROJECT, HISTORY_LIMIT, listHistory, parseJson,
  projectPaths, readScene, readText, restoreSnapshot, undoScene, redoScene, writeReport,
} from './workspace.mjs';

const require = createRequire(import.meta.url);
const BOOL = { type: 'boolean' };
const STR = { type: 'string' };
const common = { project: STR, json: BOOL };
const cameraFlags = { views: STR, size: STR, zoom: STR, focus: STR, target: STR, azimuth: STR, elevation: STR, tight: BOOL, out: STR };
const previewFlags = { ...cameraFlags, mode: STR, lighting: STR, exposure: STR, 'no-ground': BOOL, cols: STR, tile: STR };
const commands = {
  init: [init, { name: STR, from: STR, palette: STR, force: BOOL, mm: STR }],
  apply: [apply, { file: STR, op: STR, fresh: BOOL, 'dry-run': BOOL, protect: STR, label: STR, name: STR, capture: BOOL, 'capture-focus': STR }],
  preview: [preview, previewFlags],
  art: [art, previewFlags],
  review: [review, { ...previewFlags, 'no-render': BOOL, footprint: STR, 'min-score': STR, 'max-detached': STR, profile: STR, 'expected-islands': STR }],
  inspect: [inspect, { slice: STR, region: STR, profile: STR, palette: BOOL, islands: BOOL, markers: BOOL }],
  export: [exportFile, { kind: STR, out: STR, texels: STR, 'no-atlas': BOOL, mm: STR, split: BOOL, parts: STR, bake: BOOL, backend: STR, 'texture-compression': STR, bevel: STR, samples: STR, bounces: STR, fps: STR, hold: STR, duration: STR, frames: STR }],
  verify: [verify, { ...cameraFlags, file: STR }],
  history: [history, { action: STR, step: STR }],
  help: [help, { ops: BOOL, command: STR }],
};
const LIMIT_OP_BYTES = 4 * 1024 * 1024;
const LIGHTING = ['studio', 'golden', 'sunset', 'overcast', 'night'];
const args = process.argv.slice(2);
const asJson = args.includes('--json');

function output(flags, value, message) {
  console.log(flags.json ? JSON.stringify(value, null, 2) : message);
}

function choose(value, fallback, choices, label) {
  const result = value ?? fallback;
  if (!choices.includes(result)) throw new Error(`${label} 允许 ${choices.join(' / ')}`);
  return result;
}

function numberFlag(text, label, min, max, integer = false) {
  if (text === undefined) return undefined;
  const value = Number(text);
  if (String(text).trim() === '' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${label} 需要 ${min} 至 ${max} 之间的${integer ? '整数' : '数字'}`);
  }
  return value;
}

function tuple(text, length, label, integer = true) {
  if (text === undefined) return undefined;
  const values = text.split(',');
  if (values.length !== length) throw new Error(`${label} 需要 ${length} 个以逗号分隔的数字`);
  return values.map((value) => numberFlag(value, label, -1_000_000, 1_000_000, integer));
}

function boxFlag(text, label) {
  const coords = tuple(text, 6, label);
  if (!coords) return undefined;
  return {
    min: coords.slice(0, 3).map((value, i) => Math.min(value, coords[i + 3])),
    max: coords.slice(0, 3).map((value, i) => Math.max(value, coords[i + 3])),
  };
}

function dimensions(text, label, min, max, fallback) {
  if (text === undefined) return fallback;
  const match = /^(\d+)[x×](\d+)$/i.exec(text);
  if (!match) throw new Error(`${label} 使用 宽x高，例如 960x720`);
  return match.slice(1).map((item) => numberFlag(item, label, min, max, true));
}

function nameOf(scene) {
  const names = new Map(scene.materialSeeds.map((material) => [material.id, material.name]));
  return (id) => id === 0 ? 'air' : names.get(id) ?? `#${id}`;
}

const hash = (text) => createHash('sha256').update(text).digest('hex');
const padding = (value) => String(value).padStart(4, '0');
const basename = (name) => String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[.\s]+$/g, '') || 'scene';
const validName = (name) => {
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('工程名称需要 1–80 个字符');
  return name.trim();
};

async function usingHarness(action, { browser = false } = {}) {
  const harness = await startHarness({ browser });
  try {
    return await action(harness);
  } finally {
    await harness.close();
  }
}

async function makeBuilder(harness, scene, palette = 'nature') {
  const { VoxelBuilder } = await harness.load('/src/agent/builder.ts');
  const builder = new VoxelBuilder(scene?.world);
  if (scene) builder.importMaterials(scene.materialSeeds);
  else if (palette === 'default') {
    const { createDefaultMaterials } = await harness.load('/src/core/materials.ts');
    builder.importMaterials(createDefaultMaterials());
  } else {
    const { NATURE_PALETTE } = await harness.load('/src/agent/presets.ts');
    builder.registerMaterials(NATURE_PALETTE);
  }
  return builder;
}

function projectFile(toProjectFile, builder, name, mm) {
  return toProjectFile(builder, { name, voxelSizeMm: mm });
}

async function init(flags, paths) {
  const old = readScene(paths, true);
  if (old !== null && !flags.force) throw new Error('工程已存在。init --force 会先留快照，再覆盖场景');
  if (flags.from && flags.palette) throw new Error('--from 会保留原调色板，请移除 --palette');
  const palette = choose(flags.palette, 'nature', ['nature', 'default'], '--palette');
  const mm = numberFlag(flags.mm, '--mm', 0.1, 100);
  await usingHarness(async (harness) => {
    const { readProject, toProjectFile } = await harness.load('/src/agent/project.ts');
    const source = flags.from ? readProject(parseJson(readText(path.resolve(flags.from)), flags.from)) : undefined;
    const builder = await makeBuilder(harness, source, palette);
    const name = validName(flags.name ?? source?.name ?? path.basename(paths.dir));
    const file = projectFile(toProjectFile, builder, name, mm);
    if (source?.timelapse?.length) file.timelapse = source.timelapse;
    const checkpoint = commitScene(paths, old, file, 'init');
    output(flags, { ok: true, scene: relativeToRoot(paths.scene), name, voxels: builder.world.voxelCount, snapshot: checkpoint && relativeToRoot(checkpoint.file) },
      `已创建 ${relativeToRoot(paths.scene)} · ${name} · ${builder.world.voxelCount} 体素`);
  });
}

function readBatch(flags) {
  if ((flags.file !== undefined) === (flags.op !== undefined)) throw new Error('指定一个输入：--file 批次.json、--file -（标准输入）或 --op 单条 JSON');
  if (flags.op !== undefined) return { ops: [parseJson(flags.op, '--op')], materials: [] };
  const text = flags.file === '-' ? readFileSync(0, 'utf8') : readText(path.resolve(flags.file), LIMIT_OP_BYTES);
  if (Buffer.byteLength(text) > LIMIT_OP_BYTES) throw new Error('批次 JSON 超过 4 MiB，请拆分操作');
  const batch = parseJson(text, '批次');
  if (Array.isArray(batch)) return { ops: batch, materials: [] };
  if (batch === null || typeof batch !== 'object' || !Array.isArray(batch.ops)) throw new Error('批次需要操作数组，或包含 ops 数组的对象');
  for (const key of Object.keys(batch)) {
    if (!['name', 'note', 'materials', 'ops'].includes(key)) throw new Error(`未知批次字段 ${key}`);
  }
  if (batch.name !== undefined) validName(batch.name);
  if (batch.note !== undefined && typeof batch.note !== 'string') throw new Error('批次 note 需要字符串');
  if (batch.materials !== undefined && (!Array.isArray(batch.materials) || batch.materials.length > 255)) throw new Error('materials 需要最多 255 项的数组');
  return { ...batch, materials: batch.materials ?? [] };
}

function validateSeed(seed, index) {
  const label = `materials[${index}]`;
  if (!seed || typeof seed !== 'object' || Array.isArray(seed)) throw new Error(`${label} 需要材质对象`);
  const factors = { metallic: 1, roughness: 1, emissiveIntensity: 8, subsurface: 1 };
  const allowed = ['name', 'baseColor', 'emissive', 'randomization', ...Object.keys(factors)];
  for (const key of Object.keys(seed)) if (!allowed.includes(key)) throw new Error(`${label} 未知字段 ${key}`);
  if (typeof seed.name !== 'string' || !seed.name.trim() || seed.name.length > 64 || seed.name === 'air') throw new Error(`${label}.name 需要有效材质名`);
  for (const key of ['baseColor', 'emissive']) {
    if (key === 'emissive' && seed[key] === undefined) continue;
    if (typeof seed[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(seed[key])) throw new Error(`${label}.${key} 需要 #RRGGBB`);
  }
  for (const [key, max] of Object.entries(factors)) {
    if (seed[key] !== undefined && (typeof seed[key] !== 'number' || !Number.isFinite(seed[key]) || seed[key] < 0 || seed[key] > max)) throw new Error(`${label}.${key} 需要 0–${max}`);
  }
  if (seed.randomization !== undefined) {
    if (!seed.randomization || typeof seed.randomization !== 'object' || Array.isArray(seed.randomization)) throw new Error(`${label}.randomization 需要对象`);
    for (const [key, value] of Object.entries(seed.randomization)) {
      if (!['hue', 'saturation', 'value', 'metallic', 'roughness', 'emissive', 'subsurface'].includes(key) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${label}.randomization.${key} 无效`);
    }
  }
}

async function apply(flags, paths) {
  const started = Date.now();
  const batch = readBatch(flags);
  const protect = boxFlag(flags.protect, '--protect');
  const captureFocus = boxFlag(flags['capture-focus'], '--capture-focus');
  if (flags.fresh && protect) throw new Error('--fresh 会重建整个场景，不能同时使用 --protect');
  if (!batch.ops.length && !batch.materials.length) throw new Error('批次没有操作或材质修改');
  batch.materials.forEach(validateSeed);
  const names = new Set(batch.materials.map(({ name }) => name));
  if (names.size !== batch.materials.length) throw new Error('批次含重复材质名');
  const old = readScene(paths, true);
  await usingHarness(async (harness) => {
    const { readProject, toProjectFile } = await harness.load('/src/agent/project.ts');
    const { executeBatch } = await harness.load('/src/agent/ops.ts');
    const source = old === null ? undefined : readProject(parseJson(old, paths.scene));
    const name = validName(flags.name ?? batch.name ?? source?.name ?? path.basename(paths.dir));
    const builder = await makeBuilder(harness, source);
    const before = builder.world.voxelCount;
    if (flags.fresh) builder.world.clear();
    if (protect) builder.protect(protect);
    for (const seed of batch.materials) builder.ensureMaterial(seed);
    const capture = !flags['dry-run'] && batch.ops.some((op) => op?.capture ?? flags.capture);
    const snapshots = [];
    let framing = null;
    let snapshotBytes = 0;
    const unionBox = capture ? (await harness.load('/src/agent/geometry.ts')).unionBox : null;
    const afterOperation = capture ? (op, result) => {
      if (!(op.capture ?? flags.capture)) return;
      const project = projectFile(toProjectFile, builder, name);
      snapshotBytes += project.chunks.length * 44_000;
      if (snapshotBytes > 192 * 1024 * 1024) throw new Error('批次的抓帧场景过多，请拆分批次或只选关键操作抓帧');
      const bounds = builder.world.bounds();
      if (bounds) framing = framing ? unionBox(framing, bounds) : bounds;
      const area = result.box ? ` · [${result.box.min.join(',')}]–[${result.box.max.join(',')}]` : '';
      const label = op.captureLabel ?? result.label;
      const caption = `AI · ${op.op}${label ? ` / ${label}` : ''} · 写入 ${result.placed} 格 / 移除 ${result.removed} 格${area}`;
      snapshots.push({ project, caption });
    } : undefined;
    const result = batch.ops.length ? executeBatch(builder, batch.ops, { afterOperation }) : { ok: true, results: [] };
    if (!result.ok) {
      output(flags, { ok: false, error: result.error, errorIndex: result.errorIndex ?? result.results.length }, `批操作失败：${result.error}。未写入工程。`);
      process.exitCode = 1;
      return;
    }
    const file = projectFile(toProjectFile, builder, name);
    const existingFrames = flags.fresh ? [] : (source?.timelapse ?? []);
    let captured = [];
    if (snapshots.length) {
      const { renderTimelapse } = await import('./render.mjs');
      const { TIMELAPSE_WIDTH, TIMELAPSE_HEIGHT } = await harness.load('/src/core/timelapse.ts');
      captured = await renderTimelapse({
        harness, snapshots, startIndex: existingFrames.length, focus: captureFocus ?? framing,
        width: TIMELAPSE_WIDTH, height: TIMELAPSE_HEIGHT,
      });
    }
    if (existingFrames.length || captured.length) file.timelapse = [...existingFrames, ...captured];
    const checkpoint = flags['dry-run'] ? null : commitScene(paths, old, file, flags.label ?? 'apply');
    const voxels = builder.world.voxelCount;
    const data = {
      ok: true, scene: relativeToRoot(paths.scene), dryRun: Boolean(flags['dry-run']), name, bounds: builder.world.bounds(),
      before, voxels, delta: voxels - before, elapsedMs: Date.now() - started,
      captured: captured.length, timelapseFrames: file.timelapse?.length ?? 0,
      snapshot: checkpoint && { step: checkpoint.index, file: relativeToRoot(checkpoint.file) },
      ops: result.results.map(({ terrain, ...op }) => op), settings: file.settings, markers: file.markers,
    };
    const lines = data.ops.slice(0, 12).map((op) => `  [${op.index}] ${op.label ?? op.op}  写 ${op.placed} / 删 ${op.removed}`);
    if (data.ops.length > lines.length) lines.push(`  其余 ${data.ops.length - lines.length} 组见 --json`);
    if (data.snapshot) lines.push(`  可恢复快照 ${padding(data.snapshot.step)} · ${data.snapshot.file}`);
    if (captured.length) lines.push(`  延时摄影新增 ${captured.length} 帧，工程共 ${data.timelapseFrames} 帧`);
    output(flags, data, `${data.dryRun ? '试运行' : '已写入'} ${data.scene} · ${data.ops.length} 组操作 · 体素 ${before} → ${voxels} · ${data.elapsedMs} ms\n${lines.join('\n')}`.trimEnd());
  });
}

function outDir(flags, defaultPath) {
  return flags.out === undefined ? defaultPath : path.resolve(flags.out);
}

async function cameraOptions(harness, flags, fallbackViews) {
  const { resolveViews } = await harness.load('/src/agent/views.ts');
  const views = resolveViews(flags.views?.split(',').map((value) => value.trim()) ?? fallbackViews);
  const [width, height] = dimensions(flags.size, '--size', 64, 2560, [960, 720]);
  if (width * height > 4_000_000) throw new Error('每张视图最多 400 万像素');
  return {
    views, width, height,
    focus: boxFlag(flags.focus, '--focus'),
    target: tuple(flags.target, 3, '--target', false),
    zoom: numberFlag(flags.zoom, '--zoom', 0.25, 3),
    azimuth: numberFlag(flags.azimuth, '--azimuth', -360, 360),
    elevation: numberFlag(flags.elevation, '--elevation', -90, 90),
    tight: Boolean(flags.tight),
  };
}

async function takePreview(harness, flags, paths, dir) {
  const { renderPreview } = await import('./render.mjs');
  const camera = await cameraOptions(harness, flags, ['sheet']);
  const tileDefault = [Math.round(480 * Math.min(1, camera.width / camera.height)), Math.round(480 * Math.min(1, camera.height / camera.width))];
  const [tileWidth, tileHeight] = dimensions(flags.tile, '--tile', 64, 1000, tileDefault);
  const cols = Math.min(camera.views.length, numberFlag(flags.cols, '--cols', 1, 5, true) ?? 3);
  if (tileWidth * tileHeight * Math.ceil(camera.views.length / cols) * cols > 6_000_000) throw new Error('总览图超过 600 万像素，请缩小 --tile 或减少视角');
  return renderPreview({
    harness, sceneFile: paths.scene, outDir: dir, ...camera, cols, tileWidth, tileHeight,
    mode: choose(flags.mode, 'pbr', ['pbr', 'clay', 'albedo'], '--mode'),
    lighting: choose(flags.lighting, 'studio', LIGHTING, '--lighting'),
    exposure: numberFlag(flags.exposure, '--exposure', 0.1, 4),
    showGround: !flags['no-ground'],
  });
}

async function art(flags, paths) {
  const text = readScene(paths);
  const dir = outDir(flags, path.join(paths.dir, 'art'));
  return usingHarness(async (harness) => {
    const { readProject } = await harness.load('/src/agent/project.ts');
    const { analyzeScene } = await harness.load('/src/agent/analyze.ts');
    const scene = readProject(parseJson(text, paths.scene));
    if (scene.world.isEmpty) throw new Error('场景里还没有体素，无法生成美术审查包');
    const names = nameOf(scene);
    const stats = analyzeScene(scene.world, names);
    const asBox = (b) => [b.min[0], b.min[1], b.min[2], b.max[0], b.max[1], b.max[2]].join(',');
    const largest = stats.islands[0];
    const shots = [];
    const shoot = async (id, overrides) => {
      const result = await takePreview(harness, { ...flags, out: undefined, ...overrides }, paths, path.join(dir, id));
      shots.push({
        id,
        sheet: relativeToRoot(result.sheet.path),
        views: result.views.map(({ file, ...metrics }) => ({ ...metrics, file: relativeToRoot(file) })),
      });
    };
    await shoot('sheet', { views: 'sheet', focus: undefined, target: undefined, tight: false });
    await shoot('hero', { views: 'hero', focus: undefined, target: undefined, tight: true });
    await shoot('side', { views: 'side', focus: undefined, target: undefined, tight: true });
    await shoot('back', { views: 'back', focus: undefined, target: undefined, tight: true });
    await shoot('top', { views: 'top', focus: undefined, target: undefined, tight: true, mode: 'clay' });
    if (largest) await shoot('detail', { views: 'hero,closeup', focus: asBox(largest.bounds), tight: true });
    const manifest = {
      ok: true,
      name: scene.name,
      revision: hash(text),
      size: stats.size,
      voxels: stats.voxels,
      materials: stats.materialCount,
      materialUsage: stats.materialUsage.slice(0, 12),
      islands: stats.islands.map((island, index) => ({
        tag: String(index + 1).padStart(2, '0'),
        size: island.size,
        bounds: island.bounds,
        topMaterial: island.topMaterial,
        grounded: island.grounded,
      })),
      shots,
      brief: '.dsh/skills/pixel3d-model/art-director.md',
    };
    const file = path.join(dir, 'package.json');
    writeReport(file, manifest);
    output(flags, { ...manifest, package: relativeToRoot(file) }, [
      `${scene.name} · ${stats.size.join('×')} · ${stats.voxels.toLocaleString('zh-CN')} 体素 · ${stats.materialCount} 种材质 · ${stats.islands.length} 个孤岛`,
      ...shots.map((shot) => `  [${shot.id}] ${shot.sheet}`),
      `审查包 ${relativeToRoot(file)}`,
      `把 package.json 里的图片路径连同 art-director.md 的要求交给美术总监子 agent。`,
    ].join('\n'));
  }, { browser: true });
}

function previewData(result) {
  return {
    scene: result.summary,
    sheet: relativeToRoot(result.sheet.path),
    views: result.views.map(({ file, ...metrics }) => ({ ...metrics, file: relativeToRoot(file) })),
    elapsedMs: result.elapsedMs,
    browserMessages: result.browserMessages,
  };
}

async function preview(flags, paths) {
  const revision = hash(readScene(paths));
  return usingHarness(async (harness) => {
    const dir = outDir(flags, paths.preview);
    const data = { ok: true, revision, ...previewData(await takePreview(harness, flags, paths, dir)) };
    const report = path.join(dir, 'render.json');
    if (hash(readScene(paths)) !== revision) throw new Error('预览期间场景已被另一命令修改，请重试');
    writeReport(report, data);
    output(flags, { ...data, report: relativeToRoot(report) }, `已渲染 ${data.views.length} 个视角 · ${data.elapsedMs} ms\n总览 ${data.sheet}\n报告 ${relativeToRoot(report)}`);
  }, { browser: true });
}

async function review(flags, paths) {
  const footprint = dimensions(flags.footprint, '--footprint', 1, 1_000_000);
  const minScore = numberFlag(flags['min-score'], '--min-score', 0, 100, true);
  const maxDetached = numberFlag(flags['max-detached'], '--max-detached', 0, 10_000_000, true);
  const profile = choose(flags.profile, 'landscape', ['landscape', 'prop', 'hard-surface'], '--profile');
  const expectedIslands = numberFlag(flags['expected-islands'], '--expected-islands', 1, 1000, true);
  const text = readScene(paths);
  const dir = outDir(flags, paths.preview);
  return usingHarness(async (harness) => {
    const { readProject } = await harness.load('/src/agent/project.ts');
    const { reviewScene } = await harness.load('/src/agent/analyze.ts');
    const scene = readProject(parseJson(text, paths.scene));
    const result = flags['no-render'] || scene.world.isEmpty ? null : await takePreview(harness, flags, paths, dir);
    if (readScene(paths) !== text) throw new Error('检查期间场景已被另一命令修改，请重试');
    const pixels = result && (flags.mode ?? 'pbr') === 'pbr' && !flags.focus && !flags.target ? result.views : [];
    const { stats, checks, score, grade } = reviewScene(
      scene.world,
      nameOf(scene),
      { footprint, profile, expectedIslands },
      pixels,
      pixels.map(({ view }) => view),
    );
    const detachedVoxels = stats.floatingVoxels;
    const passed = !checks.some(({ level }) => level === 'error')
      && (minScore === undefined || score >= minScore)
      && (maxDetached === undefined || detachedVoxels <= maxDetached)
      && (expectedIslands === undefined || stats.islands.length === expectedIslands)
      && (!footprint || (stats.size[0] === footprint[0] && stats.size[2] === footprint[1]));
    const data = {
      ok: true, passed, revision: hash(text), name: scene.name, score, grade, checks,
      criteria: { footprint, minScore, maxDetached, profile, expectedIslands },
      stats: conciseStats(stats),
      ...(result ? previewData(result) : { sheet: null, views: [] }),
    };
    const report = path.join(dir, 'review.json');
    writeReport(report, data);
    const lines = checks.map(({ level, message, fix }) => `  [${level}] ${message} · ${fix}`);
    output(flags, { ...data, report: relativeToRoot(report) }, [
      `${scene.name} · ${stats.size.join('×')} · ${stats.voxels.toLocaleString('zh-CN')} 体素 · ${stats.materialCount} 种材质 · ${stats.islands.length} 个孤岛`,
      `自动检查 ${passed ? '通过' : '未通过'} · ${score}/100 (${grade}) · 预设 ${profile} · 分离体素 ${detachedVoxels}`,
      ...lines, data.sheet && `总览 ${data.sheet}`, `报告 ${relativeToRoot(report)}`,
    ].filter(Boolean).join('\n'));
    if (!passed) process.exitCode = 2;
  }, { browser: !flags['no-render'] });
}

function conciseStats(stats) {
  const { voxels, chunks, bounds, size, fillRatio, materialCount, waterVoxels, exposedFaces, islands, detached, floatingVoxels, footprintOccupancy, materialUsage } = stats;
  return { voxels, chunks, bounds, size, fillRatio, materialCount, waterVoxels, exposedFaces, footprintOccupancy,
    components: islands.length, detachedVoxels: floatingVoxels, detached: (detached ?? islands.filter((item) => !item.grounded)).slice(0, 6),
    materialUsage: materialUsage.slice(0, 8) };
}

async function inspect(flags, paths) {
  const sliceY = numberFlag(flags.slice, '--slice', -1_000_000, 1_000_000, true);
  const profile = tuple(flags.profile, 2, '--profile');
  const region = boxFlag(flags.region, '--region');
  if (region && sliceY === undefined) throw new Error('--region 需要同时指定 --slice');
  await usingHarness(async (harness) => {
    const { readProject } = await harness.load('/src/agent/project.ts');
    const { analyzeScene, columnProfile, sliceMap } = await harness.load('/src/agent/analyze.ts');
    const scene = readProject(parseJson(readScene(paths), paths.scene));
    const names = nameOf(scene);
    const { islandTag } = await harness.load('/src/core/export/splitIslands.ts');
    const stats = analyzeScene(scene.world, names, scene.settings?.connectivity);
    const bounds = region ?? stats.bounds;
    let slice;
    if (sliceY !== undefined && bounds) {
      if (bounds.max[0] - bounds.min[0] >= 160 || bounds.max[2] - bounds.min[2] >= 160) throw new Error('切片限 160×160，请用 --region 缩小范围');
      slice = { y: sliceY, min: bounds.min, max: bounds.max, ...sliceMap(scene.world, sliceY, bounds, names) };
      slice.origin = { x: bounds.min[0], z: bounds.min[2] };
      slice.coordinateWarning = '图形纵行 z 向正方向递增；每个字符代表一个 X 体素';
    }
    const column = profile && { x: profile[0], z: profile[1], cells: columnProfile(scene.world, ...profile, names) };
    const palette = flags.palette ? scene.materialSeeds.map((material) => ({ ...material, count: scene.world.materialCounts.get(material.id) ?? 0 })) : undefined;
    const islands = flags.islands
      ? stats.islands.map((island, index) => ({
          index: index + 1,
          tag: islandTag(index + 1, stats.islands.length),
          size: island.size,
          grounded: island.grounded,
          bounds: island.bounds,
          dimensions: [
            island.bounds.max[0] - island.bounds.min[0] + 1,
            island.bounds.max[1] - island.bounds.min[1] + 1,
            island.bounds.max[2] - island.bounds.min[2] + 1,
          ],
          topMaterial: island.topMaterial,
          sample: island.sample,
        }))
      : undefined;
    const settings = { connectivity: 'faces', symmetryMode: 'odd', originMode: 'odd', ...scene.settings };
    const markers = flags.markers ? { origin: null, mirrorOrigin: null, empties: [], ...scene.markers } : undefined;
    const data = { ok: true, name: scene.name, settings, stats: conciseStats(stats), slice, column, palette, islands, markers };
    output(flags, data, [
      `${scene.name} · ${stats.size.join('×')} · ${stats.voxels} 体素 · ${stats.islands.length} 个孤岛`,
      `  工程规则：连通 ${settings.connectivity} · 镜像中心 ${settings.symmetryMode} · 导出原点 ${settings.originMode} · ${settings.voxelSizeMm} mm/体素`,
      ...(islands
        ? islands.map((item) => `  [${item.tag}] ${item.size} 体素 · 尺寸 ${item.dimensions.join('×')} · 盒 [${item.bounds.min.join(',')}]..[${item.bounds.max.join(',')}] · 主材 ${item.topMaterial}${item.grounded ? ' · 接地' : ' · 独立'}`)
        : (palette ?? stats.materialUsage.slice(0, 8)).map((entry) => `  #${entry.id} ${entry.name} · ${entry.count}${entry.baseColor ? ` · ${entry.baseColor} · 粗糙 ${entry.roughness} / 金属 ${entry.metallic}` : ''}`)),
      ...(markers ? [
        `  场景原点：${markers.origin ? `[${markers.origin}]` : '未设置'} · 镜像原点：${markers.mirrorOrigin ? `[${markers.mirrorOrigin}]` : '未设置'} · ${markers.empties.length} 个空物体`,
        ...markers.empties.map(({ name, cell, forward, rotation, anchor }) =>
          `  ${name} · [${cell}] · 锚点 [${anchor ?? [0, 0, 0]}] · 前向 [${forward}] · 局部 XYZ [${rotation ?? [0, 0, 0]}]°`),
      ] : []),
      ...(slice ? [`y=${slice.y} · 原点 ${slice.min[0]},${slice.min[2]}`, ...slice.rows, `图例 ${JSON.stringify(slice.legend)}`] : []),
      ...(column ? [`x=${column.x}, z=${column.z}`, ...column.cells.map((cell) => `  y=${cell.y} ${cell.material}`)] : []),
    ].join('\n'));
  });
}

async function validateGlb(bytes, output) {
  const { validateBytes } = require('gltf-validator');
  const { issues } = await validateBytes(bytes, { uri: path.basename(output), maxIssues: 256 });
  const validation = { errors: issues.numErrors, warnings: issues.numWarnings, infos: issues.numInfos, messages: issues.messages.slice(0, 6) };
  if (validation.errors > 0) throw new Error(`GLB 校验失败：${validation.errors} 错误。${validation.messages[0]?.message ?? ''}`);
  return validation;
}

async function exportSingleGlb(harness, scene, targetFile, { texels, noAtlas, bake, bevel, samples, bounces, backend, textureCompression }) {
  const { materialHasRandomization, createZeroRandomization } = await harness.load('/src/core/materials.ts');
  const { exportGlb } = await harness.load('/src/core/export/glb.ts');
  const materials = noAtlas
    ? scene.materials.map((material) => ({ ...material, randomization: createZeroRandomization() }))
    : scene.materials;
  const targetScene = noAtlas ? { ...scene, materials } : scene;
  let bytes;
  let atlas;
  let triangles;
  const hasUsedRandomization = targetScene.materials.some(
    (material) => targetScene.world.materialCounts.has(material.id) && materialHasRandomization(material),
  );
  if (targetScene.world.voxelCount > 0 && (bake || (!noAtlas && (texels || hasUsedRandomization || textureCompression === 'jpeg-95')))) {
    const maxSamples = samples ?? 16384;
    const bakeOptions = {
      texelsPerFace: texels ?? (bake ? 4 : 2),
      edgeBevel: bevel ?? 0.25,
      surfaceOnly: !bake,
      backend: bake ? backend : 'cpu',
      ...(bake ? { minSamples: Math.min(256, maxSamples), maxSamples, bounces: bounces ?? 32, requireConvergence: true } : {}),
    };
    let report;
    let width, height, resolution, appliedBevel;
    if (textureCompression === 'jpeg-95' || (bake && backend !== 'cpu')) {
      const { bakeGlbInBrowser } = await import('./render.mjs');
      const { serializeProject } = await harness.load('/src/core/serialize.ts');
      const result = await bakeGlbInBrowser({ harness, project: serializeProject(targetScene), options: { ...bakeOptions, textureCompression } });
      ({ bytes, report, width, height, resolution, triangles, bevel: appliedBevel } = result);
      if (result.backendReason) report = { backendReason: result.backendReason };
    }
    if (!bytes) {
      const { bakeRaytracedSurface } = await harness.load('/src/render/raytrace/bake.ts');
      const { encodeBakedImages } = await harness.load('/src/core/export/textureEncoding.ts');
      const baked = bakeRaytracedSurface(targetScene, { ...bakeOptions, backend: 'cpu' });
      report = { ...baked.report, ...(report?.backendReason && { backendReason: report.backendReason }) };
      ({ width, height } = baked.albedo);
      resolution = baked.texelsPerFace;
      appliedBevel = baked.normal.bevelRatio;
      triangles = baked.mesh.indices.length / 3;
      bytes = new Uint8Array(exportGlb(targetScene, targetScene.name, { baked, encodedImages: await encodeBakedImages(baked) }));
    }
    atlas = {
      kind: bake ? 'raytraced' : 'surface',
      texelsPerFace: resolution,
      size: [width, height],
      encoding: textureCompression === 'lossless' ? 'lossless-png' : 'jpeg-95',
      backend: report.backend,
      ...(report.backendReason && { backendReason: report.backendReason }),
      ...(report.device && { device: report.device }),
      ...(bake ? { samples: report.totalSamples, bevel: appliedBevel } : {}),
    };
  }
  bytes ??= new Uint8Array(exportGlb(targetScene, targetScene.name));
  const validation = await validateGlb(bytes, targetFile);
  atomicWrite(targetFile, bytes);
  return { bytes: bytes.byteLength, sha256: hash(bytes), validation, ...(atlas ? { atlas, triangles } : {}) };
}

function atlasBackendStatus(atlas) {
  if (atlas?.kind !== 'raytraced') return '';
  return ` · 烘焙 ${atlas.backend}${atlas.device ? ` (${atlas.device})` : ''}${atlas.backendReason ? ` · ${atlas.backendReason}` : ''}`;
}

function resolveSplitTarget(flags, paths, projectName, kind) {
  const ext = kind === 'pixel3d' ? 'pixel3d.json' : kind;
  const defaultBase = basename(projectName);
  if (flags.out === undefined) return { dir: paths.exports, base: defaultBase, ext };
  const resolved = path.resolve(flags.out);
  const suffix = `.${ext}`;
  if (resolved.toLowerCase().endsWith(suffix)) {
    const rawBase = path.basename(resolved).slice(0, -suffix.length);
    return { dir: path.dirname(resolved), base: basename(rawBase), ext };
  }
  return { dir: resolved, base: defaultBase, ext };
}

function selectedPartIndices(text) {
  if (text === undefined) return undefined;
  const parts = new Set();
  for (const item of text.split(',')) {
    const index = Number(item);
    if (!/^\d+$/.test(item.trim()) || !Number.isSafeInteger(index) || index < 1) {
      throw new Error('--parts 需要以逗号分隔的正整数孤岛编号，例如 2,4');
    }
    if (parts.has(index)) throw new Error(`--parts 孤岛编号 ${index} 重复`);
    parts.add(index);
  }
  return parts;
}

async function exportFile(flags, paths) {
  const kind = choose(flags.kind, 'glb', ['glb', 'stl', 'pixel3d', 'timelapse'], '--kind');
  if (kind !== 'glb' && (flags['no-atlas'] || flags.bake || [flags.texels, flags.bevel, flags.samples, flags.bounces, flags.backend, flags['texture-compression']].some((value) => value !== undefined))) {
    throw new Error('--texels / --no-atlas / --bake / --bevel / --samples / --bounces / --backend / --texture-compression 只适用于 GLB');
  }
  const textureCompression = choose(flags['texture-compression'], 'lossless', ['lossless', 'jpeg-95'], '--texture-compression');
  const backend = choose(flags.backend, 'auto', ['auto', 'cpu', 'webgpu'], '--backend');
  if (flags.parts !== undefined && !flags.split) throw new Error('--parts 需要同时指定 --split');
  const selection = selectedPartIndices(flags.parts);
  if (backend === 'webgpu' && !flags.bake) throw new Error('--backend webgpu 需要同时指定 --bake');
  if (textureCompression === 'jpeg-95' && flags['no-atlas']) throw new Error('--texture-compression jpeg-95 和 --no-atlas 不能同时使用');
  if (flags.texels && flags['no-atlas']) throw new Error('--texels 和 --no-atlas 不能同时使用');
  if (flags.bake && flags['no-atlas']) throw new Error('--bake 和 --no-atlas 不能同时使用');
  if (flags.mm !== undefined && kind !== 'stl') throw new Error('--mm 只适用于 STL');
  if (kind !== 'timelapse' && [flags.fps, flags.hold, flags.duration, flags.frames].some((value) => value !== undefined)) throw new Error('--duration / --fps / --hold / --frames 只适用于延时摄影');
  if (kind === 'timelapse' && flags.split) throw new Error('延时摄影按整个工程导出');
  if (flags.duration !== undefined && (flags.fps !== undefined || flags.hold !== undefined)) {
    throw new Error('--duration 设置成片总时长，请单独使用，或改用 --fps / --hold');
  }
  const texels = numberFlag(flags.texels, '--texels', 1, 32, true);
  const bevel = numberFlag(flags.bevel, '--bevel', 0, 0.25);
  const samples = numberFlag(flags.samples, '--samples', 1, 65536, true);
  const bounces = numberFlag(flags.bounces, '--bounces', 1, 64, true);
  const mm = numberFlag(flags.mm, '--mm', 0.1, 100);
  const glbOptions = { texels, noAtlas: Boolean(flags['no-atlas']), bake: Boolean(flags.bake), bevel, samples, bounces, backend, textureCompression };
  const text = readScene(paths);
  const json = parseJson(text, paths.scene);
  const started = Date.now();
  await usingHarness(async (harness) => {
    const { parseProject, serializeProject } = await harness.load('/src/core/serialize.ts');
    const scene = parseProject(json);
    if (kind === 'timelapse') {
      const { encodeTimelapse } = await import('./timelapse.mjs');
      const { frameFileName, planTimelapseDuration } = await harness.load('/src/core/timelapse.ts');
      const durationPlan = flags.duration === undefined ? undefined
        : planTimelapseDuration(scene.timelapse?.length ?? 0, Number(flags.duration));
      const fps = durationPlan?.fps ?? numberFlag(flags.fps, '--fps', 1, 24, true) ?? 4;
      const hold = durationPlan ? 0 : numberFlag(flags.hold, '--hold', 0, 60) ?? 2;
      const target = path.resolve(flags.out ?? path.join(paths.exports, `${basename(scene.name)}-timelapse.mp4`));
      const frameDir = flags.frames === undefined ? undefined : path.resolve(flags.frames);
      const bytes = encodeTimelapse({ frames: scene.timelapse, target, frameDir, frameFileName, fps, hold, durationPlan });
      output(flags, {
        ok: true, file: relativeToRoot(target), bytes, frames: scene.timelapse.length, fps, hold,
        ...(durationPlan && { duration: durationPlan.duration, videoFrames: durationPlan.totalFrames }),
        frameDir: frameDir && relativeToRoot(frameDir),
      }, `已导出 ${relativeToRoot(target)} · ${scene.timelapse.length} 张 PNG · ${fps} 帧/秒${durationPlan ? ` · ${Number(durationPlan.duration.toFixed(3))} 秒` : ''}`);
      return;
    }
    const islandExport = flags.split || kind !== 'pixel3d' ? await harness.load('/src/core/export/splitIslands.ts') : null;
    islandExport?.assertMarkerExportIsland(scene);
    if (flags.split) {
      const { splitProjectByIslands, formatSplitFilename } = islandExport;
      const parts = splitProjectByIslands(scene, selection);
      if (!parts.length) throw new Error('场景里还没有体素，无法拆件导出');
      const { dir, base, ext } = resolveSplitTarget(flags, paths, json.name, kind);
      const results = [];
      let totalBytes = 0;
      for (const part of parts) {
        const partFile = path.join(dir, formatSplitFilename(base, part.tag, '', ext));
        if (partFile.toLowerCase() === paths.scene.toLowerCase()) throw new Error('--out 不能覆盖工程源文件');
        let item = {
          index: part.index,
          tag: part.tag,
          voxels: part.voxelCount,
          bounds: part.bounds,
          file: relativeToRoot(partFile),
        };
        if (kind === 'pixel3d') {
          const partText = JSON.stringify(serializeProject(part.project), null, 2) + '\n';
          atomicWrite(partFile, partText);
          item.bytes = Buffer.byteLength(partText);
        } else if (kind === 'stl') {
          const { exportStl } = await harness.load('/src/core/export/stl.ts');
          const { buffer, stats } = exportStl(part.project, { mmPerVoxel: mm });
          atomicWrite(partFile, Buffer.from(buffer));
          item = { ...item, ...stats, bytes: buffer.byteLength };
        } else {
          const glbResult = await exportSingleGlb(harness, part.project, partFile, glbOptions);
          item = { ...item, ...glbResult };
        }
        totalBytes += item.bytes;
        results.push(item);
      }
      const data = {
        ok: true,
        kind,
        split: true,
        count: results.length,
        revision: hash(text),
        totalBytes,
        elapsedMs: Date.now() - started,
        parts: results,
      };
      const lines = results.map((item) => {
        const status = item.validation ? ` · 校验 ${item.validation.errors} 错 / ${item.validation.warnings} 警` : '';
        return `  [${item.tag}] ${item.file} · ${item.voxels} 体素 · ${(item.bytes / 1024).toFixed(1)} KB${status}${atlasBackendStatus(item.atlas)}`;
      });
      output(flags, data, `已自动拆件并导出 ${results.length} 个 ${kind.toUpperCase()}（共 ${(totalBytes / 1024 / 1024).toFixed(2)} MiB · ${data.elapsedMs} ms）\n${lines.join('\n')}`);
      return;
    }
    const file = flags.out === undefined ? path.join(paths.exports, `${basename(json.name)}.${kind === 'pixel3d' ? 'pixel3d.json' : kind}`) : path.resolve(flags.out);
    if (file.toLowerCase() === paths.scene.toLowerCase()) throw new Error('--out 不能覆盖工程源文件');
    let data = { ok: true, kind, file: relativeToRoot(file), revision: hash(text) };
    if (kind === 'pixel3d') {
      atomicWrite(file, text);
      data.bytes = Buffer.byteLength(text);
    } else if (kind === 'stl') {
      const { exportStl } = await harness.load('/src/core/export/stl.ts');
      const { buffer, stats } = exportStl(scene, { mmPerVoxel: mm });
      data = { ...data, ...stats, bytes: buffer.byteLength };
      atomicWrite(file, Buffer.from(buffer));
    } else {
      const glbResult = await exportSingleGlb(harness, scene, file, glbOptions);
      data = { ...data, ...glbResult };
    }
    data.elapsedMs = Date.now() - started;
    const status = data.validation ? ` · GLB 校验 ${data.validation.errors} 错误 / ${data.validation.warnings} 警告` : '';
    output(flags, data, `已导出 ${data.file} · ${(data.bytes / 1024 / 1024).toFixed(2)} MiB${status}${atlasBackendStatus(data.atlas)}`);
  });
}

async function verify(flags, paths) {
  const { inspectGlb } = await import('./render.mjs');
  const dir = outDir(flags, paths.exports);
  const file = flags.file === undefined
    ? path.join(paths.exports, `${basename(parseJson(readScene(paths), paths.scene).name)}.glb`)
    : path.resolve(flags.file);
  const info = statSync(file);
  if (!info.isFile() || info.size > 256 * 1024 * 1024) throw new Error('verify 需要不超过 256 MiB 的 GLB 文件');
  const bytes = readFileSync(file);
  const validation = await validateGlb(bytes, file);
  await usingHarness(async (harness) => {
    const result = await inspectGlb({ harness, glbFile: file, outDir: dir, ...await cameraOptions(harness, flags, ['hero', 'closeup']) });
    const data = { ok: true, file: relativeToRoot(file), sha256: hash(bytes), validation, ...result.summary,
      views: result.views.map(({ file: image, ...rest }) => ({ ...rest, file: relativeToRoot(image) })),
      browserMessages: result.messages, elapsedMs: result.elapsedMs };
    const report = path.join(dir, 'glb-report.json');
    writeReport(report, data);
    output(flags, { ...data, report: relativeToRoot(report) }, `已回读 ${data.file} · ${data.size.join('×')} · ${data.triangles.toLocaleString('zh-CN')} 三角形 · ${data.views.length} 张视图\n报告 ${relativeToRoot(report)}`);
  }, { browser: true });
}

async function history(flags, paths) {
  const action = choose(flags.action, 'list', ['list', 'undo', 'redo', 'restore'], '--action');
  const step = numberFlag(flags.step, '--step', 1, Number.MAX_SAFE_INTEGER, true);
  if (action === 'list') {
    if (step !== undefined) throw new Error('--step 仅适用于 restore');
    const snapshots = listHistory(paths).map(({ file, ...rest }) => ({ ...rest, file: relativeToRoot(file) }));
    output(flags, { ok: true, snapshots, limit: HISTORY_LIMIT }, snapshots.length ? snapshots.map(({ index, label, file }) => `${padding(index)} · ${label} · ${file}`).join('\n') : '暂无历史快照');
    return;
  }
  if (action === 'restore' && step === undefined) throw new Error('restore 需要 --step；上一版可用 undo');
  if (action !== 'restore' && step !== undefined) throw new Error('--step 仅适用于 restore');
  await usingHarness(async (harness) => {
    const { readProject } = await harness.load('/src/agent/project.ts');
    const validate = (text) => readProject(parseJson(text, '快照'));
    const used = action === 'undo' ? undoScene(paths, validate)
      : action === 'redo' ? redoScene(paths, validate) : restoreSnapshot(paths, step, validate);
    if (!used) throw new Error(action === 'redo' ? '没有可重做的快照' : '没有可恢复的快照');
    output(flags, { ok: true, step: used.index, file: relativeToRoot(used.file), scene: relativeToRoot(paths.scene) }, `已恢复 ${padding(used.index)} · ${relativeToRoot(paths.scene)}`);
  });
}

async function help(flags) {
  if (flags.ops) {
    await usingHarness(async (harness) => {
      const { OP_CATALOG } = await harness.load('/src/agent/ops.ts');
      output(flags, { ok: true, ops: OP_CATALOG }, OP_CATALOG.map(({ op, what, args }) => `${op.padEnd(14)} ${what}  ${args}`).join('\n'));
    });
    return;
  }
  const selected = normalizeCommand(flags.command);
  const { index, notes, text } = describeCli(commands, common, selected);
  output(flags, { ok: true, commands: index.map(({ name }) => name), index, notes, defaultProject: relativeToRoot(DEFAULT_PROJECT) }, text);
}

function normalizeCommand(command) {
  return command === 'batch' ? 'apply' : command === 'render' ? 'preview' : command;
}

try {
  let command = args.shift() ?? 'help';
  if (command === '--help' || command === '-h') command = 'help';
  command = normalizeCommand(command);
  if (!Object.hasOwn(commands, command)) throw new Error(`未知命令 ${command}。运行 help 查看接口`);
  const [run, options] = commands[command];
  const { values } = parseArgs({ args, options: { ...common, ...options, help: { ...BOOL, short: 'h' } } });
  if (values.help) await help({ json: values.json, command });
  else await run(values, projectPaths(values.project));
} catch (error) {
  output({ json: asJson }, { ok: false, error: error.message }, `错误：${error.message}`);
  process.exitCode = 1;
}
