import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'tools', 'agent', 'cli.mjs');

function runFailed(project: string, ...args: string[]) {
  try {
    run(project, ...args);
  } catch (error: unknown) {
    if (!(error instanceof Error) || !('stdout' in error)) throw error;
    return JSON.parse(String(error.stdout));
  }
  throw new Error(`Expected command to fail: ${args.join(' ')}`);
}

function run(project: string, ...args: string[]): string {
  return execFileSync(process.execPath, [cli, ...args, '--project', project, '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
  });
}

describe('headless CLI workspace transaction', () => {
  it('dry-runs a patch, rejects an invalid batch without touching disk, then commits and undoes', () => {
    const parent = mkdtempSync(path.join(tmpdir(), 'pixel3d-agent-'));
    const project = path.join(parent, '工程 with spaces');
    try {
      const init = JSON.parse(run(project, 'init', '--name', '测试工程'));
      expect(init).toMatchObject({ ok: true, name: '测试工程', voxels: 0 });
      const scene = path.join(project, 'scene.pixel3d.json');
      const original = readFileSync(scene, 'utf8');

      const ops = path.join(parent, 'batch.json');
      writeFileSync(ops, JSON.stringify({
        name: '测试工程',
        materials: [{ name: 'test_amber', baseColor: '#c08040', metallic: 0.2, roughness: 0.4 }],
        ops: [
          { op: 'box', a: [-1, 0, -1], b: [1, 0, 1], mat: 'grass_mid' },
          { op: 'box', a: [0, 1, 0], b: [0, 1, 0], mat: 'test_amber' },
        ],
      }));
      const dry = JSON.parse(run(project, 'apply', '--file', ops, '--dry-run', '--capture'));
      expect(dry).toMatchObject({ ok: true, dryRun: true, before: 0, voxels: 10, captured: 0 });
      expect(readFileSync(scene, 'utf8')).toBe(original);

      const invalid = path.join(parent, 'invalid.json');
      writeFileSync(invalid, JSON.stringify([{ op: 'box', a: [0, 0, 0], b: [200, 200, 200], mat: 'stone' }]));
      let failed;
      try {
        execFileSync(process.execPath, [cli, 'apply', '--file', invalid, '--project', project, '--json'], {
          cwd: root, encoding: 'utf8', timeout: 30_000,
        });
      } catch (error: unknown) {
        if (!(error instanceof Error) || !('stdout' in error)) throw error;
        failed = JSON.parse(String((error as Error & { stdout: string }).stdout));
      }
      expect(failed).toMatchObject({ ok: false, errorIndex: 0 });
      expect(readFileSync(scene, 'utf8')).toBe(original);

      const committed = JSON.parse(run(project, 'apply', '--file', ops));
      expect(committed).toMatchObject({ ok: true, before: 0, voxels: 10, delta: 10 });
      expect(committed.snapshot.step).toBe(1);
      const inspect = JSON.parse(run(project, 'inspect'));
      expect(inspect.stats.voxels).toBe(10);
      expect(inspect.settings).toEqual({ voxelSizeMm: 1, connectivity: 'faces', symmetryMode: 'odd', originMode: 'odd' });

      const added = path.join(parent, 'patch.json');
      writeFileSync(added, JSON.stringify([{ op: 'box', a: [8, 0, 8], b: [8, 0, 8], mat: 'grass_mid', capture: false }]));
      const patch = JSON.parse(run(project, 'apply', '--file', added, '--capture'));
      expect(patch).toMatchObject({ ok: true, before: 10, voxels: 11, captured: 0 });
      expect(patch.snapshot.step).toBe(2);
      const undo = JSON.parse(run(project, 'history', '--action', 'undo'));
      expect(undo).toMatchObject({ ok: true, step: 2 });
      expect(JSON.parse(run(project, 'inspect')).stats.voxels).toBe(10);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 45_000);

  it('applies, inspects, exports and undoes project rules and scene marker patches', () => {
    const project = mkdtempSync(path.join(tmpdir(), 'pixel3d-marker-cli-'));
    const scene = path.join(project, 'scene.pixel3d.json');
    const ops = path.join(project, 'patch.json');
    const origin = [0, 0, 0];
    const mirrorOrigin = [3, 0, 0];
    const cell = [1, 1, 0];
    const anchor = [1, 0, -1];
    const settings = { connectivity: 'faces', symmetryMode: 'even', originMode: 'even', voxelSizeMm: 2.5 };
    const markers = { origin, mirrorOrigin, empties: [{ name: 'Mount', cell, forward: [0, 0, 1], rotation: [0, 33.5, -90], anchor }] };
    const inspect = () => JSON.parse(run(project, 'inspect', '--markers'));
    const patch = (batch: unknown) => writeFileSync(ops, JSON.stringify(batch));
    try {
      patch([
        { op: 'setProjectSettings', ...settings }, { op: 'setOrigin', cell: origin }, { op: 'setMirrorOrigin', cell: mirrorOrigin },
        { op: 'placeEmpty', cell, anchor }, { op: 'editEmpty', cell, name: 'Mount', rotation: [0, 33.5, -90] },
      ]);
      const dry = JSON.parse(run(project, 'apply', '--file', ops, '--dry-run'));
      expect(dry).toMatchObject({ ok: true, dryRun: true, voxels: 0, settings, markers });
      expect(JSON.parse(run(project, 'apply', '--file', ops))).toMatchObject({ ok: true, settings, markers });
      expect(inspect()).toMatchObject({ settings, markers });
      const saved = readFileSync(scene, 'utf8');
      expect(readFileSync(path.resolve(root, JSON.parse(run(project, 'export', '--kind', 'pixel3d')).file), 'utf8')).toBe(saved);
      expect(runFailed(project, 'export', '--kind', 'glb', '--bake')).toMatchObject({ ok: false, error: expect.stringContaining('当前没有体素') });
      patch([{ op: 'clearOrigin' }, { op: 'setMirrorOrigin', cell }]);
      expect(runFailed(project, 'apply', '--file', ops)).toMatchObject({ ok: false, errorIndex: 1 });
      expect(readFileSync(scene, 'utf8')).toBe(saved);
      patch([{ op: 'box', a: origin, b: origin, mat: 'stone' }, { op: 'box', a: cell, b: cell, mat: 'stone' }]);
      expect(JSON.parse(run(project, 'apply', '--file', ops, '--fresh'))).toMatchObject({ ok: true, voxels: 2, settings, markers });
      expect(runFailed(project, 'export', '--kind', 'stl')).toMatchObject({ ok: false, error: expect.stringContaining('当前有多个孤岛') });
      expect(runFailed(project, 'export', '--kind', 'pixel3d', '--split')).toMatchObject({ ok: false, error: expect.stringContaining('当前有多个孤岛') });
      patch([{ op: 'setProjectSettings', connectivity: 'edges' }]);
      expect(JSON.parse(run(project, 'apply', '--file', ops))).toMatchObject({ ok: true, settings: { ...settings, connectivity: 'edges' }, markers });
      expect(JSON.parse(run(project, 'export', '--kind', 'stl'))).toMatchObject({ ok: true, kind: 'stl' });
      const split = JSON.parse(run(project, 'export', '--kind', 'pixel3d', '--split'));
      expect(split).toMatchObject({ ok: true, count: 1, parts: [{ voxels: 2 }] });
      const part = JSON.parse(readFileSync(path.resolve(root, split.parts[0].file), 'utf8'));
      expect(part).toMatchObject({ settings: { ...settings, connectivity: 'edges' }, markers });
      patch([{ op: 'clearOrigin' }, { op: 'clearMirrorOrigin' }, { op: 'removeEmpty', cell }]);
      expect(JSON.parse(run(project, 'apply', '--file', ops))).toMatchObject({ ok: true, markers: { origin: null, mirrorOrigin: null, empties: [] } });
      expect(JSON.parse(run(project, 'history', '--action', 'undo')).ok).toBe(true);
      expect(inspect()).toMatchObject({ settings: { ...settings, connectivity: 'edges' }, markers });
      patch([{ op: 'box', a: [8, 0, 0], b: [8, 0, 0], mat: 'stone' }]);
      expect(JSON.parse(run(project, 'apply', '--file', ops))).toMatchObject({ ok: true, voxels: 3, markers });
      expect(runFailed(project, 'export', '--kind', 'stl')).toMatchObject({ ok: false, error: expect.stringContaining('当前有多个孤岛') });
      patch([{ op: 'setProjectSettings', connectivity: 'floating' }]);
      expect(JSON.parse(run(project, 'apply', '--file', ops))).toMatchObject({ ok: true, settings: { ...settings, connectivity: 'floating' } });
      expect(JSON.parse(run(project, 'export', '--kind', 'stl'))).toMatchObject({ ok: true });
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 60_000);
});
