import { describe, expect, it } from 'vitest';
import { VoxelBuilder } from '../src/agent/builder';
import { executeBatch } from '../src/agent/ops';
import { NATURE_PALETTE } from '../src/agent/presets';
import { lineCells } from '../src/agent/shapes';
import { readProject, toProjectFile } from '../src/agent/project';
import { emptyProject, parseProject, serializeProject } from '../src/core/serialize';
import { reviewScene, sliceMap } from '../src/agent/analyze';
import example from '../examples/pond-lotus-tree/ops.json';
import { cameraFor, resolveViews } from '../src/agent/views';

function nature() {
  const builder = new VoxelBuilder();
  builder.registerMaterials(NATURE_PALETTE);
  return builder;
}

const cell = { op: 'box', a: [0, 0, 0], b: [0, 0, 0], mat: 'stone' };

describe('headless operation boundary', () => {
  it.each([
    null, {}, { op: 'nonsense' }, { ...cell, foo: true }, { ...cell, mode: 'recplace' },
    { ...cell, a: [Infinity, 0, 0] }, { ...cell, a: [NaN, 0, 0] }, { ...cell, a: [0.25, 0, 0] },
    { ...cell, b: [10000, 10000, 10000] }, { op: 'landscape', params: { size: [9999999, 1] } },
    { op: 'bloom', params: { x: 1, z: 2, tilt: 1 } }, { op: 'flowers', params: { box: [0, 0, 0, 1, 1, 1], surface: 'fake' } },
    { op: 'landscape', params: { pond: { cx: 0, cz: 0, radius: 2, watt: 5 } } },
    { op: 'line', from: [-1000000, 0, 0], to: [1000000, 0, 0], radius: 1, mat: 'stone' },
    { op: 'setOrigin', cell: [1.5, 0, 0] }, { op: 'clearOrigin', cell: [0, 0, 0] },
    { op: 'placeEmpty', cell: [1, 0, 0], forward: [1, 1, 0] },
    { op: 'placeEmpty', cell: [1, 0, 0], rotation: [0, Infinity, 0] },
    { op: 'editEmpty', cell: [1, 0, 0] }, { op: 'editEmpty', cell: [1, 0, 0], rotation: [0, 90] },
    { op: 'placeEmpty', cell: [1, 0, 0], anchor: [0, 2, 0] }, { op: 'editEmpty', cell: [1, 0, 0], anchor: [0, 1] },
    { op: 'setMirrorOrigin', cell: [0, Infinity, 0] }, { op: 'clearMirrorOrigin', cell: [0, 0, 0] },
    { op: 'setProjectSettings' }, { op: 'setProjectSettings', voxelSizeMm: 0 },
    { op: 'setProjectSettings', connectivity: 'corners' }, { op: 'setProjectSettings', symmetryMode: 'center' },
    { op: 'setProjectSettings', originMode: false },
  ])('rejects invalid op %j before any writes', (invalid) => {
    const b = nature();
    const batch = executeBatch(b, [cell, invalid]);
    expect(batch).toMatchObject({ ok: false, errorIndex: 1, results: [], terrain: null });
    expect(batch.error).toContain('第 2 个操作');
    expect(b.world.isEmpty).toBe(true);
  });

  it('rejects excess batch work and unknown envelopes', () => {
    const b = nature();
    expect(executeBatch(b, { ops: [] }).ok).toBe(false);
    const giant = { ...cell, b: [99, 99, 99] };
    expect(executeBatch(b, Array.from({ length: 12 }, () => giant))).toMatchObject({ ok: false, errorIndex: 10 });
    expect(b.world.isEmpty).toBe(true);
  });

  it('restores replacements and partial recipe writes after execution errors', () => {
    const b = nature();
    b.set(0, 0, 0, 'sand');
    const before = toProjectFile(b, { name: 'before' });
    const result = executeBatch(b, [cell, { op: 'landscape', origin: [0, 0, 0], params: {
      size: [12, 12], paths: [{ from: [5, 5], to: [5, 8], width: 1, bend: 0, mat: 'unregistered' }],
    } }]);
    expect(result).toMatchObject({ ok: false, errorIndex: 1, terrain: null, stats: { placed: 0, removed: 0, box: null } });
    expect(toProjectFile(b).chunks).toEqual(before.chunks);
    expect(b.world.voxelCount).toBe(1);
  });

  it('repaints selected voxels and copies and moves overlapping blocks without changing IDs', () => {
    const b = nature();
    b.set(0, 0, 0, 'stone'); b.set(1, 0, 0, 'dirt'); b.set(2, 0, 0, 'stone');
    b.protect({ min: [0, 0, 0], max: [0, 0, 0] });
    const result = executeBatch(b, [
      { op: 'repaint', box: [0, 0, 0, 3, 0, 0], from: 'stone', mat: 'sand' },
      { op: 'copy', box: [0, 0, 0, 2, 0, 0], offset: [0, 1, 0] },
      { op: 'move', box: [0, 1, 0, 2, 1, 0], offset: [1, 0, 0] },
    ]);
    expect(result.ok).toBe(true);
    expect([0, 1, 2, 3].map((x) => b.nameAt(x, 0, 0))).toEqual(['stone', 'dirt', 'sand', 'air']);
    expect([0, 1, 2, 3].map((x) => b.nameAt(x, 1, 0))).toEqual(['air', 'stone', 'dirt', 'sand']);
    expect(executeBatch(b, [{ op: 'move', box: [0, 0, 0, 2, 0, 0], offset: [1, 0, 0] }]).ok).toBe(false);
    expect(b.nameAt(0, 0, 0)).toBe('stone');
  });

  it('places a tiny centered ellipsoid and retains the apex of a pointed cylinder', () => {
    const b = nature();
    const result = executeBatch(b, [
      { op: 'ellipsoid', center: [-2, 0, 0], radii: [0.25, 0.25, 0.25], mat: 'sand' },
      { op: 'cylinder', base: [2, 0, 0], radius: 2, topRadius: 0, height: 3, mat: 'stone' },
    ]);
    expect(result.ok).toBe(true);
    expect(result.results[0].placed).toBe(1);
    expect(b.nameAt(-2, 0, 0)).toBe('sand');
    expect(b.nameAt(2, 2, 0)).toBe('stone');
    expect(b.nameAt(1, 2, 0)).toBe('air');
  });

  it('extracts an interpretable slice palette with stable non-space symbols', () => {
    const b = nature();
    b.set(0, 0, 0, 'grass_light');
    b.set(1, 0, 0, 'grass_mid');
    const names = new Map(b.materialSeeds().map(({ id, name }) => [id, name]));
    const slice = sliceMap(b.world, 0, { min: [0, 0, 0], max: [1, 0, 0] }, (id) => names.get(id)!);
    expect(slice.rows).toEqual(['12']);
    expect(slice.legend).toEqual({ '1': 'grass_light', '2': 'grass_mid' });
  });

  it('follows a straight 6-connected path and is endpoint-order independent', () => {
    const path = [...lineCells([0, 0, 0], [8, 3, -2], 0)];
    expect([...lineCells([8, 3, -2], [0, 0, 0], 0)]).toEqual(path);
    expect(path[0]).toEqual([0, 0, 0]);
    expect(path.at(-1)).toEqual([8, 3, -2]);
    expect(path).toHaveLength(14);
    for (const [i, p] of path.entries()) {
      if (i) expect(p.reduce((d, v, axis) => d + Math.abs(v - path[i - 1][axis]), 0)).toBe(1);
      expect(Math.abs(p[1] - p[0] * 3 / 8)).toBeLessThan(1);
      expect(Math.abs(p[2] + p[0] * 2 / 8)).toBeLessThan(1);
    }
  });
});

