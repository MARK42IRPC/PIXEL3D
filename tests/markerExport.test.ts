import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportGlb } from '../src/core/export/glb';
import { splitProjectByIslands } from '../src/core/export/splitIslands';
import { exportStl } from '../src/core/export/stl';
import { emptyProject, serializeProject } from '../src/core/serialize';
import { bakeRaytracedSurface } from '../src/render/raytrace/bake';

const { validateBytes } = createRequire(import.meta.url)('gltf-validator') as {
  validateBytes(bytes: Uint8Array): Promise<{ issues: { numErrors: number; numWarnings: number } }>;
};

interface GlbJson {
  nodes: Array<{ name: string; mesh?: number; children?: number[]; translation?: number[]; rotation?: number[] }>;
  meshes?: Array<{ primitives: Array<{ attributes: { POSITION: number } }> }>;
  buffers?: Array<{ byteLength: number }>;
  accessors?: Array<{ bufferView: number; count: number; min: number[]; max: number[] }>;
  bufferViews?: Array<{ byteOffset: number }>;
}

function decodeGlb(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  expect(view.getUint32(8, true)).toBe(bytes.byteLength);
  const binHeader = 20 + view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, binHeader))) as GlbJson;
  const positionId = json.meshes?.[0].primitives[0].attributes.POSITION;
  const position = positionId === undefined ? undefined : json.accessors?.[positionId];
  const start = position && binHeader + 8 + json.bufferViews![position.bufferView].byteOffset;
  const positions = start === undefined ? [] : Array.from({ length: position!.count * 3 }, (_, i) => view.getFloat32(start + i * 4, true));
  return { json, binHeader, position, positions };
}

