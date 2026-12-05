export type MarkerCell = [number, number, number];
export type MarkerTool = 'empty' | 'origin';

export interface EmptyMarker {
  name: string;
  cell: MarkerCell;
  forward: MarkerCell;
  /** Local XYZ Euler angles in degrees, relative to the snapped forward. */
  rotation?: MarkerCell;
}

export interface SceneMarkers {
  origin: MarkerCell | null;
  empties: readonly EmptyMarker[];
}

export const EMPTY_MARKERS: SceneMarkers = Object.freeze({ origin: null, empties: Object.freeze([]) });
const QUARTER_TURN_COMPONENT = Math.SQRT1_2;

export function markerCenter([x, y, z]: readonly number[]): MarkerCell {
  return [x + 0.5, y + 0.5, z + 0.5];
}

/** Snap to the nearest signed world axis. Ties prefer X, then Y, then Z. */
export function snapMarkerForward([x, y, z]: readonly number[]): MarkerCell {
  if (![x, y, z].every(Number.isFinite) || (x === 0 && y === 0 && z === 0)) return [0, 0, 1];
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax >= ay && ax >= az) return [x < 0 ? -1 : 1, 0, 0];
  if (ay >= az) return [0, y < 0 ? -1 : 1, 0];
  return [0, 0, z < 0 ? -1 : 1];
}

/** Rotate local +Z to the snapped forward, keeping local +Y upright when possible. */
export function markerRotation(forward: readonly number[]): [number, number, number, number] {
  const [x, y, z] = snapMarkerForward(forward);
  if (x !== 0) return [0, x * QUARTER_TURN_COMPONENT, 0, QUARTER_TURN_COMPONENT];
  if (y !== 0) return [-y * QUARTER_TURN_COMPONENT, 0, 0, QUARTER_TURN_COMPONENT];
  return z < 0 ? [0, 1, 0, 0] : [0, 0, 0, 1];
}

/** Compose snapped forward with a local XYZ Euler rotation; returns XYZW. */
export function resolveMarkerQuaternion(forward: readonly number[], rotation?: MarkerCell): [number, number, number, number] {
  const base = markerRotation(forward);
  if (!rotation || rotation.every((angle) => angle === 0)) return base;

  const [x, y, z] = rotation.map((angle) => angle * (Math.PI / 360));
  const cx = Math.cos(x), cy = Math.cos(y), cz = Math.cos(z);
  const sx = Math.sin(x), sy = Math.sin(y), sz = Math.sin(z);
  const lx = sx * cy * cz + cx * sy * sz;
  const ly = cx * sy * cz - sx * cy * sz;
  const lz = cx * cy * sz + sx * sy * cz;
  const lw = cx * cy * cz - sx * sy * sz;
  const [bx, by, bz, bw] = base;
  return [
    bx * lw + bw * lx + by * lz - bz * ly,
    by * lw + bw * ly + bz * lx - bx * lz,
    bz * lw + bw * lz + bx * ly - by * lx,
    bw * lw - bx * lx - by * ly - bz * lz,
  ];
}

export function isMarkerRotation(value: unknown): value is MarkerCell {
  return Array.isArray(value) && value.length === 3 && Number.isFinite(value[0])
    && Number.isFinite(value[1]) && Number.isFinite(value[2]);
}

export function getExportOrigin(markers?: SceneMarkers): MarkerCell {
  return markers?.origin ? markerCenter(markers.origin) : [0, 0, 0];
}

export function isMarkerCell(value: unknown): value is MarkerCell {
  return Array.isArray(value) && value.length === 3 && Number.isSafeInteger(value[0])
    && Number.isSafeInteger(value[1]) && Number.isSafeInteger(value[2]);
}

export function sameMarkerCell(a: MarkerCell | null, b: MarkerCell): boolean {
  return a !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

export function markerCellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function hasMarkerAt(markers: SceneMarkers, x: number, y: number, z: number): boolean {
  const cell: MarkerCell = [x, y, z];
  return sameMarkerCell(markers.origin, cell) || markers.empties.some((marker) => sameMarkerCell(marker.cell, cell));
}

export function normalizeEmptyMarkerName(value: string): string {
  return value.trim().slice(0, 64).trimEnd();
}

export function nextEmptyMarkerName(names: ReadonlySet<string>): string {
  let id = 1;
  while (names.has(`Empty ${id}`)) id += 1;
  return `Empty ${id}`;
}
