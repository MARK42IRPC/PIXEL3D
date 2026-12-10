import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error Workspace is shared with the JS-only headless CLI.
import { HISTORY_LIMIT, commitScene, listHistory, projectPaths, readScene, redoScene, restoreSnapshot, undoScene } from '../tools/agent/workspace.mjs';

const cleanups: string[] = [];
const serialize = (name: string) => `${JSON.stringify({ name }, null, 2)}\n`;
const validate = (text: string) => {
  if (typeof JSON.parse(text).name !== 'string') throw new Error('Invalid scene');
};

function workspace() {
  const dir = mkdtempSync(path.join(tmpdir(), 'pixel3d-history-'));
  cleanups.push(dir);
  const paths = projectPaths(dir);
  const current = () => readScene(paths, true);
  const commit = (name: string) => commitScene(paths, current(), { name }, 'apply');
  const undo = () => undoScene(paths, validate);
  const redo = () => redoScene(paths, validate);
  const restore = (step: number) => restoreSnapshot(paths, step, validate);
  return { paths, current, commit, undo, redo, restore };
}

afterEach(() => {
  for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('headless workspace history', () => {
  it('undoes beyond duplicate contents and preserves the newest scene for redo', () => {
    const w = workspace();
    expect(w.commit('A')).toBeNull();
    w.commit('A');
    w.commit('B');
    w.commit('C');
    expect(w.undo().index).toBe(3);
    expect(w.current()).toBe(serialize('B'));
    expect(w.undo().index).toBe(2);
    expect(w.current()).toBe(serialize('A'));
    expect(w.undo().index).toBe(1);
    expect(w.current()).toBe(serialize('A'));
    expect(w.undo()).toBeNull();
    expect(w.redo()).not.toBeNull();
    expect(w.current()).toBe(serialize('A'));
    expect(w.redo()).not.toBeNull();
    expect(w.current()).toBe(serialize('B'));
    expect(w.redo()).not.toBeNull();
    expect(w.current()).toBe(serialize('C'));
    expect(w.redo()).toBeNull();
  });

  it('treats explicit restore as a reversible branch, and a new commit clears redo', () => {
    const w = workspace();
    w.commit('A'); w.commit('B'); w.commit('C');
    expect(w.restore(1).index).toBe(1);
    expect(w.current()).toBe(serialize('A'));
    expect(w.redo()).toBeNull();
    w.undo();
    expect(w.current()).toBe(serialize('C'));
    w.redo();
    expect(w.current()).toBe(serialize('A'));
    w.undo();
    w.commit('D');
    expect(w.redo()).toBeNull();
    w.undo();
    expect(w.current()).toBe(serialize('C'));
    w.redo();
    expect(w.current()).toBe(serialize('D'));
    w.undo();
    expect(w.restore(2).index).toBe(2);
    expect(w.current()).toBe(serialize('B'));
    expect(w.redo()).toBeNull();
  });

  it('imports numbered legacy snapshots and can redo to the pre-migration live scene', () => {
    const w = workspace();
    mkdirSync(w.paths.history);
    writeFileSync(path.join(w.paths.history, '0002-apply.json'), serialize('A'));
    writeFileSync(path.join(w.paths.history, '0005-init.json'), serialize('B'));
    writeFileSync(w.paths.scene, serialize('Live'));
    expect(w.redo()).toBeNull();
    expect(restoreSnapshot(w.paths, undefined, validate).index).toBe(5);
    expect(w.undo().index).toBe(2);
    w.redo();
    expect(w.current()).toBe(serialize('B'));
    expect(w.redo().index).toBe(6);
    expect(w.current()).toBe(serialize('Live'));
  });

  it('rejects lock conflicts, stale edits, invalid targets and missing references safely', () => {
    const w = workspace();
    w.commit('A'); w.commit('B');
    const snapshot = listHistory(w.paths)[0].file;
    const lock = path.join(w.paths.dir, '.pixel3d-write.lock');
    const meta = path.join(w.paths.history, '.pixel3d-history.json');
    const state = readFileSync(meta, 'utf8');
    writeFileSync(lock, 'occupied');
    expect(w.undo).toThrow(/写事务/);
    expect(w.redo).toThrow(/写事务/);
    expect(() => w.restore(1)).toThrow(/写事务/);
    expect(() => w.commit('C')).toThrow(/写事务/);
    expect(readFileSync(lock, 'utf8')).toBe('occupied');
    unlinkSync(lock);
    expect(() => commitScene(w.paths, serialize('A'), { name: 'stale' }, 'apply')).toThrow(/另一命令/);
    expect(w.restore(999)).toBeNull();
    expect(() => w.restore(0)).toThrow(/正整数/);
    writeFileSync(snapshot, '{}');
    expect(w.undo).toThrow('Invalid scene');
    expect(() => w.restore(1)).toThrow('Invalid scene');
    unlinkSync(snapshot);
    expect(w.undo).toThrow(/快照缺失/);
    expect(w.current()).toBe(serialize('B'));
    expect(readFileSync(meta, 'utf8')).toBe(state);
    expect(existsSync(lock)).toBe(false);
    writeFileSync(snapshot, serialize('A'));
    w.undo();
    expect(w.current()).toBe(serialize('A'));
  });

  it('recovers a pending switch both before and after the scene changes', () => {
    const w = workspace();
    w.commit('A'); w.commit('B');
    const meta = path.join(w.paths.history, '.pixel3d-history.json');
    const before = JSON.parse(readFileSync(meta, 'utf8'));
    const after = { hash: createHash('sha256').update(serialize('A')).digest('hex'), lastIndex: 2, undo: [], redo: [2] };
    const checkpoint = '0002-undo.json';
    const file = path.join(w.paths.history, checkpoint);
    const pending = { ...before, pending: { after, checkpoint } };
    writeFileSync(meta, JSON.stringify(pending));
    writeFileSync(file, serialize('B'));
    expect(w.redo()).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect(JSON.parse(readFileSync(meta, 'utf8'))).toEqual(before);
    writeFileSync(meta, JSON.stringify(pending));
    writeFileSync(file, serialize('B'));
    writeFileSync(w.paths.scene, serialize('A'));
    expect(w.redo().index).toBe(2);
    expect(w.current()).toBe(serialize('B'));
  });

  it('caps retained snapshots while keeping the whole active undo and redo paths', () => {
    const w = workspace();
    for (let i = 0; i <= HISTORY_LIMIT + 2; i++) w.commit(String(i));
    expect(listHistory(w.paths)).toHaveLength(HISTORY_LIMIT);
    for (let i = 0; i < HISTORY_LIMIT; i++) expect(w.undo()).not.toBeNull();
    expect(w.current()).toBe(serialize('2'));
    expect(w.undo()).toBeNull();
    for (let i = 0; i < HISTORY_LIMIT; i++) expect(w.redo()).not.toBeNull();
    expect(w.current()).toBe(serialize(String(HISTORY_LIMIT + 2)));
    expect(w.redo()).toBeNull();
    expect(listHistory(w.paths)).toHaveLength(HISTORY_LIMIT);
  });
});