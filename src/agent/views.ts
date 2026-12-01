import type { Box3, Vec3 } from './geometry';

/**
 * Camera presets for preview renders.
 *
 * Angles are degrees; azimuth 0 looks from +Z towards -Z (the front of a block),
 * 90 from +X. `margin` is not a distance: `cameraFor` fits the bounding box into
 * the frame first, then multiplies by the margin, so a wide landscape and a tall
 * tower both fill the image without per-scene tuning.
 */
export interface ViewPreset {
  id: string;
  label: string;
  azimuth: number;
  elevation: number;
  /** Framing padding; 1 fits exactly, 1.1 leaves a comfortable border. */
  margin: number;
  /** Vertical FOV. 38 matches the verification viewer's proportions. */
  fov?: number;
  ortho?: boolean;
  /** Look-at lift in bounding-radius units (hero views like a little headroom). */
  lift?: number;
}

export const VIEW_PRESETS: ViewPreset[] = [
  { id: 'hero', label: '主视 3/4', azimuth: 35, elevation: 28, margin: 1.06, fov: 38, lift: -0.085 },
  { id: 'front', label: '正面', azimuth: 0, elevation: 10, margin: 1.02, fov: 38 },
  { id: 'side', label: '侧面', azimuth: 90, elevation: 10, margin: 1.02, fov: 38 },
  { id: 'back', label: '背面', azimuth: 180, elevation: 12, margin: 1.02, fov: 38 },
  { id: 'top', label: '顶视', azimuth: 22, elevation: 74, margin: 1.04, fov: 38, lift: 0.02 },
  { id: 'topdown', label: '正俯', azimuth: 0, elevation: 90, margin: 1.06, fov: 38, ortho: true },
  { id: 'low', label: '低角', azimuth: 20, elevation: 3, margin: 1.06, fov: 42, lift: 0.2 },
  { id: 'closeup', label: '近景', azimuth: 32, elevation: 16, margin: 0.55, fov: 34, lift: 0.08 },
  { id: 'isometric', label: '等距', azimuth: 45, elevation: 35.264, margin: 1.08, fov: 30, ortho: true },
];

export const VIEW_IDS = VIEW_PRESETS.map((view) => view.id);
export const DEFAULT_VIEWS = ['hero', 'front', 'side', 'top'];

/** `sheet` expands to the standard contact sheet; aliases are view lists. */
export const VIEW_ALIASES: Record<string, string[]> = {
  sheet: ['hero', 'front', 'side', 'back', 'top', 'closeup'],
  turnaround: ['front', 'side', 'back'],
  contact: ['hero', 'front', 'side', 'back', 'top', 'closeup'],
  eye: ['low', 'closeup'],
  plan: ['top', 'topdown'],
};

export interface CameraOptions {
  focus?: Box3;
  target?: Vec3;
  azimuth?: number;
  elevation?: number;
  zoom?: number;
  /** Tighter framing margin (useful for elongated vehicles or props). */
  tight?: boolean;
}

export interface CameraSpec {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fov: number;
  ortho: boolean;
  /** Orthographic half-height in world units. */
  orthoHeight: number;
  distance: number;
  near: number;
  far: number;
}

