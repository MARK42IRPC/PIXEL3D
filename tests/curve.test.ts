import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CURVE_MAX_POINTS, CURVE_MAX_RADIUS, clampCurveRadius, rasterizeCurve, type CurvePoint } from '../src/core/curve';
import { Editor } from '../src/editor/Editor';
import type { VoxelRendererOptions } from '../src/render/VoxelRenderer';

const renderer = vi.hoisted(() => ({
  options: null as VoxelRendererOptions | null,
  updateGhost: vi.fn(),
}));

vi.mock('../src/render/VoxelRenderer', () => ({
  VoxelRenderer: class {
    constructor(_: HTMLElement, options: VoxelRendererOptions) { renderer.options = options; }
    updateGhost = renderer.updateGhost;
    setBrush() {}
    setMarkers() {}
    setMarkerTool() {}
    setPreviewSettings() {}
    setEditCooldown() {}
    setSoundEnabled() {}
    setParticlesEnabled() {}
    setEnvironment() {}
    setWorld() {}
    setMaterials() {}
    refreshAll() {}
    markDirty() {}
    dispose() {}
  },
}));

describe('curve rasterization', () => {
  const corner: CurvePoint[] = [[0, 0, 0], [8, 0, 0], [8, 8, 0]];

  it('keeps linear corners and rounds only the Bezier corner', () => {
    const linear = rasterizeCurve(corner, 'linear', 0).cells;
    const bezier = rasterizeCurve(corner, 'bezier', 0).cells;
    expect(linear).toHaveLength(17);
    expect(linear).toContainEqual(corner[1]);
    expect(bezier).toContainEqual(corner[0]);
    expect(bezier).toContainEqual(corner[2]);
    expect(bezier).not.toContainEqual(corner[1]);
    expect(bezier.some(([x, y]) => x < 8 && y > 0)).toBe(true);
  });

  it('interpolates the Catmull-Rom control points and fills the gaps', () => {
    const { cells } = rasterizeCurve(corner, 'catmull-rom', 0);
    for (const point of corner) expect(cells).toContainEqual(point);
    expect(cells).not.toEqual(rasterizeCurve(corner, 'linear', 0).cells);
    const keys = new Set(cells.map((cell) => cell.join(',')));
    const reachable = new Set<string>();
    const queue = [cells[0]];
    for (let i = 0; i < queue.length; i++) {
      const [x, y, z] = queue[i];
      const key = `${x},${y},${z}`;
      if (reachable.has(key)) continue;
      reachable.add(key);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const next: CurvePoint = [x + dx, y + dy, z];
          if (keys.has(next.join(','))) queue.push(next);
        }
      }
    }
    expect(reachable.size).toBe(cells.length);
  });

  it('stamps spherical radius and deduplicates repetitions, overlap, and mirror planes', () => {
    expect(clampCurveRadius(-1)).toBe(0);
    expect(clampCurveRadius(500)).toBe(CURVE_MAX_RADIUS);
    expect(rasterizeCurve([[0, 0, 0]], 'linear', 1).cells).toHaveLength(7);
    const points: CurvePoint[] = [[0, 0, 0], [0, 0, 0], [2, 0, 0], [0, 0, 0]];
    const { cells } = rasterizeCurve(points, 'linear', 1, { x: true, y: true, z: true });
    expect(cells).toContainEqual([3, 0, 0]);
    expect(cells).toContainEqual([-3, 0, 0]);
    expect(cells).not.toContainEqual([0, 1, 1]);
    expect(new Set(cells.map((point) => point.join(','))).size).toBe(cells.length);
  });

  it('supports 128 points and returns no partial result above its work budgets', () => {
    const points: CurvePoint[] = Array.from({ length: CURVE_MAX_POINTS }, (_, x) => [x, 0, 0]);
    expect(rasterizeCurve(points, 'linear', 0).cells).toHaveLength(CURVE_MAX_POINTS);
    expect(rasterizeCurve([...points, [200, 0, 0]], 'linear', 0)).toEqual({ cells: [], limited: true });
    expect(rasterizeCurve([[0, 0, 0], [1_000_000, 0, 0]], 'linear', 0)).toEqual({ cells: [], limited: true });
    expect(rasterizeCurve([[0, 0, 0], [700, 0, 0]], 'bezier', 6)).toEqual({ cells: [], limited: true });
  });
});