function stlBounds(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 84; t < buffer.byteLength; t += 50) {
    for (let c = 0; c < 3; c++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = view.getFloat32(t + 12 + c * 12 + axis * 4, true);
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  return { min, max };
}

async function expectValidGlb(bytes: Uint8Array) {
  expect((await validateBytes(bytes)).issues).toMatchObject({ numErrors: 0, numWarnings: 0 });
}

describe('marker exports', () => {
  it('shifts baked geometry and its accessor bounds without mutating the bake', async () => {
    const project = emptyProject('marked');
    project.world.set(2, 3, 4, 1);
    const baked = bakeRaytracedSurface(project, { texelsPerFace: 1, surfaceOnly: true });
    const before = Array.from(baked.mesh.positions);
    project.markers = {
      origin: [1, 2, 3],
      empties: [{ name: 'Socket A', cell: [8, -1, 5], forward: [1, 0, 0] }],
    };
    const bytes = new Uint8Array(exportGlb(project, project.name, { baked }));
    const { json, position, positions } = decodeGlb(bytes);
    const origin = [1.5, 2.5, 3.5];
    expect(positions).toEqual(before.map((value, i) => Math.fround(value - origin[i % 3])));
    expect(Array.from(baked.mesh.positions)).toEqual(before);
    expect(position).toMatchObject({ min: [0.5, 0.5, 0.5], max: [1.5, 1.5, 1.5] });
    expect(json.nodes).toEqual([
      { name: 'marked', mesh: 0, children: [1] },
      { name: 'Socket A', translation: [7, -3, 2], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
    ]);
    await expectValidGlb(bytes);
  });

  it('retains markerless GLB bytes and STL print placement when the origin is absent', () => {
    const project = emptyProject('legacy');
    project.world.set(8, 9, 10, 1);
    const legacyGlb = exportGlb(project);
    const legacyStl = exportStl(project, { mmPerVoxel: 2 });
    project.markers = { origin: null, empties: [] };
    expect(new Uint8Array(exportGlb(project))).toEqual(new Uint8Array(legacyGlb));
    expect(stlBounds(legacyStl.buffer)).toEqual({ min: [-2, 0, 0], max: [0, 2, 2] });
    project.markers = { origin: null, empties: [{ name: 'Socket', cell: [0, 1, 2], forward: [0, 0, 1] }] };
    const bytes = new Uint8Array(exportGlb(project));
    expect(decodeGlb(bytes).json.nodes[1].translation).toEqual([0.5, 1.5, 2.5]);
    expect(new Uint8Array(exportStl(project, { mmPerVoxel: 2 }).buffer)).toEqual(new Uint8Array(legacyStl.buffer));
  });

  it('requires exactly one face-connected voxel island with either kind of marker', async () => {
    const project = emptyProject('marked-islands');
    for (const markers of [
      { origin: [-2, 0, 1] as [number, number, number], empties: [] },
      { origin: null, empties: [{ name: 'Anchor', cell: [-1, 1, 2] as [number, number, number], forward: [0, 0, -1] as [number, number, number] }] },
    ]) {
      project.world.clear();
      project.markers = markers;
      expect(() => exportGlb(project)).toThrow(/没有体素/);
      expect(() => exportStl(project)).toThrow(/没有体素/);
      project.world.set(31, 0, 0, 1);
      project.world.set(32, 1, 0, 1);
      expect(() => exportGlb(project)).toThrow(/多个孤岛/);
      expect(() => exportStl(project)).toThrow(/多个孤岛/);
      project.world.set(32, 0, 0, 1);
      await expectValidGlb(new Uint8Array(exportGlb(project)));
      expect(exportStl(project).stats.triangles).toBeGreaterThan(0);
    }
    project.markers = undefined;
    project.world.set(70, 10, 0, 1);
    expect(() => exportGlb(project)).not.toThrow();
  });

  it('shares custom origins in split GLB/STL and assigns each empty to the nearest occupied cell', () => {
    const project = emptyProject('parts');
    // The first island's bounds enclose [4, 0, 4], but its occupied cells are farther away.
    for (let n = 0; n <= 10; n++) {
      project.world.set(n, 0, 0, 1);
      project.world.set(0, 0, n, 1);
    }
    project.world.set(5, 0, 4, 1);
    project.markers = {
      origin: [1, 2, 3],
      empties: [
        { name: 'Nearest to small', cell: [4, 0, 4], forward: [0, 1, 0] },
        { name: 'Tie goes to first', cell: [5, 0, 2], forward: [0, 0, 1] },
      ],
    };
    const parts = splitProjectByIslands(project);
    expect(parts.map(({ project }) => project.markers?.origin)).toEqual([[1, 2, 3], [1, 2, 3]]);
    const [a, b] = parts.map(({ project }) => decodeGlb(new Uint8Array(exportGlb(project))));
    expect(a.json.nodes.slice(1).map(({ name }) => name)).toEqual(['Tie goes to first']);
    expect(b.json.nodes.slice(1).map(({ name }) => name)).toEqual(['Nearest to small']);
    expect(a.position?.min).toEqual([-1.5, -2.5, -3.5]);
    expect(b.position?.min).toEqual([3.5, -2.5, 0.5]);
    expect(stlBounds(exportStl(parts[0].project, { mmPerVoxel: 2 }).buffer).min).toEqual([-3, -15, -5]);
    expect(stlBounds(exportStl(parts[1].project, { mmPerVoxel: 2, center: false }).buffer)).toEqual({ min: [7, -3, -5], max: [9, -1, -3] });
  });

  it('preserves markers through headless import and apply, rejects overlap, and enforces export eligibility', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const cli = path.join(root, 'tools', 'agent', 'cli.mjs');
    const parent = mkdtempSync(path.join(tmpdir(), 'pixel3d-marker-export-'));
    const projectDir = path.join(parent, 'workspace');
    const source = path.join(parent, 'source.pixel3d.json');
    const scenePath = path.join(projectDir, 'scene.pixel3d.json');
    const output = path.join(parent, 'marker-only.glb');
    const run = (...args: string[]) => {
      const result = spawnSync(process.execPath, [cli, ...args, '--project', projectDir, '--json'], {
        cwd: root, encoding: 'utf8', timeout: 30_000,
      });
      if (result.error) throw result.error;
      return { status: result.status, body: JSON.parse(result.stdout) };
    };
    try {
      const scene = emptyProject();
      scene.markers = { origin: [1, 0, 0], empties: [{ name: 'Cli socket', cell: [0, 0, 0], forward: [0, 0, 1] }] };
      writeFileSync(source, JSON.stringify(serializeProject(scene)));
      expect(run('init', '--from', source)).toMatchObject({ status: 0 });
      expect(JSON.parse(readFileSync(scenePath, 'utf8')).markers).toEqual(scene.markers);
      expect(run('export', '--kind', 'glb', '--texels', '2', '--out', output)).toMatchObject({
        status: 1, body: { ok: false, error: expect.stringContaining('没有体素') },
      });

      const place = (cell: [number, number, number]) => JSON.stringify({ op: 'box', a: cell, b: cell, mat: scene.materials[0].name });
      expect(run('apply', '--op', place([3, 0, 0]))).toMatchObject({ status: 0 });
      expect(run('export', '--kind', 'glb', '--texels', '2', '--out', output)).toMatchObject({
        status: 0, body: { validation: { errors: 0, warnings: 0 } },
      });
      expect(decodeGlb(readFileSync(output)).json.nodes[1].translation).toEqual([-1, 0, 0]);
      const applied = readFileSync(scenePath, 'utf8');
      expect(JSON.parse(applied).markers).toEqual(scene.markers);
      expect(run('apply', '--op', place([0, 0, 0]))).toMatchObject({ status: 0, body: { ok: true } });
      expect(JSON.parse(readFileSync(scenePath, 'utf8')).markers).toEqual(scene.markers);
      expect(run('export', '--kind', 'glb', '--out', output)).toMatchObject({
        status: 1, body: { ok: false, error: expect.stringContaining('多个孤岛') },
      });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 60_000);
});
