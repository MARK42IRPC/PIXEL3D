import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportGlb } from '../src/core/export/glb';
import { formatSplitFilename, splitProjectByIslands } from '../src/core/export/splitIslands';
import { emptyProject } from '../src/core/serialize';
import { bakeRaytracedSurface } from '../src/render/raytrace/bake';

const require = createRequire(import.meta.url);
const { validateBytes } = require('gltf-validator') as {
  validateBytes(data: Uint8Array, options?: Record<string, unknown>): Promise<{
    issues: { numErrors: number; numWarnings: number };
  }>;
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'tools', 'agent', 'cli.mjs');

describe('splitProjectByIslands', () => {
  it('returns an empty list for an empty scene', () => {
    expect(splitProjectByIslands(emptyProject('empty'))).toEqual([]);
  });

  it('splits 6-connected islands deterministically, preserves world coordinates, and bakes each part independently', async () => {
    const project = emptyProject('multi');
    // Island A: 2x2x2 cube (8 voxels) at (0..1, 0..1, 0..1)
    for (let x = 0; x <= 1; x++) {
      for (let y = 0; y <= 1; y++) {
        for (let z = 0; z <= 1; z++) project.world.set(x, y, z, 1);
      }
    }
    // Island B: 2 voxels diagonally touching Island A at (2,2,2)-(3,2,2) -> NOT 6-connected
    project.world.set(2, 2, 2, 2);
    project.world.set(3, 2, 2, 2);
    // Island C: 1 voxel at (10, 0, 10)
    project.world.set(10, 0, 10, 3);

    const parts = splitProjectByIslands(project);
    expect(parts).toHaveLength(3);
    expect(parts.map((part) => ({ index: part.index, tag: part.tag, voxels: part.voxelCount }))).toEqual([
      { index: 1, tag: '01', voxels: 8 },
      { index: 2, tag: '02', voxels: 2 },
      { index: 3, tag: '03', voxels: 1 },
    ]);

    // Original world coordinates are preserved so parts reassemble in-place.
    expect(parts[0].bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
    expect(parts[1].bounds).toEqual({ min: [2, 2, 2], max: [3, 2, 2] });
    expect(parts[2].bounds).toEqual({ min: [10, 0, 10], max: [10, 0, 10] });
    expect(parts[1].project.world.get(2, 2, 2)).toBe(2);
    expect(parts[1].project.world.get(0, 0, 0)).toBe(0);
    expect(parts[2].project.world.get(10, 0, 10)).toBe(3);

    // Every split island bakes cleanly and validates with 0 errors/warnings.
    for (const part of parts) {
      const baked = bakeRaytracedSurface(part.project, {
        texelsPerFace: 4,
        samplesPerPoint: 8,
        edgeBevel: 0.25,
      });
      const buffer = exportGlb(part.project, part.project.name, { baked });
      const report = await validateBytes(new Uint8Array(buffer), {
        uri: formatSplitFilename('multi', part.tag, '-baked', 'glb'),
      });
      expect(report.issues.numErrors).toBe(0);
      expect(report.issues.numWarnings).toBe(0);
    }
  });

  it('pads sequence tags to 3 digits when there are 100 or more islands', () => {
    const project = emptyProject('many');
    for (let i = 0; i < 105; i++) {
      project.world.set(i * 2, 0, 0, 1);
    }
    const parts = splitProjectByIslands(project);
    expect(parts).toHaveLength(105);
    expect(parts[0].tag).toBe('001');
    expect(parts[9].tag).toBe('010');
    expect(parts[104].tag).toBe('105');
  });

  it('exports split baked GLBs sequentially through the headless CLI --split option', () => {
    const parent = mkdtempSync(path.join(tmpdir(), 'pixel3d-split-'));
    const project = path.join(parent, 'scene');
    try {
      const batch = path.join(parent, 'ops.json');
      writeFileSync(batch, JSON.stringify({
        name: '多孤岛测试',
        ops: [
          { op: 'box', a: [0, 0, 0], b: [2, 2, 2], mat: 'stone' },
          { op: 'box', a: [8, 0, 0], b: [9, 1, 1], mat: 'grass_mid' },
          { op: 'box', a: [16, 2, 0], b: [16, 2, 0], mat: 'flower_red' },
        ],
      }));
      execFileSync(process.execPath, [cli, 'apply', '--project', project, '--file', batch, '--json'], {
        cwd: root, encoding: 'utf8', timeout: 30_000,
      });
      const outDir = path.join(parent, 'out');
      const stdout = execFileSync(
        process.execPath,
        [cli, 'export', '--project', project, '--kind', 'glb', '--texels', '2', '--split', '--out', outDir, '--json'],
        { cwd: root, encoding: 'utf8', timeout: 45_000 },
      );
      const report = JSON.parse(stdout);
      expect(report).toMatchObject({ ok: true, kind: 'glb', split: true, count: 3 });
      expect(report.parts.map((p: { tag: string; voxels: number }) => [p.tag, p.voxels])).toEqual([
        ['01', 27],
        ['02', 8],
        ['03', 1],
      ]);
      for (const part of report.parts) {
        const resolved = path.isAbsolute(part.file) ? part.file : path.join(root, part.file);
        expect(existsSync(resolved)).toBe(true);
        expect(part.validation.errors).toBe(0);
        expect(part.validation.warnings).toBe(0);
        expect(readFileSync(resolved).subarray(0, 4).toString('ascii')).toBe('glTF');
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 60_000);
});