describe('curve placement in Editor', () => {
  let editor: Editor;
  let events: VoxelRendererOptions;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    editor = new Editor();
    editor.mount({} as HTMLElement);
    events = renderer.options!;
  });

  afterEach(() => {
    editor.unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('places exactly the previewed cells using the current hit normal and mirror', () => {
    editor.setBrushShape('line');
    editor.setBrushAnchor('corner');
    editor.setBrushSize(3);
    editor.setMirrorAxis('x', true);
    editor.world.set(3, 1, 4, 2);
    const preview = events.previewCells!(2, 1, 4, [1, 0, 0]);
    expect(preview).toHaveLength(5);
    expect(preview).toContainEqual([4, 1, 4]);
    expect(preview).toContainEqual([-4, 1, 4]);
    expect(preview).not.toContainEqual([3, 1, 4]);
    events.onEdit?.('place', 2, 1, 4, [1, 0, 0]);
    events.onCommit?.();
    expect(editor.world.voxelCount).toBe(preview.length + 1);
    for (const [x, y, z] of preview) expect(editor.world.get(x, y, z)).toBe(editor.activeMaterial.id);
    expect(editor.world.get(3, 1, 4)).toBe(2);
  });

  it.each(['single', 'line', 'plane', 'sphere', 'cube'] as const)('uses random placement for the %s brush', (shape) => {
    editor.setBrushShape(shape);
    editor.setBrushSize(3);
    editor.setRandomPlacement({ enabled: true, probability: 100, direction: '+y', distance: 2 });
    const preview = events.previewCells!(12, 10, 8, [1, 0, 0]);
    expect(preview.length).toBeGreaterThan(0);
    editor.setRandomPlacement({ enabled: false });
    expect(preview).not.toEqual(events.previewCells!(12, 10, 8, [1, 0, 0]));
    editor.setRandomPlacement({ enabled: true });
    expect(events.previewCells!(12, 10, 8, [1, 0, 0])).toEqual(preview);
    events.onEdit?.('place', 12, 10, 8, [1, 0, 0]);
    events.onCommit?.();
    expect(editor.world.voxelCount).toBe(preview.length);
    for (const point of preview) expect(editor.world.get(...point)).toBe(editor.activeMaterial.id);
    editor.undo();
    expect(editor.world.voxelCount).toBe(0);
  });

  it('matches randomized mirrored curve preview and leaves removal unshifted', () => {
    editor.setCurvePlacement(true);
    editor.setMirrorAxis('x', true);
    editor.setRandomPlacement({ enabled: true, probability: 100, direction: '+y', distance: 1 });
    editor.appendCurvePoint([2, 5, 7]);
    const preview = events.curvePreview!([4, 5, 7]).cells;
    expect(preview).toHaveLength(6);
    expect(preview.every(([, y]) => y === 6)).toBe(true);
    expect(preview).toContainEqual([-4, 6, 7]);
    editor.appendCurvePoint([4, 5, 7]);
    expect(editor.confirmCurvePlacement()).toBe(6);
    for (const point of preview) expect(editor.world.get(...point)).toBe(editor.activeMaterial.id);
    editor.setMirrorAxis('x', false);
    editor.world.set(3, 5, 7, 2);
    editor.appendCurvePoint([2, 5, 7]);
    editor.appendCurvePoint([4, 5, 7]);
    expect(editor.confirmCurveRemoval()).toBe(1);
    expect(editor.world.get(3, 5, 7)).toBe(0);
    expect(editor.world.get(3, 6, 7)).toBe(editor.activeMaterial.id);
  });

  it('includes mirrored copies in the single-cell preview and skips an occupied anchor', () => {
    editor.setMirrorAxis('x', true);
    editor.world.set(3, 0, 0, 2);
    expect(events.previewCells!(3, 0, 0, [0, 1, 0])).toEqual([[-3, 0, 0]]);
    events.onEdit?.('place', 3, 0, 0, [0, 1, 0]);
    expect(editor.world.get(-3, 0, 0)).toBe(editor.activeMaterial.id);
    expect(editor.world.get(3, 0, 0)).toBe(2);
  });

  it('previews without editing and confirms mirrored placement as one undo step', () => {
    editor.world.set(2, 0, 0, 2);
    editor.setCurvePlacement(true);
    editor.setMirrorAxis('x', true);
    expect(events.isCurvePlacement?.()).toBe(true);
    events.onEdit?.('place', 1, 0, 0);
    events.onEdit?.('place', 1, 0, 0);
    events.onCommit?.();
    const aimed = events.curvePreview!([4, 0, 0]);
    expect(events.curvePreview!([4, 0, 0]).cells).toBe(aimed.cells);
    expect(aimed.points).toEqual([[1, 0, 0], [4, 0, 0]]);
    expect(aimed.cells).not.toContainEqual([2, 0, 0]);
    expect(editor.getSnapshot().curve.points).toEqual([[1, 0, 0]]);
    expect(editor.world.voxelCount).toBe(1);
    expect(editor.getSnapshot().historyDepth).toBe(0);
    events.onEdit?.('place', 3, 0, 0);
    expect(editor.confirmCurvePlacement()).toBe(5);
    expect(editor.world.get(-3, 0, 0)).toBe(editor.activeMaterial.id);
    expect(editor.world.get(4, 0, 0)).toBe(0);
    expect(editor.getSnapshot().historyDepth).toBe(1);
    expect(editor.getSnapshot().curve).toMatchObject({ enabled: true, points: [] });
    editor.undo();
    expect(editor.world.voxelCount).toBe(1);
    expect(editor.world.get(2, 0, 0)).toBe(2);
    editor.redo();
    expect(editor.world.voxelCount).toBe(6);
  });

  it('carves occupied cells with the same curve radius and mirror, then restores their materials on undo', () => {
    editor.setCurvePlacement(true);
    editor.setCurveRadius(1);
    editor.setMirrorAxis('x', true);
    editor.world.set(3, 1, 1, 1);
    editor.world.set(-3, 1, 1, 2);
    editor.world.set(3, 0, 2, 3);
    editor.world.set(3, -1, 2, 4);
    editor.appendCurvePoint([2, 1, 1]);
    editor.appendCurvePoint([4, 1, 1]);
    expect(editor.confirmCurveRemoval()).toBe(2);
    expect(editor.world.get(3, 0, 2)).toBe(3);
    expect(editor.world.get(3, -1, 2)).toBe(4);
    expect(editor.getSnapshot().curve.points).toEqual([]);
    expect(editor.getSnapshot().historyDepth).toBe(1);
    editor.undo();
    expect(editor.world.get(3, 1, 1)).toBe(1);
    expect(editor.world.get(-3, 1, 1)).toBe(2);
    editor.redo();
    expect(editor.world.voxelCount).toBe(2);
  });

  it('removes and cancels draft points while leaving normal destruction as a single-voxel edit', () => {
    editor.world.set(1, 0, 0, 2);
    editor.world.set(-1, 0, 0, 2);
    editor.world.set(2, 0, 0, 2);
    editor.setBrushShape('cube');
    editor.setBrushSize(3);
    editor.setMirrorAxis('x', true);
    editor.setCurvePlacement(true);
    editor.setCurveRadius(2);
    events.onEdit?.('place', 0, 0, 0);
    events.onEdit?.('place', 1, 1, 0);
    expect(editor.removeLastCurvePoint()).toBe(true);
    expect(editor.getCurvePoints()).toEqual([[0, 0, 0]]);
    events.onEdit?.('destroy', 1, 0, 0);
    expect(editor.getCurvePoints()).toEqual([[0, 0, 0]]);
    expect(editor.world.voxelCount).toBe(2);
    expect(editor.world.get(-1, 0, 0)).toBe(2);
    expect(editor.world.get(2, 0, 0)).toBe(2);
    events.onCommit?.();
    editor.cancelCurvePlacement();
    expect(editor.isCurvePlacement()).toBe(true);
    expect(editor.getCurvePoints()).toEqual([]);
    expect(editor.getSnapshot().historyDepth).toBe(1);
    expect(renderer.updateGhost).toHaveBeenCalled();
  });

  it('enforces the draft cap, refuses oversize confirmation, and resets on project replacement', () => {
    editor.setCurvePlacement(true);
    for (let x = 0; x < CURVE_MAX_POINTS; x++) expect(editor.appendCurvePoint([x, 0, 0])).toBe(true);
    expect(editor.appendCurvePoint([CURVE_MAX_POINTS, 0, 0])).toBe(false);
    expect(events.curvePreview!([200, 0, 0]).points).toHaveLength(CURVE_MAX_POINTS);
    editor.cancelCurvePlacement();
    editor.appendCurvePoint([0, 0, 0]);
    editor.appendCurvePoint([1_000_000, 0, 0]);
    expect(editor.confirmCurvePlacement()).toBe(0);
    expect(editor.getCurvePoints()).toHaveLength(2);
    expect(editor.getSnapshot().historyDepth).toBe(0);
    editor.setCurveMode('catmull-rom');
    editor.setCurveRadius(3);
    editor.loadProjectText(editor.saveProject());
    expect(editor.getSnapshot().curve).toEqual({ enabled: false, points: [], mode: 'linear', radius: 0 });
  });
});
