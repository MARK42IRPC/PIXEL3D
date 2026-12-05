import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportGlb } from '../src/core/export/glb';
import { EMPTY_MARKERS, getExportOrigin, markerCenter, markerRotation, resolveMarkerQuaternion, snapMarkerForward, type MarkerCell } from '../src/core/markers';
import { emptyProject, parseProject, serializeProject } from '../src/core/serialize';
import { Editor } from '../src/editor/Editor';
import { SceneMarkerView } from '../src/render/sceneMarkers';
import type { VoxelRendererOptions } from '../src/render/VoxelRenderer';

const renderer = vi.hoisted(() => ({
  options: null as VoxelRendererOptions | null,
  setMarkers: vi.fn(),
  setMarkerTool: vi.fn(),
}));

vi.mock('../src/render/VoxelRenderer', () => ({
  VoxelRenderer: class {
    constructor(_: HTMLElement, options: VoxelRendererOptions) { renderer.options = options; }
    setMarkers = renderer.setMarkers;
    setMarkerTool = renderer.setMarkerTool;
    setBrush() {}
    setPreviewSettings() {}
    setEditCooldown() {}
    setSoundEnabled() {}
    setParticlesEnabled() {}
    setEnvironment() {}
    setWorld() {}
    setMaterials() {}
    refreshAll() {}
    updateGhost() {}
    markDirty() {}
    dispose() {}
  },
}));

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

describe('marker transforms and project files', () => {
  it('uses cell centers and leaves legacy export coordinates unchanged', () => {
    expect(markerCenter([-2, 0, 8])).toEqual([-1.5, 0.5, 8.5]);
    expect(getExportOrigin({ origin: [-2, 0, 8], empties: [] })).toEqual([-1.5, 0.5, 8.5]);
    expect(getExportOrigin()).toEqual([0, 0, 0]);
    expect(getExportOrigin(EMPTY_MARKERS)).toEqual([0, 0, 0]);
  });

  it('aims local +Z along each snapped camera axis with deterministic roll', () => {
    for (const forward of [[-9, 1, 1], [7, 0, 0], [1, -5, 0], [1, 9, 0], [0, 1, -4], [0, 1, 9]]) {
      const rotation = new Quaternion(...markerRotation(forward));
      const aimed = new Vector3(0, 0, 1).applyQuaternion(rotation);
      const snapped = new Vector3(...snapMarkerForward(forward));
      expect(aimed.distanceTo(snapped)).toBeLessThan(1e-10);
      const up = new Vector3(0, 1, 0).applyQuaternion(rotation);
      const expectedUp = snapped.y ? new Vector3(0, 0, -snapped.y) : new Vector3(0, 1, 0);
      expect(up.distanceTo(expectedUp)).toBeLessThan(1e-10);
    }
    expect(snapMarkerForward([-1, 1, 1])).toEqual([-1, 0, 0]);
    expect(snapMarkerForward([0, 0, 0])).toEqual([0, 0, 1]);
  });

  it('composes snapped forward with THREE XYZ Euler rotations in local degrees', () => {
    const rotation: MarkerCell = [22.5, -71, 144];
    const local = new Quaternion().setFromEuler(new Euler(
      MathUtils.degToRad(rotation[0]), MathUtils.degToRad(rotation[1]), MathUtils.degToRad(rotation[2]), 'XYZ',
    ));
    for (const forward of [[-9, 1, 1], [7, 0, 0], [1, -5, 0], [1, 9, 0], [0, 1, -4], [0, 1, 9]]) {
      const base = markerRotation(forward);
      expect(resolveMarkerQuaternion(forward)).toEqual(base);
      expect(resolveMarkerQuaternion(forward, [0, 0, 0])).toEqual(base);
      const expected = new Quaternion(...base).multiply(local).toArray();
      resolveMarkerQuaternion(forward, rotation).forEach((value, i) => expect(value).toBeCloseTo(expected[i], 12));
    }
  });

  it('shares the GLB rotation with preview axes and logical labels but keeps the voxel outline fixed', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const guides = new SceneMarkerView();
    try {
      const project = emptyProject();
      project.world.set(0, 0, 0, 1);
      const cell: MarkerCell = [2, 3, 4];
      const forward: MarkerCell = [1, 0, 0];
      const rotation: MarkerCell = [31, -17, 23];
      project.markers = { origin: null, empties: [{ name: 'Socket', cell, forward, rotation }] };
      const expected = resolveMarkerQuaternion(forward, rotation);
      const glb = exportGlb(project);
      const jsonLength = new DataView(glb).getUint32(12, true);
      const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)));
      expect(json.nodes[1].rotation).toEqual(expected);

      guides.setMarkers(project.markers);
      const marker = guides.group.getObjectByName('Socket')!;
      const cross = marker.getObjectByName('Marker cross')!;
      const labels = marker.getObjectByName('Nearby face labels')!;
      const center = new Vector3(...markerCenter(cell));
      const expectedOrientation = new Quaternion(...expected);
      const outline = marker.children.find((child) => child.type === 'LineSegments')!;
      expect(outline.getWorldQuaternion(new Quaternion()).toArray()).toEqual([0, 0, 0, 1]);
      expect(cross.getWorldQuaternion(new Quaternion()).angleTo(expectedOrientation)).toBeLessThan(1e-7);
      expect(labels.getWorldQuaternion(new Quaternion()).angleTo(expectedOrientation)).toBeLessThan(1e-7);
      expect(labels.children[0].getWorldPosition(new Vector3()).distanceTo(
        new Vector3(0.465, 0, 0).applyQuaternion(expectedOrientation).add(center),
      )).toBeLessThan(1e-10);
      guides.update(center);
      expect(labels.visible).toBe(true);
      guides.update(new Vector3());
      expect(labels.visible).toBe(false);
    } finally {
      guides.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('round-trips optional marker data and rejects marker/voxel and marker/marker collisions', () => {
    const project = emptyProject();
    const legacy = serializeProject(project);
    expect(legacy).not.toHaveProperty('markers');
    expect(parseProject(legacy).markers).toBeUndefined();
    project.world.set(0, 0, 0, 1);
    project.markers = {
      origin: [-4, 0, 3],
      empties: [{ name: 'Socket', cell: [-7, 2, 0], forward: [-1, 0, 0] }],
    };
    const file = serializeProject(project);
    expect(parseProject(JSON.parse(JSON.stringify(file))).markers).toEqual(project.markers);
    expect(file.markers!.empties[0].cell).not.toBe(project.markers.empties[0].cell);
    expect(file.markers!.empties[0]).not.toHaveProperty('rotation');
    expect(() => parseProject({ ...file, markers: { ...file.markers, origin: [0, 0, 0] } })).toThrow();
    expect(() => parseProject({ ...file, markers: { ...file.markers, origin: [-7, 2, 0] } })).toThrow();
    expect(() => parseProject({ ...file, markers: { ...file.markers, origin: [0.25, 2, 0] } })).toThrow();
  });

  it('round-trips and clones optional Euler degrees, and rejects malformed triples', () => {
    const project = emptyProject();
    const rotation: MarkerCell = [-25.5, 370, 0];
    project.markers = { origin: null, empties: [{ name: 'Socket', cell: [0, 0, 0], forward: [0, 0, 1], rotation }] };
    const file = serializeProject(project);
    expect(file.markers!.empties[0].rotation).not.toBe(rotation);
    expect(parseProject(file).markers!.empties[0].rotation).not.toBe(file.markers!.empties[0].rotation);
    expect(parseProject(JSON.parse(JSON.stringify(file))).markers).toEqual(project.markers);
    for (const invalid of [null, [0, 0], [0, 0, 0, 0], [0, 0, NaN], [0, Infinity, 0], ['0', 0, 0], Array(3)]) {
      const marker = { ...file.markers!.empties[0], rotation: invalid };
      expect(() => parseProject({ ...file, markers: { origin: null, empties: [marker] } })).toThrow();
    }
  });
});

