export type PlacementCell = [number, number, number];

export type PreviewSettings = {
  mode: 'wireframe' | 'ghost';
  cullInternal: boolean;
  cullBackFaces: boolean;
};

export const DEFAULT_PREVIEW_SETTINGS: PreviewSettings = {
  mode: 'ghost',
  cullInternal: true,
  cullBackFaces: true,
};

export interface PlacementPreviewEdges {
  /** Consecutive pairs of xyz vertices. */
  positions: Float32Array;
  /** One mask per segment: +X, -X, +Y, -Y, +Z, -Z in bits 0 through 5. */
  normalMasks: Uint8Array;
  cullBackFaces: boolean;
}

export interface PlacementPreviewGeometry {
  /** Consecutive outward-wound xyz triangles; empty in wireframe mode. */
  faces: Float32Array;
  /** Empty in ghost mode. */
  edges: PlacementPreviewEdges;
}

const GRID_CELL_LIMIT = 128;
const EMPTY_POSITIONS = new Float32Array(0);
const EMPTY_MASKS = new Uint8Array(0);

type FaceRows = Map<number, Set<number>>;
type GhostPlanes = Map<number, FaceRows>[];

type EdgeLine = {
  a: number;
  b: number;
  units: Map<number, number>;
};

type EdgeLines = Map<string, EdgeLine>[];

function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

/** Builds preview geometry in the same coordinate space as the integer unit-cell origins. */
export function buildPlacementPreview(
  cells: readonly PlacementCell[],
  options: PreviewSettings,
): PlacementPreviewGeometry {
  const occupied = new Map<string, PlacementCell>();
  for (const cell of cells) occupied.set(cellKey(...cell), cell);

  const ghost = options.mode === 'ghost';
  const grid = !ghost && !options.cullInternal && occupied.size <= GRID_CELL_LIMIT;
  const includeInternal = !options.cullInternal && (ghost || grid);
  const planes: GhostPlanes = [];
  const lines: EdgeLines = [];
  for (const cell of occupied.values()) {
    const neighbor: PlacementCell = [...cell];
    for (let axis = 0; axis < 3; axis++) {
      const uAxis = (axis + 1) % 3;
      const vAxis = (axis + 2) % 3;
      const u = cell[uAxis];
      const v = cell[vAxis];
      for (let side = 0; side < 2; side++) {
        if (!includeInternal) {
          neighbor[axis] = cell[axis] + (side === 0 ? 1 : -1);
          if (occupied.has(cellKey(...neighbor))) continue;
        }
        const direction = 2 * axis + side;
        const plane = cell[axis] + (side === 0 ? 1 : 0);
        if (ghost) {
          addFace(planes, direction, plane, u, v);
        } else {
          const normal = 1 << direction;
          addEdge(lines, uAxis, u, v, plane, normal, grid);
          addEdge(lines, uAxis, u, v + 1, plane, normal, grid);
          addEdge(lines, vAxis, v, plane, u, normal, grid);
          addEdge(lines, vAxis, v, plane, u + 1, normal, grid);
        }
      }
      neighbor[axis] = cell[axis];
    }
  }

  return {
    faces: ghost ? buildTriangles(planes) : EMPTY_POSITIONS,
    edges: ghost
      ? { positions: EMPTY_POSITIONS, normalMasks: EMPTY_MASKS, cullBackFaces: options.cullBackFaces }
      : buildSegments(lines, grid, options.cullBackFaces),
  };
}

function addFace(planes: GhostPlanes, direction: number, plane: number, u: number, v: number): void {
  const byPlane = planes[direction] ??= new Map();
  let rows = byPlane.get(plane);
  if (!rows) byPlane.set(plane, rows = new Map());
  let row = rows.get(v);
  if (!row) rows.set(v, row = new Set());
  row.add(u);
}

interface FaceRect { u: number; endU: number; v: number; endV: number }

