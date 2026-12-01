import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './harness.mjs';

export const DEFAULT_PROJECT = path.join(ROOT, 'artifacts', 'agent', 'scene');
export const HISTORY_LIMIT = 20;
export const MAX_SCENE_BYTES = 64 * 1024 * 1024;
const HISTORY_NAME = /^(\d{4,})-([a-z0-9_-]{1,40})\.json$/i;

export function projectPaths(project = DEFAULT_PROJECT) {
  const dir = path.resolve(project);
  return {
    dir,
    scene: path.join(dir, 'scene.pixel3d.json'),
    history: path.join(dir, 'history'),
    preview: path.join(dir, 'preview'),
    exports: path.join(dir, 'exports'),
  };
}

export function readText(file, maxBytes = MAX_SCENE_BYTES) {
  const info = statSync(file);
  if (!info.isFile()) throw new Error(`需要普通文件：${file}`);
  if (info.size > maxBytes) throw new Error(`文件超过 ${maxBytes / (1024 * 1024)} MiB：${file}`);
  return readFileSync(file, 'utf8');
}

export function readScene(paths, optional = false) {
  try {
    return readText(paths.scene);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (optional) return null;
    throw new Error(`找不到工程 ${paths.scene}，请先运行 init 或 apply`);
  }
}

export function parseJson(text, label) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`${label} 的 JSON 无法解析：${error.message}`);
  }
}

/** Stage and rename in one directory, so readers always see a complete file. */
export function atomicWrite(file, data) {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.pixel3d-${randomUUID()}.tmp`);
  let created = false;
  try {
    const fd = openSync(temp, 'wx');
    created = true;
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
    created = false;
  } finally {
    if (created) unlinkSync(temp);
  }
}

export function writeText(file, text) {
  atomicWrite(file, text);
}

export function writeReport(file, report) {
  atomicWrite(file, JSON.stringify(report, null, 2) + '\n');
}

export function writeBase64Png(target, dataUrl) {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) throw new Error('接触表不是 PNG');
  atomicWrite(target, Buffer.from(dataUrl.slice(prefix.length), 'base64'));
}

export function listHistory(paths) {
  if (!existsSync(paths.history)) return [];
  return readdirSync(paths.history, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isFile()) return [];
    const match = HISTORY_NAME.exec(entry.name);
    if (!match || !Number.isSafeInteger(Number(match[1]))) return [];
    return [{ index: Number(match[1]), label: match[2], file: path.join(paths.history, entry.name) }];
  }).sort((a, b) => a.index - b.index);
}

/** Hold the lock only for the compare, checkpoint and rename. */
function withWriteLock(paths, action) {
  mkdirSync(paths.dir, { recursive: true });
  const lock = path.join(paths.dir, '.pixel3d-write.lock');
  let fd;
  try {
    fd = openSync(lock, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`工程有一个写事务正在进行：${lock}`);
    throw error;
  }
  try {
    return action();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

export function commitScene(paths, expected, projectFile, label) {
  const text = JSON.stringify(projectFile, null, 2) + '\n';
  if (Buffer.byteLength(text) > MAX_SCENE_BYTES) throw new Error('工程超过 64 MiB，请拆分场景');
  return withWriteLock(paths, () => {
    const current = readScene(paths, true);
    if (current !== expected) throw new Error('建模期间工程已被另一命令修改，请基于新版本重试');
    let checkpoint = null;
    if (current !== null) {
      const entries = listHistory(paths);
      const safeLabel = String(label).replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'apply';
      const index = (entries.at(-1)?.index ?? 0) + 1;
      const file = path.join(paths.history, `${String(index).padStart(4, '0')}-${safeLabel}.json`);
      atomicWrite(file, current);
      checkpoint = { index, file };
    }
    atomicWrite(paths.scene, text);
    const entries = listHistory(paths);
    for (const entry of entries.slice(0, Math.max(0, entries.length - HISTORY_LIMIT))) {
      // Only prune regular files that matched this project's checkpoint format.
      try { unlinkSync(entry.file); } catch { /* A locked checkpoint can be pruned on the next commit. */ }
    }
    return checkpoint;
  });
}

export function restoreSnapshot(paths, index, validate) {
  return withWriteLock(paths, () => {
    const current = readScene(paths, true);
    const entries = listHistory(paths);
    if (index !== undefined) {
      const entry = entries.find((item) => item.index === index);
      if (!entry) return null;
      const text = readText(entry.file);
      validate(text);
      atomicWrite(paths.scene, text);
      return entry;
    }
    // When the current scene is an older checkpoint, continue from its position
    // rather than restoring the latest checkpoint a second time.
    const snapshots = entries.reverse().map((entry) => ({ ...entry, text: readText(entry.file) }));
    const currentIndex = snapshots.findIndex((entry) => entry.text === current);
    const entry = snapshots.slice(currentIndex + 1).find((candidate) => candidate.text !== current);
    if (!entry) return null;
    validate(entry.text);
    atomicWrite(paths.scene, entry.text);
    return { index: entry.index, label: entry.label, file: entry.file };
  });
}