describe('Editor markers', () => {
  let editor: Editor;
  let events: VoxelRendererOptions;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('window', { localStorage: memoryStorage(), setInterval, clearInterval, setTimeout, clearTimeout });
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

  it('places unique named empties, moves one origin, and handles callback deletion', () => {
    expect(events.onMarkerEdit!('place', [1, 0, 0])).toBe(false);
    editor.setMarkerTool('empty');
    expect(renderer.setMarkerTool).toHaveBeenLastCalledWith('empty');
    expect(events.onMarkerEdit!('place', [1, 0, 0], [-2, 1, 0])).toBe(true);
    expect(events.onMarkerEdit!('place', [2, 0, 0])).toBe(true);
    expect(events.onMarkerEdit!('place', [1, 0, 0])).toBe(false);
    expect(editor.renameEmptyMarker([1, 0, 0], ' Empty 2 ')).toBe(false);
    expect(editor.renameEmptyMarker([1, 0, 0], ' Socket ')).toBe(true);
    expect(editor.getSnapshot().markers.empties).toEqual([
      { name: 'Socket', cell: [1, 0, 0], forward: [-1, 0, 0] },
      { name: 'Empty 2', cell: [2, 0, 0], forward: [0, 0, 1] },
    ]);
    editor.setMarkerTool('origin');
    editor.world.set(3, 0, 0, 1);
    expect(events.onMarkerEdit!('place', [3, 0, 0])).toBe(false);
    expect(events.onMarkerEdit!('place', [2, 0, 0])).toBe(false);
    expect(events.onMarkerEdit!('place', [4, 0, 0])).toBe(true);
    expect(events.onMarkerEdit!('place', [5, 0, 0])).toBe(true);
    expect(editor.getSnapshot().markers.origin).toEqual([5, 0, 0]);
    editor.setMarkerTool(null);
    expect(events.onMarkerEdit!('destroy', [4, 0, 0])).toBe(false);
    expect(events.onMarkerEdit!('destroy', [5, 0, 0])).toBe(true);
    expect(renderer.setMarkers).toHaveBeenLastCalledWith(editor.getSnapshot().markers);
    expect(editor.getSnapshot().markers.origin).toBeNull();
    editor.undo();
    expect(editor.getSnapshot().markers.origin).toEqual([5, 0, 0]);
    editor.undo();
    expect(editor.getSnapshot().markers.origin).toEqual([4, 0, 0]);
  });

  it('updates names and Euler degrees atomically on one undo step', () => {
    const cell: MarkerCell = [1, 0, 0];
    const rotation: MarkerCell = [15.25, -73, 110];
    editor.setMarkerTool('empty');
    editor.placeMarker(...cell);
    editor.placeMarker(2, 0, 0);
    const before = editor.getSnapshot();
    expect(editor.updateEmptyMarker(cell, { name: ' Empty 2 ', rotation })).toBe(false);
    expect(editor.updateEmptyMarker(cell, { name: ' Socket ', rotation: [Infinity, 0, 0] })).toBe(false);
    expect(editor.updateEmptyMarker(cell, { rotation: [0, 0, 0] })).toBe(false);
    expect(editor.getSnapshot().markers).toEqual(before.markers);
    expect(editor.getSnapshot().historyDepth).toBe(before.historyDepth);

    expect(editor.updateEmptyMarker(cell, { name: ' Socket ', rotation })).toBe(true);
    const after = editor.getSnapshot();
    expect(after.markers.empties[0]).toMatchObject({ name: 'Socket', rotation });
    expect(after.historyDepth).toBe(before.historyDepth + 1);
    expect(renderer.setMarkers).toHaveBeenLastCalledWith(after.markers);
    expect(editor.updateEmptyMarker(cell, { name: 'Socket', rotation })).toBe(false);
    rotation[0] = 180;
    expect(after.markers.empties[0].rotation).toEqual([15.25, -73, 110]);
    editor.undo();
    expect(editor.getSnapshot().markers).toEqual(before.markers);
    editor.redo();
    expect(editor.getSnapshot().markers).toEqual(after.markers);
    expect(editor.renameEmptyMarker(cell, 'Renamed')).toBe(true);
    expect(editor.getSnapshot().markers.empties[0]).toMatchObject({ name: 'Renamed', rotation: [15.25, -73, 110] });
  });

  it('keeps brush and curve previews and writes clear of marker cells on the shared timeline', () => {
    editor.setMarkerTool('origin');
    expect(editor.placeMarker(1, 0, 0)).toBe(true);
    editor.setMarkerTool(null);
    expect(events.previewCells!(1, 0, 0, [0, 1, 0])).toEqual([]);
    editor.applyEdit('place', 1, 0, 0);
    editor.applyEdit('place', 3, 0, 0);
    editor.commitStroke();
    editor.setCurvePlacement(true);
    editor.appendCurvePoint([0, 0, 0]);
    editor.appendCurvePoint([2, 0, 0]);
    expect(events.curvePreview!(null).cells).toEqual([[0, 0, 0], [2, 0, 0]]);
    expect(editor.confirmCurvePlacement()).toBe(2);
    expect(editor.world.get(1, 0, 0)).toBe(0);
    editor.undo();
    expect(editor.world.voxelCount).toBe(1);
    editor.undo();
    expect(editor.world.voxelCount).toBe(0);
    expect(editor.getSnapshot().markers.origin).toEqual([1, 0, 0]);
    editor.undo();
    expect(editor.getSnapshot().markers.origin).toBeNull();
    editor.redo();
    editor.redo();
    editor.redo();
    expect(editor.getSnapshot().markers.origin).toEqual([1, 0, 0]);
    expect(editor.world.voxelCount).toBe(3);
  });

  it('autosaves, loads, and resets marker-only projects', () => {
    editor.setMarkerTool('empty');
    editor.placeMarker(7, 1, 0, [0, -2, 0]);
    const expected = editor.getSnapshot().markers;
    const text = editor.saveProject();
    const saved = editor.runAutosave();
    expect(saved).not.toBeNull();
    editor.newProject();
    expect(editor.getSnapshot()).toMatchObject({ markers: EMPTY_MARKERS, markerTool: null, historyDepth: 0 });
    expect(editor.restoreAutosave(saved!.id)).toBe(true);
    expect(editor.getSnapshot().markers).toEqual(expected);
    editor.newProject();
    editor.loadProjectText(text);
    expect(editor.getSnapshot().markers).toEqual(expected);
    expect(editor.previewCells(7, 1, 0)).toEqual([]);
  });
});
