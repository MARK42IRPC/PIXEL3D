/**
 * Build-tool brushes: a single voxel, or a line / plane / sphere / cube stamp
 * anchored to the aimed cell. Everything here is pure so the editor, the ghost
 * preview and the tests all derive cells the same way.
 *
 * A stamp has an axis *and a direction along it*: a wall placed on the ceiling
 * has to grow downwards, and a locked axis has to be able to point at the
 * negative side too. `resolveBrushDirection` supplies both, and `brushCells`
 * mirrors the stamp through the anchor cell when the direction is negative.
 */
export type BrushShape = 'single' | 'line' | 'plane' | 'sphere' | 'cube';
export type BrushAnchor = 'center' | 'corner' | 'edge' | 'face';
export type BrushAxis = 0 | 1 | 2;
/** Which way the stamp grows along its axis: +1 towards larger coordinates. */
export type BrushSign = 1 | -1;

export interface BrushState {
  shape: BrushShape;
  anchor: BrushAnchor;
  /** Requested diameter / edge length. Clamped per shape when used. */
  size: number;
  /** null follows the aimed face normal; an explicit axis overrides it. */
  axis: BrushAxis | null;
  /** Growth direction for a locked axis. Following the normal supplies it otherwise. */
  axisSign: BrushSign;
}

export interface BrushDirection {
  axis: BrushAxis;
  sign: BrushSign;
}

export const BRUSH_SHAPES: BrushShape[] = ['single', 'line', 'plane', 'sphere', 'cube'];
export const BRUSH_ANCHORS: BrushAnchor[] = ['center', 'corner', 'edge', 'face'];

export const BRUSH_SHAPE_LABELS: Record<BrushShape, string> = {
  single: '单点',
  line: '长条',
  plane: '平面',
  sphere: '球体',
  cube: '立方体',
};

export const BRUSH_ANCHOR_LABELS: Record<BrushAnchor, string> = {
  center: '中心点',
  corner: '角落',
  edge: '边中心',
  face: '面中心',
};

export const AXIS_LABELS = ['X', 'Y', 'Z'] as const;

export const DEFAULT_BRUSH: BrushState = {
  shape: 'single',
  anchor: 'center',
  size: 4,
  axis: null,
  axisSign: 1,
};

/** `+Y`, `-X`, ... Used by the HUD, the tool panel and the toast readout. */
export function signedAxisLabel(axis: BrushAxis, sign: BrushSign): string {
  return (sign < 0 ? '-' : '+') + AXIS_LABELS[axis];
}

/**
 * Largest useful size per shape. Sphere and cube grow cubically, so they are
 * capped lower to keep a single stamp inside a reasonable cell budget.
 */
export function brushSizeLimit(shape: BrushShape): number {
  switch (shape) {
    case 'single':
      return 1;
    case 'sphere':
    case 'cube':
      return 32;
    default:
      return 64;
  }
}

export function clampBrushSize(shape: BrushShape, size: number): number {
  const limit = brushSizeLimit(shape);
  if (!Number.isFinite(size)) return Math.min(DEFAULT_BRUSH.size, limit);
  return Math.max(1, Math.min(limit, Math.round(size)));
}

/** Extent of the stamp's bounding box, in cells, per world axis. */
export function brushExtents(
  shape: BrushShape,
  size: number,
  axis: BrushAxis,
): [number, number, number] {
  const span = clampBrushSize(shape, size);
  const extents: [number, number, number] = [1, 1, 1];
  switch (shape) {
    case 'single':
      return extents;
    case 'line':
      extents[axis] = span;
      return extents;
    case 'plane':
      extents[(axis + 1) % 3] = span;
      extents[(axis + 2) % 3] = span;
      return extents;
    default:
      return [span, span, span];
  }
}

/**
 * Where the aimed cell sits inside the bounding box, per axis. `center` puts it
 * in the middle, `corner` at the box minimum, `edge` at the middle of one edge
 * and `face` at the centre of one face. The box is built in the positive
 * direction; a negative brush sign mirrors it around the anchor cell.
 */
function anchorHomes(
  anchor: BrushAnchor,
  axis: BrushAxis,
  extents: [number, number, number],
): [number, number, number] {
  const middles = extents.map((extent) => Math.floor((extent - 1) / 2));
  switch (anchor) {
    case 'center':
      return [middles[0], middles[1], middles[2]];
    case 'corner':
      return [0, 0, 0];
    case 'face': {
      const homes: [number, number, number] = [middles[0], middles[1], middles[2]];
      homes[axis] = 0;
      return homes;
    }
    case 'edge': {
      // The edge runs along the first axis perpendicular to the stamp axis and
      // sits at the near corner of the other one.
      const edgeAxis = (axis + 1) % 3;
      const homes: [number, number, number] = [0, 0, 0];
      homes[edgeAxis] = middles[edgeAxis];
      return homes;
    }
  }
}

/**
 * Resolves the stamp axis *and* its direction. An explicit override wins and
 * keeps its own sign; otherwise the dominant component of the aimed face
 * normal decides both, so a stamp grows out of the surface the crosshair is on
 * instead of digging into the block behind it.
 */