describe('terrain and scene persistence', () => {
  it('rebuilds the unchanged 128×128 example and reports its real dimensions and water', () => {
    const b = nature();
    b.registerMaterials(example.materials);
    const result = executeBatch(b, example.ops);
    expect(result.error).toBeUndefined();
    expect(result.results[0].terrain).toEqual({ size: [128, 128], base: 0, origin: [0, 0, 0] });
    const t = result.terrain!.landscape;
    expect(t.surfaceMask.every((column) => column.every(Boolean))).toBe(true);
    expect(b.nameAt(72, t.surface[72][74], 74)).toBe('pebble');
    expect(b.nameAt(72, 0, 74)).toBe('water_deep');
    expect(b.nameAt(34, t.surface[34][126], 126)).toBe('path_stone');
    const names = new Map(b.materialSeeds().map(({ id, name }) => [id, name]));
    const review = reviewScene(b.world, (id) => names.get(id)!, { footprint: [128, 128] });
    expect(review.stats.footprintOccupancy).toEqual({ occupied: 16384, total: 16384, ratio: 1 });
    expect(review.checks.some((c) => c.id === 'footprint')).toBe(false);
    expect(reviewScene(b.world, (id) => names.get(id)!, { footprint: [127, 128] }).checks.some((c) => c.id === 'footprint')).toBe(true);
    expect(review.stats.detached.reduce((n, island) => n + island.size, 0)).toBe(review.stats.floatingVoxels);
    expect(review.stats.materialUsage.find((v) => v.name === 'water_shallow')?.count).toBeGreaterThan(0);
  });

  it('uses x/y/z offsets, keeps existing cells, reflects clip and regrades the correct pond', () => {
    const b = nature();
    b.set(-8, 12, 31, 'bark');
    const result = executeBatch(b, [
      { op: 'landscape', origin: [-10, 10, 30], clip: [-9, 8, 30, 0, 12, 41], params: {
        size: [12, 12], base: 2, amplitude: 0, relief: false, pond: { cx: 6, cz: 6, radius: 3, wiggle: 0, depth: 3 },
      } },
      { op: 'pond', params: { depth: 4 } },
    ]);
    expect(result.error).toBeUndefined();
    const { landscape, base } = result.terrain!;
    expect(base).toBe(12);
    expect(b.nameAt(-8, 12, 31)).toBe('bark');
    expect(b.nameAt(-10, 12, 30)).toBe('air');
    expect(landscape.surfaceMask[0][0]).toBe(false);
    expect(landscape.waterMask[0][0]).toBe(false);
    expect(landscape.surface[6][6]).toBe(8);
    expect(landscape.waterColumn[6][6]).toBe(4);
    expect(b.nameAt(-4, 8, 36)).toBe('pebble');
    expect(b.nameAt(-4, 12, 36)).toBe('water_deep');
    expect(b.idAt(-4, 7, 36)).toBe(0);
    expect(b.idAt(6, 12, 6)).toBe(0);
  });

  it('roundtrips rules and overlapping marker cells, and rolls back metadata and voxels together', () => {
    const b = nature();
    expect(toProjectFile(b)).not.toHaveProperty('markers');
    const origin = [0, 0, 0];
    const empty = [2, 0, 0];
    const mirrorOrigin = [30, 0, 0];
    const mirrorForward = [0, 0, -1];
    const settings = { voxelSizeMm: 2.5, connectivity: 'edges', symmetryMode: 'even', originMode: 'odd', mirrorFacing: '+y' };
    const before = { origin, mirrorOrigin, mirrorForward, empties: [{
      name: 'Socket', cell: empty, forward: [1, 0, 0], rotation: [12.5, 0, -90], anchor: [-1, 0, 1],
    }] };
    expect(executeBatch(b, [
      { op: 'setProjectSettings', ...settings },
      cell,
      { op: 'setOrigin', cell: origin },
      { op: 'setMirrorOrigin', cell: mirrorOrigin, forward: mirrorForward },
      { op: 'placeEmpty', cell: empty, forward: [1, 0, 0], anchor: [1, 0, 1] },
      { op: 'editEmpty', cell: empty, anchor: [-1, 0, 1] },
      { op: 'editEmpty', cell: empty, name: ' Socket ', rotation: [12.5, 0, -90] },
    ]).ok).toBe(true);
    expect(parseProject(toProjectFile(b))).toMatchObject({ settings, markers: before });
    expect(executeBatch(b, [{ op: 'setOrigin', cell: empty }])).toMatchObject({ ok: false, errorIndex: 0 });
    expect(executeBatch(b, [{ op: 'placeEmpty', cell: mirrorOrigin }])).toMatchObject({ ok: false, errorIndex: 0 });
    expect(executeBatch(b, [{ op: 'placeEmpty', cell: [1, 0, 0], name: 'Socket' }])).toMatchObject({ ok: false, errorIndex: 0 });
    const imported = readProject(toProjectFile(b));
    const loaded = new VoxelBuilder(imported.world);
    loaded.importMaterials(imported.materialSeeds);
    expect(executeBatch(loaded, [
      { op: 'setProjectSettings', connectivity: 'floating' },
      { op: 'editEmpty', cell: empty, name: 'Changed' },
      { op: 'clearMirrorOrigin' },
      { op: 'move', box: [0, 0, 0, 0, 0, 0], offset: empty, protect: false },
      { op: 'setMirrorOrigin', cell: empty },
    ])).toMatchObject({ ok: false, errorIndex: 4, stats: { placed: 0, removed: 0 } });
    expect(loaded.nameAt(0, 0, 0)).toBe('stone');
    expect(loaded.idAt(2, 0, 0)).toBe(0);
    expect(imported).toMatchObject({ settings, markers: before });
    expect(executeBatch(loaded, [{ op: 'mirror', box: [0, 0, 0, 2, 0, 0], axis: 'x' }]).ok).toBe(true);
    expect(loaded.nameAt(2, 0, 0)).toBe('stone');
    expect(toProjectFile(loaded)).toMatchObject({ settings, markers: before });
    expect(executeBatch(loaded, [
      { op: 'removeEmpty', cell: empty }, { op: 'clearOrigin' }, { op: 'clearMirrorOrigin' },
    ]).ok).toBe(true);
    expect(toProjectFile(loaded).markers).toEqual({ origin: null, mirrorOrigin: null, empties: [] });
  });

  it('roundtrips editor IDs, settings and selected hotbar, and stays editable by Chinese material name', () => {
    const project = emptyProject('中文工程');
    project.materials[0].id = 250;
    project.hotbar = { slots: [0, 2, 250, 0, 0, 0, 0, 0, 0], active: 2 };
    project.settings.voxelSizeMm = 2.75;
    project.world.set(-33, -2, 32, 250);
    const original = serializeProject(project);
    const imported = readProject(JSON.parse(JSON.stringify(original)));
    const b = new VoxelBuilder(imported.world);
    b.importMaterials(imported.materialSeeds);
    expect(toProjectFile(b)).toMatchObject({ name: original.name, settings: original.settings, hotbar: original.hotbar, materials: original.materials, chunks: original.chunks });
    expect(b.registerMaterial({ name: '新色', baseColor: '#ffbb22' })).toBe(1);
    expect(executeBatch(b, [{ op: 'repaint', box: [-33, -2, 32, -33, -2, 32], from: '石灰岩', mat: '草地' }]).ok).toBe(true);
    const editor = parseProject(toProjectFile(b));
    expect(editor.world.get(-33, -2, 32)).toBe(2);
    expect(editor.hotbar).toEqual(project.hotbar);
    expect(editor.materials.find((m) => m.id === 250)?.name).toBe('石灰岩');
  });
});
