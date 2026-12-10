import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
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
  try {
    if (!lstatSync(paths.history).isDirectory()) throw new Error(`需要普通历史目录：${paths.history}`);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const entries = readdirSync(paths.history, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isFile()) return [];
    const match = HISTORY_NAME.exec(entry.name);
    if (!match || !validIndex(Number(match[1]))) return [];
    return [{ index: Number(match[1]), label: match[2], file: path.join(paths.history, entry.name) }];
  }).sort((a, b) => a.index - b.index);
  if (entries.some((entry, offset) => offset > 0 && entry.index === entries[offset - 1].index)) {
    throw new Error('历史快照序号重复，请检查历史目录');
  }
  return entries;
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

const validIndex = (index) => Number.isSafeInteger(index) && index > 0;
const fingerprint = (text) => text === null ? null : createHash('sha256').update(text).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;
const stateError = () => new Error('历史状态损坏，请检查工程历史记录');
const metaFile = (paths) => path.join(paths.history, '.pixel3d-history.json');

function validState(state) {
  if (!state || !Array.isArray(state.undo) || !Array.isArray(state.redo)
      || (state.hash !== null && !(typeof state.hash === 'string' && hashPattern.test(state.hash)))
      || !(state.lastIndex === 0 || validIndex(state.lastIndex))) return false;
  const indexes = [...state.undo, ...state.redo];
  return indexes.length <= HISTORY_LIMIT && new Set(indexes).size === indexes.length
    && indexes.every((index) => validIndex(index) && index <= state.lastIndex);
}

function saveState(paths, state) {
  writeReport(metaFile(paths), { version: 1, state });
}

