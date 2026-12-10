import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurvePoint } from '../src/core/curve';
import { rasterizeTriangle, TRIANGLE_MAX_THICKNESS } from '../src/core/triangle';
import { Editor } from '../src/editor/Editor';
import type { VoxelRendererOptions } from '../src/render/VoxelRenderer';

const renderer = vi.hoisted(() => ({ options: null as VoxelRendererOptions | null, updateGhost: vi.fn() }));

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

const vertices: CurvePoint[] = [[2, 4, 0], [8, 4, 0], [2, 4, 6]];

describe('triangle placement in Editor', () => {
  let editor: Editor;
  let events: VoxelRendererOptions;
  const click = (point: CurvePoint) => events.onEdit?.('place', ...point);
  const preview = (p: CurvePoint | null) => events.trianglePreview!(p);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    editor = new Editor();
    editor.mount({} as HTMLElement);
    events = renderer.options!;
    editor.setTrianglePlacement(true);
  });

  afterEach(() => {
    editor.unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses thickness and mirrored third-point preview for exactly one undoable change without overwriting', () => {
    const [a, b, c] = vertices;
    const occupied: CurvePoint = [3, 4, 2];
    editor.world.set(...occupied, 2);
    expect(events.isTrianglePlacement?.()).toBe(true);
    click(a);
    click(b);
    expect(editor.world.voxelCount).toBe(1);
    expect(editor.getSnapshot().historyDepth).toBe(0);
    expect(preview(null).points).toEqual([a, b]);
    expect(preview(c).points).toEqual([a, b, c]);
    const thin = preview(c).cells;
    editor.setTriangleThickness(3);
    expect(preview(c).cells.length).toBeGreaterThan(thin.length);
    editor.setMirrorAxis('x', true);
    const mirrored = preview(c).cells;
    expect(mirrored).toContainEqual([-2, 4, 0]);
    expect(mirrored).not.toContainEqual(occupied);
    expect(preview(c).cells).toBe(mirrored);
    click(c);
    expect(editor.getSnapshot().triangle.points).toEqual([]);
    expect(editor.getSnapshot().historyDepth).toBe(1);
    expect(editor.world.get(...occupied)).toBe(2);
    expect(editor.world.voxelCount).toBe(mirrored.length + 1);
    expect(mirrored.every((cell) => editor.world.get(...cell) === editor.activeMaterial.id)).toBe(true);
    editor.undo();
    expect(editor.world.voxelCount).toBe(1);
    expect(editor.world.get(...occupied)).toBe(2);
    editor.redo();
    expect(editor.world.voxelCount).toBe(mirrored.length + 1);
  });

  it('retains two points on duplicates, collinear candidates and large candidates until a valid replacement', () => {
    const [a, b, c] = vertices;
    click(a);
    click(a);
    click(b);
    expect(preview(a).points).toEqual([a, b]);
    click(a);
    click([14, 4, 0]);
    expect(editor.getSnapshot().message).toContain('共线');
    click([2, 4, 100_000]);
    expect(editor.getSnapshot().message).toContain('范围过大');
    expect(editor.getSnapshot().triangle.points).toEqual([a, b]);
    expect(editor.world.voxelCount).toBe(0);
    click(c);
    expect(editor.getSnapshot().triangle.points).toEqual([]);
    expect(editor.world.voxelCount).toBeGreaterThan(0);
  });

  it('shares exactly the same mirrored randomized placement between preview and commit', () => {
    const [a, b, c] = vertices;
    click(a);
    click(b);
    editor.setMirrorAxis('x', true);
    const unshifted = preview(c).cells;
    editor.setRandomPlacement({ enabled: true, direction: '+y', probability: 100, distance: 1 });
    const shifted = preview(c).cells;
    expect(shifted).not.toEqual(unshifted);
    expect(shifted.length).toBe(unshifted.length);
    expect(shifted.every(([, y]) => y === 5)).toBe(true);
    click(c);
    expect(editor.world.voxelCount).toBe(shifted.length);
    for (const [x, y, z] of shifted) {
      expect(editor.world.get(x, y, z)).toBe(editor.activeMaterial.id);
      expect(editor.world.get(-x, y, z)).toBe(editor.activeMaterial.id);
    }
  });

  it('supports point removal, tool switching and resets its draft on project replacement', () => {
    const [a, b, c] = vertices;
    editor.setTriangleThickness(TRIANGLE_MAX_THICKNESS + 99);
    expect(editor.getSnapshot().triangle.thickness).toBe(TRIANGLE_MAX_THICKNESS);
    click(a);
    click(b);
    expect(editor.removeLastTrianglePoint()).toBe(true);
    expect(preview(null).points).toEqual([a]);
    editor.setCurvePlacement(true);
    expect(editor.getSnapshot().triangle).toEqual({ enabled: false, thickness: TRIANGLE_MAX_THICKNESS, points: [] });
    events.onEdit?.('place', ...b);
    expect(editor.getSnapshot().curve.points).toEqual([b]);
    editor.setTrianglePlacement(true);
    expect(editor.getSnapshot().curve.points).toEqual([]);
    editor.setTriangleThickness(0);
    expect(editor.getSnapshot().triangle.thickness).toBe(1);
    click(a);
    click(b);
    expect(preview(c).cells).toEqual(rasterizeTriangle(vertices, 1).cells);
    editor.loadProjectText(editor.saveProject());
    expect(editor.getSnapshot().triangle).toEqual({ enabled: false, thickness: 1, points: [] });
  });
});