/** Resolves a preset against a bounding box into a concrete, fitted camera. */
export function cameraFor(
  box: Box3,
  view: string | Partial<ViewPreset>,
  options: CameraOptions & { aspect?: number } = {},
): CameraSpec {
  const preset = typeof view === 'string' ? presetById(view) : { ...VIEW_PRESETS[0], ...view };
  const worldBox = box;
  box = options.focus ?? box;
  const aspect = Math.max(0.01, options.aspect ?? 4 / 3);
  const zoom = options.zoom && options.zoom > 0 ? options.zoom : 1;
  const baseMargin = options.focus ? 1.1 : preset.margin;
  const tightScale = options.tight ? 0.72 : 1;
  const margin = (baseMargin * tightScale) / zoom;
  const fov = preset.fov ?? 38;

  const center: Vec3 = [
    (box.min[0] + box.max[0] + 1) / 2,
    (box.min[1] + box.max[1] + 1) / 2,
    (box.min[2] + box.max[2] + 1) / 2,
  ];
  const radius = 0.5 * Math.hypot(
    box.max[0] - box.min[0] + 1,
    box.max[1] - box.min[1] + 1,
    box.max[2] - box.min[2] + 1,
  );
  const target: Vec3 = options.target ?? [center[0], center[1] + (preset.lift ?? 0) * radius, center[2]];

  const azimuth = ((options.azimuth ?? preset.azimuth) * Math.PI) / 180;
  const elevation = ((options.elevation ?? preset.elevation) * Math.PI) / 180;
  const direction: Vec3 = [
    Math.sin(azimuth) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(azimuth) * Math.cos(elevation),
  ];
  // Derive a consistent basis even when viewing straight down.
  const right: Vec3 = [Math.cos(azimuth), 0, -Math.sin(azimuth)];
  const up = cross(direction, right);

  const corners: Vec3[] = [];
  for (let corner = 0; corner < 8; corner++) {
    corners.push([
      (corner & 1 ? box.max[0] + 1 : box.min[0]) - target[0],
      (corner & 2 ? box.max[1] + 1 : box.min[1]) - target[1],
      (corner & 4 ? box.max[2] + 1 : box.min[2]) - target[2],
    ]);
  }

  let halfWidth = 0;
  let halfHeight = 0;
  for (const corner of corners) {
    halfWidth = Math.max(halfWidth, Math.abs(dot(corner, right)));
    halfHeight = Math.max(halfHeight, Math.abs(dot(corner, up)));
  }

  const tanVertical = Math.tan(((fov / 2) * Math.PI) / 180);
  const tanHorizontal = tanVertical * aspect;
  let fit = 0;
  let front = 0;
  for (const corner of corners) {
    const towardCamera = dot(corner, direction);
    const horizontal = Math.abs(dot(corner, right)) / tanHorizontal;
    const vertical = Math.abs(dot(corner, up)) / tanVertical;
    front = Math.max(front, towardCamera);
    fit = Math.max(fit, towardCamera + Math.max(horizontal, vertical) * margin);
  }
  const distance = preset.ortho ? Math.max(front + radius, radius * 3.2) : Math.max(fit, radius * 0.4);
  const worldExtent = Math.hypot(...worldBox.min.map((v, axis) => Math.max(Math.abs(v - target[axis]), Math.abs(worldBox.max[axis] + 1 - target[axis]))));
  return {
    position: [
      target[0] + direction[0] * distance,
      target[1] + direction[1] * distance,
      target[2] + direction[2] * distance,
    ],
    target,
    up,
    fov,
    ortho: preset.ortho === true,
    orthoHeight: Math.max(0.01, Math.max(halfHeight, halfWidth / aspect) * margin),
    distance,
    near: Math.max(0.005, (distance - worldExtent) * 0.5),
    far: Math.max(2, distance + worldExtent * 1.25 + 1),
  };
}

export function presetById(id: string): ViewPreset {
  const preset = VIEW_PRESETS.find((item) => item.id === id);
  if (!preset) {
    throw new Error(`未知视角 "${id}"。可用：${VIEW_IDS.join(', ')}，或别名 ${Object.keys(VIEW_ALIASES).join(', ')}`);
  }
  return preset;
}

/** Expands `sheet`, `turnaround`, ... into concrete preset ids. */
export function resolveViews(views: string[] | string | undefined): string[] {
  if (!views) return [...DEFAULT_VIEWS];
  const list = Array.isArray(views) ? views : [views];
  const out: string[] = [];
  for (const item of list) {
    const alias = Object.hasOwn(VIEW_ALIASES, item) ? VIEW_ALIASES[item] : undefined;
    if (alias) {
      for (const id of alias) if (!out.includes(id)) out.push(id);
      continue;
    }
    presetById(item);
    if (!out.includes(item)) out.push(item);
  }
  return out.length ? out : [...DEFAULT_VIEWS];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}