function removeCheckpoint(file) {
  try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function readHistoryState(paths, current, entries) {
  const hash = fingerprint(current);
  let stored;
  try {
    if (!lstatSync(metaFile(paths)).isFile()) throw stateError();
    stored = parseJson(readText(metaFile(paths), 128 * 1024), '历史状态');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Older builds had no cursor. If the live scene matches a numbered
    // checkpoint, use the newest matching position as the best available hint.
    const capped = entries.slice(-HISTORY_LIMIT);
    const at = current === null ? -1 : capped.findLastIndex((entry) => readText(entry.file) === current);
    return {
      hash, lastIndex: entries.at(-1)?.index ?? 0,
      undo: (at === -1 ? capped : capped.slice(0, at)).map((entry) => entry.index),
      redo: (at === -1 ? [] : capped.slice(at + 1).reverse()).map((entry) => entry.index),
    };
  }
  if (stored?.version !== 1 || !validState(stored.state)) throw stateError();
  let state = stored.state;
  if (stored.pending !== undefined) {
    const { after, checkpoint } = stored.pending ?? {};
    if (!validState(after)) throw stateError();
    const match = typeof checkpoint === 'string' && HISTORY_NAME.exec(checkpoint);
    if (checkpoint !== null && (!match || Number(match[1]) !== after.lastIndex
        || after.lastIndex <= state.lastIndex
        || ![...after.undo, ...after.redo].includes(after.lastIndex))) throw stateError();
    if (state.hash === hash) {
      if (match) {
        const file = path.join(paths.history, checkpoint);
        removeCheckpoint(file);
        const at = entries.findIndex((entry) => entry.file === file);
        if (at >= 0) entries.splice(at, 1);
      }
    } else if (after.hash === hash) {
      state = after;
    } else {
      throw new Error('工程场景与待恢复的历史事务不匹配，未修改文件');
    }
    assertReferences(state, entries);
    saveState(paths, state);
  } else if (state.hash !== hash) {
    throw new Error('工程场景已在历史事务外被修改，未修改文件');
  } else {
    assertReferences(state, entries);
  }
  return state;
}

function assertReferences(state, entries) {
  const available = new Set(entries.map((entry) => entry.index));
  if ([...state.undo, ...state.redo].some((index) => !available.has(index))) {
    throw new Error('历史记录引用的快照缺失，未切换场景');
  }
}

function nextCheckpoint(paths, state, entries, label) {
  const index = Math.max(state.lastIndex, entries.at(-1)?.index ?? 0) + 1;
  if (!validIndex(index)) throw new Error('历史快照序号已用尽');
  const safeLabel = String(label).replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'apply';
  return { index, label: safeLabel, file: path.join(paths.history, `${String(index).padStart(4, '0')}-${safeLabel}.json`) };
}

function pruneHistory(state, entries) {
  const active = new Set([...state.undo, ...state.redo]);
  const excess = Math.max(0, entries.length - HISTORY_LIMIT);
  for (const entry of entries.filter(({ index }) => !active.has(index)).slice(0, excess)) {
    try { unlinkSync(entry.file); } catch { /* Retry pruning locked archives after the next write. */ }
  }
}

/** Stage a journal before writing either the checkpoint or the live scene.
 *  An interrupted update can be resolved from the live scene hash; equal-content
 *  transitions commit only at the metadata rename, not at a scene rewrite. */
function switchScene(paths, current, text, before, after, entries, checkpoint = null) {
  writeReport(metaFile(paths), {
    version: 1, state: before, pending: { after, checkpoint: checkpoint ? path.basename(checkpoint.file) : null },
  });
  let sceneChanged = false;
  try {
    if (checkpoint) atomicWrite(checkpoint.file, current);
    if (before.hash !== after.hash) {
      atomicWrite(paths.scene, text);
      sceneChanged = true;
    }
    saveState(paths, after);
  } catch (error) {
    if (sceneChanged) return; // The journal still describes the committed scene. Retry finalizing on the next write.
    try {
      if (checkpoint) removeCheckpoint(checkpoint.file);
      saveState(paths, before);
    } catch { /* Preserve the pending record for recovery if rollback could not finish. */ }
    throw error;
  }
  pruneHistory(after, checkpoint ? [...entries, checkpoint] : entries);
}

function writeRevision(paths, current, text, label, entries, before) {
  const checkpoint = current === null ? null : nextCheckpoint(paths, before, entries, label);
  const undo = checkpoint ? [...before.undo, checkpoint.index] : before.undo;
  const after = {
    hash: fingerprint(text), lastIndex: checkpoint?.index ?? before.lastIndex,
    undo: undo.slice(-HISTORY_LIMIT), redo: [],
  };
  switchScene(paths, current, text, before, after, entries, checkpoint);
  return checkpoint;
}

export function commitScene(paths, expected, projectFile, label) {
  const text = JSON.stringify(projectFile, null, 2) + '\n';
  if (Buffer.byteLength(text) > MAX_SCENE_BYTES) throw new Error('工程超过 64 MiB，请拆分场景');
  return withWriteLock(paths, () => {
    const current = readScene(paths, true);
    if (current !== expected) throw new Error('建模期间工程已被另一命令修改，请基于新版本重试');
    const entries = listHistory(paths);
    const before = readHistoryState(paths, current, entries);
    const checkpoint = writeRevision(paths, current, text, label, entries, before);
    return checkpoint && { index: checkpoint.index, file: checkpoint.file };
  });
}

function moveHistory(paths, validate, direction) {
  return withWriteLock(paths, () => {
    const current = readScene(paths, true);
    const entries = listHistory(paths);
    const before = readHistoryState(paths, current, entries);
    const target = before[direction].at(-1);
    if (current === null || target === undefined) return null;
    const entry = entries.find(({ index }) => index === target);
    const text = readText(entry.file);
    validate(text);
    const checkpoint = nextCheckpoint(paths, before, entries, direction);
    const opposite = direction === 'undo' ? 'redo' : 'undo';
    const after = {
      ...before, hash: fingerprint(text), lastIndex: checkpoint.index,
      [direction]: before[direction].slice(0, -1), [opposite]: [...before[opposite], checkpoint.index],
    };
    switchScene(paths, current, text, before, after, entries, checkpoint);
    return entry;
  });
}

export const undoScene = (paths, validate) => moveHistory(paths, validate, 'undo');
export const redoScene = (paths, validate) => moveHistory(paths, validate, 'redo');

export function restoreSnapshot(paths, index, validate) {
  if (index === undefined) return undoScene(paths, validate);
  if (!validIndex(index)) throw new Error('快照序号必须为正整数');
  return withWriteLock(paths, () => {
    const current = readScene(paths, true);
    const entries = listHistory(paths);
    const before = readHistoryState(paths, current, entries);
    const entry = entries.find((item) => item.index === index);
    if (!entry) return null;
    const text = readText(entry.file);
    validate(text);
    if (current !== text) writeRevision(paths, current, text, 'restore', entries, before);
    return entry;
  });
}
