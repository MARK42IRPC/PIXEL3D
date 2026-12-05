import {
  EMPTY_MARKERS, markerCellKey, nextEmptyMarkerName, normalizeEmptyMarkerName, sameMarkerCell,
  type EmptyMarker, type MarkerCell, type SceneMarkers,
} from '../core/markers';
import type { VoxelWorld } from '../core/voxelWorld';

interface MarkerState {
  markers: SceneMarkers;
  occupied: ReadonlySet<string>;
}

const worldMarkers = new WeakMap<VoxelWorld, MarkerState>();

export function getAgentMarkers(world: VoxelWorld): SceneMarkers | undefined {
  return worldMarkers.get(world)?.markers;
}

export function setAgentMarkers(world: VoxelWorld, markers: SceneMarkers | undefined): void {
  if (!markers) {
    worldMarkers.delete(world);
    return;
  }
  const occupied = new Set(markers.empties.map(({ cell }) => markerCellKey(...cell)));
  if (markers.origin) occupied.add(markerCellKey(...markers.origin));
  worldMarkers.set(world, { markers, occupied });
}

export function isAgentMarkerCell(world: VoxelWorld, x: number, y: number, z: number): boolean {
  const state = worldMarkers.get(world);
  return !!state?.occupied.size && state.occupied.has(markerCellKey(x, y, z));
}

export type MarkerOp =
  | { op: 'setOrigin'; cell: MarkerCell }
  | { op: 'clearOrigin' }
  | { op: 'placeEmpty'; cell: MarkerCell; name?: string; forward?: MarkerCell; rotation?: MarkerCell }
  | { op: 'editEmpty'; cell: MarkerCell; name?: string; rotation?: MarkerCell }
  | { op: 'removeEmpty'; cell: MarkerCell };

export function applyMarkerOp(world: VoxelWorld, op: MarkerOp): void {
  const markers = getAgentMarkers(world) ?? EMPTY_MARKERS;
  if (op.op === 'clearOrigin') {
    if (markers.origin) setAgentMarkers(world, { ...markers, origin: null });
    return;
  }
  if (op.op === 'setOrigin' || op.op === 'placeEmpty') {
    const { cell } = op;
    if (op.op === 'setOrigin' && sameMarkerCell(markers.origin, cell)) return;
    if (world.get(...cell) !== 0 || isAgentMarkerCell(world, ...cell)) throw new Error(`标记与其他标记或体素重叠：[${cell}]`);
    if (op.op === 'setOrigin') {
      setAgentMarkers(world, { ...markers, origin: [...cell] });
      return;
    }
    const names = new Set(markers.empties.map(({ name }) => name));
    const name = op.name === undefined ? nextEmptyMarkerName(names) : normalizeEmptyMarkerName(op.name);
    if (names.has(name)) throw new Error(`空物体标记名称重复：${name}`);
    const empty: EmptyMarker = {
      name, cell: [...cell], forward: op.forward ? [...op.forward] : [0, 0, 1],
      ...(op.rotation === undefined ? {} : { rotation: [...op.rotation] }),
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
    };
  }
  setAgentMarkers(world, { ...markers, empties });
}
