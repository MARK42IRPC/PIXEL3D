import {
  EMPTY_MARKERS, hasMarkerAt, nextEmptyMarkerName, normalizeEmptyMarkerName, sameMarkerCell,
  type EmptyMarker, type MarkerCell, type SceneMarkers,
} from '../core/markers';
import type { VoxelWorld } from '../core/voxelWorld';

const worldMarkers = new WeakMap<VoxelWorld, SceneMarkers>();

export function getAgentMarkers(world: VoxelWorld): SceneMarkers | undefined {
  return worldMarkers.get(world);
}

export function setAgentMarkers(world: VoxelWorld, markers: SceneMarkers | undefined): void {
  if (markers) worldMarkers.set(world, markers);
  else worldMarkers.delete(world);
}

export type MarkerOp =
  | { op: 'setOrigin'; cell: MarkerCell }
  | { op: 'setMirrorOrigin'; cell: MarkerCell; forward?: MarkerCell }
  | { op: 'clearOrigin' }
  | { op: 'clearMirrorOrigin' }
  | { op: 'placeEmpty'; cell: MarkerCell; name?: string; forward?: MarkerCell; rotation?: MarkerCell; anchor?: EmptyMarker['anchor'] }
  | { op: 'editEmpty'; cell: MarkerCell; name?: string; rotation?: MarkerCell; anchor?: EmptyMarker['anchor'] }
  | { op: 'removeEmpty'; cell: MarkerCell };

export function applyMarkerOp(world: VoxelWorld, op: MarkerOp): void {
  const markers = getAgentMarkers(world) ?? EMPTY_MARKERS;
  if (op.op === 'clearOrigin' || op.op === 'clearMirrorOrigin') {
    if (op.op === 'clearOrigin' && markers.origin) setAgentMarkers(world, { ...markers, origin: null });
    if (op.op === 'clearMirrorOrigin' && markers.mirrorOrigin) {
      const { mirrorForward: _forward, ...remaining } = markers;
      setAgentMarkers(world, { ...remaining, mirrorOrigin: null });
    }
    return;
  }
  if (op.op === 'setOrigin' || op.op === 'setMirrorOrigin' || op.op === 'placeEmpty') {
    const { cell } = op;
    const key = op.op === 'setOrigin' ? 'origin' : 'mirrorOrigin';
    if (op.op !== 'placeEmpty' && sameMarkerCell(markers[key], cell)) {
      if (op.op === 'setMirrorOrigin' && op.forward && !sameMarkerCell(markers.mirrorForward, op.forward)) {
        setAgentMarkers(world, { ...markers, mirrorForward: [...op.forward] });
      }
      return;
    }
    if (hasMarkerAt(markers, ...cell)) throw new Error(`标记与其他标记重叠：[${cell}]`);
    if (op.op === 'setOrigin') {
      setAgentMarkers(world, { ...markers, origin: [...cell] });
      return;
    }
    if (op.op === 'setMirrorOrigin') {
      const { mirrorForward: _forward, ...remaining } = markers;
      setAgentMarkers(world, { ...remaining, mirrorOrigin: [...cell], ...(op.forward ? { mirrorForward: [...op.forward] } : {}) });
      return;
    }
    const names = new Set(markers.empties.map(({ name }) => name));
    const name = op.name === undefined ? nextEmptyMarkerName(names) : normalizeEmptyMarkerName(op.name);
    if (names.has(name)) throw new Error(`空物体标记名称重复：${name}`);
    const empty: EmptyMarker = {
      name, cell: [...cell], forward: op.forward ? [...op.forward] : [0, 0, 1],
      ...(op.rotation === undefined ? {} : { rotation: [...op.rotation] }),
      ...(op.anchor === undefined ? {} : { anchor: [...op.anchor] }),
    };
    setAgentMarkers(world, { ...markers, empties: [...markers.empties, empty] });
    return;
  }
  const index = markers.empties.findIndex(({ cell }) => sameMarkerCell(cell, op.cell));
  if (index < 0) throw new Error(`该坐标没有空物体标记：[${op.cell}]`);
  const empties = [...markers.empties];
  if (op.op === 'removeEmpty') {
    empties.splice(index, 1);
  } else {
    const empty = empties[index];
    const name = op.name === undefined ? empty.name : normalizeEmptyMarkerName(op.name);
    if (name !== empty.name && empties.some((other) => other.name === name)) throw new Error(`空物体标记名称重复：${name}`);
    empties[index] = {
      ...empty, name,
      ...(op.rotation === undefined ? {} : { rotation: [...op.rotation] }),
      ...(op.anchor === undefined ? {} : { anchor: [...op.anchor] }),
    };
  }
  setAgentMarkers(world, { ...markers, empties });
}