function buildTriangles(planes: GhostPlanes): Float32Array {
  const positions: number[] = [];
  planes.forEach((byPlane, direction) => {
    const axis = direction >> 1;
    const reverse = (direction & 1) !== 0;
    const point: PlacementCell = [0, 0, 0];
    const uAxis = (axis + 1) % 3;
    const vAxis = (axis + 2) % 3;
    const vertex = (u: number, v: number) => {
      point[uAxis] = u;
      point[vAxis] = v;
      positions.push(...point);
    };
    const emit = ({ u, endU, v, endV }: FaceRect) => {
      // The cyclic axes have u x v pointing along the positive normal.
      vertex(u, v);
      if (reverse) vertex(u, endV);
      else vertex(endU, v);
      vertex(endU, endV);
      vertex(u, v);
      vertex(endU, endV);
      if (reverse) vertex(endU, v);
      else vertex(u, endV);
    };

    for (const [plane, rows] of byPlane) {
      point[axis] = plane;
      let active = new Map<number, FaceRect>();
      for (const v of [...rows.keys()].sort((a, b) => a - b)) {
        const row = rows.get(v)!;
        const next = new Map<number, FaceRect>();
        for (const u of row) {
          if (row.has(u - 1)) continue;
          let endU = u + 1;
          while (row.has(endU)) endU++;
          const previous = active.get(u);
          if (previous?.endU === endU && previous.endV === v) {
            previous.endV++;
            next.set(u, previous);
            active.delete(u);
          } else {
            next.set(u, { u, endU, v, endV: v + 1 });
          }
        }
        for (const rect of active.values()) emit(rect);
        active = next;
      }
      for (const rect of active.values()) emit(rect);
    }
  });
  return Float32Array.from(positions);
}

function addEdge(
  lines: EdgeLines, axis: number, start: number, a: number, b: number, normal: number, grid: boolean,
): void {
  const byLine = lines[axis] ??= new Map();
  const key = `${a},${b}`;
  let line = byLine.get(key);
  if (!line) byLine.set(key, line = { a, b, units: new Map() });
  const existing = line.units.get(start) ?? 0;
  // Adjacent faces with the same normal cancel their common coplanar seam.
  const mask = grid ? existing | normal : existing ^ normal;
  if (mask) line.units.set(start, mask);
  else line.units.delete(start);
}

function buildSegments(lines: EdgeLines, grid: boolean, cullBackFaces: boolean): PlacementPreviewEdges {
  const positions: number[] = [];
  const normalMasks: number[] = [];
  const point: PlacementCell = [0, 0, 0];
  lines.forEach((byLine, axis) => {
    for (const { a, b, units } of byLine.values()) {
      point[(axis + 1) % 3] = a;
      point[(axis + 2) % 3] = b;
      for (const [start, mask] of units) {
        if (!grid && units.get(start - 1) === mask) continue;
        let end = start + 1;
        if (!grid) while (units.get(end) === mask) end++;
        point[axis] = start;
        positions.push(...point);
        point[axis] = end;
        positions.push(...point);
        normalMasks.push(mask);
      }
    }
  });
  return { positions: Float32Array.from(positions), normalMasks: Uint8Array.from(normalMasks), cullBackFaces };
}

/**
 * Returns segments with at least one incident face facing the perspective camera.
 * Use a camera position in the geometry's coordinate space. Pass a scratch array
 * sized to edges.positions.length to reuse storage across camera moves.
 */
export function getVisiblePlacementEdges(
  edges: PlacementPreviewEdges,
  cameraPosition: readonly [number, number, number],
  cullBackFaces = edges.cullBackFaces,
  target?: Float32Array,
): Float32Array {
  const { positions, normalMasks } = edges;
  if (!cullBackFaces || !positions.length) return positions;
  const visible = target && target.length >= positions.length && target.buffer !== positions.buffer
    ? target
    : new Float32Array(positions.length);
  const [x, y, z] = cameraPosition;
  let written = 0;
  for (let i = 0, offset = 0; i < normalMasks.length; i++, offset += 6) {
    const mask = normalMasks[i];
    if ((mask & (x > positions[offset] ? 1 : x < positions[offset] ? 2 : 0))
      || (mask & (y > positions[offset + 1] ? 4 : y < positions[offset + 1] ? 8 : 0))
      || (mask & (z > positions[offset + 2] ? 16 : z < positions[offset + 2] ? 32 : 0))) {
      for (let j = 0; j < 6; j++) visible[written++] = positions[offset + j];
    }
  }
  return visible.subarray(0, written);
}