export function resolveBrushDirection(
  state: Pick<BrushState, 'axis' | 'axisSign'>,
  normal: readonly [number, number, number],
): BrushDirection {
  if (state.axis !== null) {
    return { axis: state.axis, sign: state.axisSign === -1 ? -1 : 1 };
  }
  const [nx, ny, nz] = normal;
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (ax === 0 && ay === 0 && az === 0) return { axis: 1, sign: 1 };
  if (ax >= ay && ax >= az) return { axis: 0, sign: nx < 0 ? -1 : 1 };
  if (ay >= az) return { axis: 1, sign: ny < 0 ? -1 : 1 };
  return { axis: 2, sign: nz < 0 ? -1 : 1 };
}

/** Axis-only convenience wrapper; callers that care about direction use the above. */
export function resolveBrushAxis(
  state: Pick<BrushState, 'axis'>,
  normal: readonly [number, number, number],
): BrushAxis {
  return resolveBrushDirection({ axis: state.axis, axisSign: 1 }, normal).axis;
}

const SPHERE_CACHE = new Map<string, ReadonlyArray<readonly [number, number, number]>>();

function sphereOffsets(size: number): ReadonlyArray<readonly [number, number, number]> {
  const cached = SPHERE_CACHE.get(String(size));
  if (cached) return cached;
  const radius = size / 2;
  const center = size / 2;
  const limit = radius * radius;
  const offsets: Array<readonly [number, number, number]> = [];
  for (let x = 0; x < size; x++) {
    const dx = x + 0.5 - center;
    for (let y = 0; y < size; y++) {
      const dy = y + 0.5 - center;
      for (let z = 0; z < size; z++) {
        const dz = z + 0.5 - center;
        if (dx * dx + dy * dy + dz * dz <= limit) offsets.push([x, y, z]);
      }
    }
  }
  SPHERE_CACHE.set(String(size), offsets);
  return offsets;
}

/**
 * Cells covered by a stamp whose anchor cell is `target`. A negative `sign`
 * mirrors the whole stamp through the anchor along `axis`. Returned in a stable
 * order with duplicates removed, so callers can replay it deterministically.
 */
export function brushCells(
  shape: BrushShape,
  anchor: BrushAnchor,
  size: number,
  axis: BrushAxis,
  target: readonly [number, number, number],
  sign: BrushSign = 1,
): Array<[number, number, number]> {
  if (shape === 'single') return [[target[0], target[1], target[2]]];

  const extents = brushExtents(shape, size, axis);
  const homes = anchorHomes(anchor, axis, extents);
  const origin: [number, number, number] = [
    target[0] - homes[0],
    target[1] - homes[1],
    target[2] - homes[2],
  ];

  const cells: Array<[number, number, number]> = [];
  const seen = new Set<string>();
  const push = (x: number, y: number, z: number): void => {
    // Mirroring through the anchor keeps the anchor cell fixed and flips every
    // offset, which is exactly "grow the other way".
    const mx = axis === 0 && sign < 0 ? target[0] * 2 - x : x;
    const my = axis === 1 && sign < 0 ? target[1] * 2 - y : y;
    const mz = axis === 2 && sign < 0 ? target[2] * 2 - z : z;
    const key = `${mx},${my},${mz}`;
    if (seen.has(key)) return;
    seen.add(key);
    cells.push([mx, my, mz]);
  };

  if (shape === 'sphere') {
    const offsets = sphereOffsets(extents[0]);
    for (const [ox, oy, oz] of offsets) {
      push(origin[0] + ox, origin[1] + oy, origin[2] + oz);
    }
    return cells;
  }

  for (let x = 0; x < extents[0]; x++) {
    for (let y = 0; y < extents[1]; y++) {
      for (let z = 0; z < extents[2]; z++) {
        push(origin[0] + x, origin[1] + y, origin[2] + z);
      }
    }
  }
  return cells;
}

/** Number of cells a stamp would touch, without materialising them. */
export function brushCellCount(shape: BrushShape, size: number, axis: BrushAxis): number {
  if (shape === 'single') return 1;
  if (shape === 'sphere') return sphereOffsets(clampBrushSize(shape, size)).length;
  const extents = brushExtents(shape, size, axis);
  return extents[0] * extents[1] * extents[2];
}

/** R cycle order: follow the normal, then every signed axis. */
export const BRUSH_DIRECTIONS: ReadonlyArray<{ axis: BrushAxis | null; sign: BrushSign }> = [
  { axis: null, sign: 1 },
  { axis: 0, sign: 1 },
  { axis: 0, sign: -1 },
  { axis: 1, sign: 1 },
  { axis: 1, sign: -1 },
  { axis: 2, sign: 1 },
  { axis: 2, sign: -1 },
];

export function brushDirectionIndex(axis: BrushAxis | null, sign: BrushSign): number {
  const found = BRUSH_DIRECTIONS.findIndex(
    (option) => option.axis === axis && (axis === null || option.sign === sign),
  );
  return found < 0 ? 0 : found;
}

export function brushSummary(state: BrushState, axis: BrushAxis, sign: BrushSign = 1): string {
  if (state.shape === 'single') return BRUSH_SHAPE_LABELS.single;
  const size = clampBrushSize(state.shape, state.size);
  const parts: string[] = [BRUSH_SHAPE_LABELS[state.shape], `${size}`];
  if (state.shape === 'line' || state.shape === 'plane') {
    parts.push(`轴 ${signedAxisLabel(axis, sign)}`);
  }
  parts.push(BRUSH_ANCHOR_LABELS[state.anchor]);
  return parts.join(' · ');
}
