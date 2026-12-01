import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reviewScene } from '../src/agent/analyze';
import { VoxelBuilder } from '../src/agent/builder';
import { executeBatch } from '../src/agent/ops';
import { NATURE_PALETTE } from '../src/agent/presets';
import { cameraFor } from '../src/agent/views';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'tools', 'agent', 'cli.mjs');

function builderWithNature(): VoxelBuilder {
  const b = new VoxelBuilder();
  b.registerMaterials(NATURE_PALETTE);
  return b;
}

describe('hard-surface primitives, profiles, tight framing, and headless bake', () => {
  it('builds sloped wedges (normal and inverted), hollow rings without erasing interior, and copy arrays', () => {
    const b = builderWithNature();
    const res = executeBatch(b, [
      // Center pillar that must survive the hollow ring around it.
      { op: 'box', a: [0, 0, 0], b: [0, 4, 0], mat: 'bark' },
      { op: 'cylinder', base: [0, 1, 0], radius: 4, innerRadius: 2.5, height: 2, mat: 'stone' },
      { op: 'disc', center: [0, 4, 0], radius: 4, innerRadius: 2.5, mat: 'sand' },
      // Normal ramp facing +z: tallest at z=10, thinnest at z=13.
      { op: 'wedge', a: [10, 0, 10], b: [11, 3, 13], facing: '+z', mat: 'stone' },
      // Inverted underside slope facing -x.
      { op: 'wedge', a: [-10, 0, 10], b: [-7, 3, 10], facing: '-x', invert: true, mat: 'rock' },
      // Linear array copy with count=3.
      { op: 'box', a: [20, 0, 0], b: [20, 1, 0], mat: 'flower_red' },
      { op: 'copy', box: [20, 0, 0, 20, 1, 0], offset: [3, 0, 0], count: 3 },
    ]);
    expect(res.ok).toBe(true);

    // Center pillar preserved inside hollow cylinder & disc.
    expect(b.nameAt(0, 1, 0)).toBe('bark');
    expect(b.nameAt(0, 4, 0)).toBe('bark');
    expect(b.nameAt(1, 1, 0)).toBe('air');
    expect(b.nameAt(3, 1, 0)).toBe('stone');
    expect(b.nameAt(3, 4, 0)).toBe('sand');

    // Wedge slope profile.
    expect(b.nameAt(10, 3, 10)).toBe('stone');
    expect(b.nameAt(10, 3, 13)).toBe('air');
    expect(b.nameAt(10, 0, 13)).toBe('stone');

    // Inverted wedge profile: full height at x=-7, top-aligned thin edge at x=-10.
    expect(b.nameAt(-7, 0, 10)).toBe('rock');
    expect(b.nameAt(-10, 3, 10)).toBe('rock');
    expect(b.nameAt(-10, 0, 10)).toBe('air');

    // Copy array placed 3 additional copies at x=23, 26, 29.
    expect([20, 23, 26, 29].every((x) => b.nameAt(x, 0, 0) === 'flower_red' && b.nameAt(x, 1, 0) === 'flower_red')).toBe(true);
    expect(b.nameAt(32, 0, 0)).toBe('air');
  });

  it('rejects innerRadius >= radius in schema validation', () => {
    const b = builderWithNature();
    expect(executeBatch(b, [{ op: 'cylinder', base: [0, 0, 0], radius: 3, innerRadius: 3, height: 2, mat: 'stone' }]).ok).toBe(false);
    expect(executeBatch(b, [{ op: 'disc', center: [0, 0, 0], radius: 3, innerRadius: 4, mat: 'stone' }]).ok).toBe(false);
  });

  it('respects hard-surface review profile and expectedIslands without false landscape warnings', () => {
    const b = builderWithNature();
    executeBatch(b, [
      { op: 'box', a: [0, 0, 0], b: [6, 3, 6], mat: 'stone' },
      { op: 'box', a: [0, 0, 0], b: [2, 3, 2], mat: 'bark' },
      { op: 'box', a: [4, 0, 0], b: [6, 3, 2], mat: 'sand' },
      { op: 'box', a: [0, 0, 4], b: [2, 3, 6], mat: 'dirt' },
      // Second independent island (e.g. turret) with an antenna tip.
      { op: 'box', a: [1, 5, 1], b: [5, 8, 5], mat: 'stone' },
      { op: 'box', a: [3, 9, 3], b: [3, 12, 3], mat: 'bark' },
    ]);
    const names = new Map(b.materialSeeds().map(({ id, name }) => [id, name]));
    const nameOf = (id: number) => names.get(id) ?? `#${id}`;

    const hard = reviewScene(b.world, nameOf, { profile: 'hard-surface', expectedIslands: 2 });
    expect(hard.score).toBe(100);
    expect(hard.checks).toEqual([]);
    expect(hard.stats.islands).toHaveLength(2);
    expect(hard.stats.islands[0].bounds).toEqual({ min: [0, 0, 0], max: [6, 3, 6] });
    expect(hard.stats.islands[0].topMaterial).toBe('stone');

    const mismatch = reviewScene(b.world, nameOf, { profile: 'hard-surface', expectedIslands: 3 });
    expect(mismatch.checks.some((c) => c.id === 'islands' && c.level === 'error')).toBe(true);
  });

  it('tight framing brings the camera closer than default framing', () => {
    const tankBounds = { min: [-25, 0, -47] as [number, number, number], max: [25, 42, 86] as [number, number, number] };
    const normal = cameraFor(tankBounds, 'hero', { aspect: 4 / 3 });
    const tight = cameraFor(tankBounds, 'hero', { aspect: 4 / 3, tight: true });
    expect(tight.distance).toBeLessThan(normal.distance);
  });

  it('supports inspect --islands, review --profile/--expected-islands, and export --bake --split via CLI', () => {
    const parent = mkdtempSync(path.join(tmpdir(), 'pixel3d-skill-v2-'));
    const project = path.join(parent, 'scene');
    try {
      const batch = path.join(parent, 'ops.json');
      writeFileSync(batch, JSON.stringify({
        name: '硬表面双件测试',
        materials: [
          { name: 'hull_metal', baseColor: '#7a8694', metallic: 0.8, roughness: 0.3 },
          { name: 'lamp_glow', baseColor: '#24eeff', metallic: 0, roughness: 0.2, emissive: '#00d8f2', emissiveIntensity: 1.5 },
        ],
        ops: [
          { op: 'box', a: [0, 0, 0], b: [3, 1, 3], mat: 'hull_metal' },
          { op: 'wedge', a: [0, 0, 4], b: [3, 1, 5], facing: '+z', mat: 'stone' },
          { op: 'box', a: [1, 3, 1], b: [2, 4, 2], mat: 'bark' },
          { op: 'box', a: [2, 4, 2], b: [2, 4, 2], mat: 'lamp_glow' },
        ],
      }));
      execFileSync(process.execPath, [cli, 'apply', '--project', project, '--file', batch, '--json'], {
        cwd: root, encoding: 'utf8', timeout: 30_000,
      });

      const inspectOut = JSON.parse(execFileSync(
        process.execPath,
        [cli, 'inspect', '--project', project, '--islands', '--json'],
        { cwd: root, encoding: 'utf8', timeout: 30_000 },
      ));
      expect(inspectOut.islands).toHaveLength(2);
      expect(inspectOut.islands[0]).toMatchObject({ tag: '01', grounded: true });
      expect(inspectOut.islands[1]).toMatchObject({ tag: '02', grounded: false });

      const reviewOut = JSON.parse(execFileSync(
        process.execPath,
        [cli, 'review', '--project', project, '--no-render', '--profile', 'hard-surface', '--expected-islands', '2', '--json'],
        { cwd: root, encoding: 'utf8', timeout: 30_000 },
      ));
      expect(reviewOut).toMatchObject({ ok: true, passed: true, score: 100 });

      const outDir = path.join(parent, 'baked-split');
      const exportOut = JSON.parse(execFileSync(
        process.execPath,
        [cli, 'export', '--project', project, '--kind', 'glb', '--bake', '--texels', '2', '--samples', '4096', '--bounces', '16', '--split', '--out', outDir, '--json'],
        { cwd: root, encoding: 'utf8', timeout: 60_000 },
      ));
      expect(exportOut).toMatchObject({ ok: true, split: true, count: 2 });
      for (const part of exportOut.parts) {
        expect(part.atlas.kind).toBe('raytraced');
        expect(part.validation.errors).toBe(0);
        expect(part.validation.warnings).toBe(0);
        const resolved = path.isAbsolute(part.file) ? part.file : path.join(root, part.file);
        expect(existsSync(resolved)).toBe(true);
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 90_000);
});
