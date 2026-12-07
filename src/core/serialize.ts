import { CHUNK_VOLUME } from './constants';
import {
  cloneMaterial,
  createDefaultHotbar,
  createDefaultMaterials,
  HOTBAR_SIZE,
  sanitizeMaterial,
  type HotbarState,
  type MaterialDef,
} from './materials';
import { VoxelWorld } from './voxelWorld';
import { readTimelapse, type TimelapseFrame } from './timelapse';
import {
  isMarkerAnchor,
  isMarkerCell,
  isMarkerRotation,
  isMirrorFacing,
  markerCellKey,
  normalizeEmptyMarkerName,
  snapMarkerForward,
  type Connectivity,
  type EmptyMarker,
  type GridCenterMode,
  type MarkerCell,
  type MirrorFacing,
  type SceneMarkers,
} from './markers';

export const PROJECT_FORMAT = 'pixel3d';
export const PROJECT_VERSION = 1;

export interface ProjectSettings {
  voxelSizeMm: number;
  connectivity?: Connectivity;
  symmetryMode?: GridCenterMode;
  originMode?: GridCenterMode;
  mirrorFacing?: MirrorFacing;
}

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  version: number;
  name: string;
  createdAt: string;
  settings: ProjectSettings;
  materials: MaterialDef[];
  hotbar: HotbarState;
  chunks: Array<{ c: [number, number, number]; encoding: 'u8-base64'; data: string }>;
  timelapse?: TimelapseFrame[];
  markers?: SceneMarkers;
}

export interface ProjectData {
  name: string;
  settings: ProjectSettings;
  materials: MaterialDef[];
  hotbar: HotbarState;
  world: VoxelWorld;
  timelapse?: TimelapseFrame[];
  markers?: SceneMarkers;
}

export function serializeProject(data: ProjectData): ProjectFile {
  const chunks: ProjectFile['chunks'] = [];
  for (const chunk of data.world.chunks.values()) {
    chunks.push({
      c: [chunk.cx, chunk.cy, chunk.cz],
      encoding: 'u8-base64',
      data: bytesToBase64(chunk.material),
    });
  }
  chunks.sort((a, b) => a.c[0] - b.c[0] || a.c[1] - b.c[1] || a.c[2] - b.c[2]);
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: data.name,
    createdAt: new Date().toISOString(),
    settings: { ...data.settings },
    materials: data.materials.map(cloneMaterial),
    hotbar: { slots: [...data.hotbar.slots], active: data.hotbar.active },
    chunks,
    ...(data.timelapse?.length ? { timelapse: data.timelapse.slice() } : {}),
    ...(data.markers ? { markers: {
      origin: data.markers.origin ? [...data.markers.origin] : null,
      ...(data.markers.mirrorOrigin === undefined ? {} : {
        mirrorOrigin: data.markers.mirrorOrigin ? [...data.markers.mirrorOrigin] : null,
      }),
      ...(data.markers.mirrorOrigin && data.markers.mirrorForward ? {
        mirrorForward: [...data.markers.mirrorForward],
      } : {}),
      empties: data.markers.empties.map(({ name, cell, forward, rotation, anchor }) => ({
        name, cell: [...cell], forward: [...forward],
        ...(rotation === undefined ? {} : { rotation: [...rotation] }),
        ...(anchor === undefined ? {} : { anchor: [...anchor] }),
      })),
    } } : {}),
  };
}

export function parseProject(input: unknown): ProjectData {
  if (!input || typeof input !== 'object') throw new Error('工程文件为空或格式错误');
  const file = input as Partial<ProjectFile>;
  if (file.format !== PROJECT_FORMAT) throw new Error('不是 PIXEL3D 工程文件');
  if (typeof file.version !== 'number' || file.version > PROJECT_VERSION) {
    throw new Error(`工程版本 ${String(file.version)} 高于当前支持的 ${PROJECT_VERSION}`);
  }
  if (!Array.isArray(file.materials) || file.materials.length === 0) {
    throw new Error('工程缺少材质');
  }
  if (file.materials.length > 255) throw new Error('材质数量超过 255');
  if (!Array.isArray(file.chunks)) throw new Error('工程缺少体素数据');
  if (file.chunks.length > 65536) throw new Error('chunk 数量超过上限');

  const materials = file.materials.map((material, index) =>
    sanitizeMaterial(material as MaterialDef, index + 1),
  );
  const ids = new Set(materials.map((material) => material.id));
  if (ids.size !== materials.length) throw new Error('材质 ID 重复');

  const world = new VoxelWorld();
  const materialIds = new Set(materials.map((material) => material.id));
  for (const chunk of file.chunks) {
    if (!Array.isArray(chunk.c) || chunk.c.length !== 3) throw new Error('chunk 坐标无效');
    if (chunk.encoding !== 'u8-base64') throw new Error('不支持的 chunk 编码');
    if (typeof chunk.data !== 'string') throw new Error('chunk 数据无效');
    const bytes = base64ToBytes(chunk.data);
    if (bytes.length !== CHUNK_VOLUME) throw new Error('chunk 数据长度错误');
    const [cx, cy, cz] = chunk.c;
    if (![cx, cy, cz].every((value) => Number.isInteger(value))) {
      throw new Error('chunk 坐标必须为整数');
    }
    const baseX = cx * 32;
    const baseY = cy * 32;
    const baseZ = cz * 32;
    for (let z = 0; z < 32; z++) {
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const material = bytes[x + 32 * (y + 32 * z)];
          if (material !== 0) {
            if (!materialIds.has(material)) {
              throw new Error(`体素引用了不存在的材质 #${material}`);
            }
            world.set(baseX + x, baseY + y, baseZ + z, material);
          }
        }
      }
    }
  }

  const hotbar = sanitizeHotbar(file.hotbar, materials);
  const name = typeof file.name === 'string' ? file.name.slice(0, 80) : 'untitled';
  const voxelSizeMm =
    typeof file.settings?.voxelSizeMm === 'number' && file.settings.voxelSizeMm > 0
      ? Math.min(100, file.settings.voxelSizeMm)
      : 1;

  const timelapse = readTimelapse(file.timelapse);
  const markers = file.markers === undefined ? undefined : parseMarkers(file.markers);
  const settings: ProjectSettings = { voxelSizeMm };
  const { connectivity, symmetryMode, originMode, mirrorFacing } = file.settings ?? {};
  if (connectivity === 'faces' || connectivity === 'edges' || connectivity === 'floating') settings.connectivity = connectivity;
  if (symmetryMode === 'odd' || symmetryMode === 'even') settings.symmetryMode = symmetryMode;
  if (originMode === 'odd' || originMode === 'even') settings.originMode = originMode;
  if (isMirrorFacing(mirrorFacing)) settings.mirrorFacing = mirrorFacing;
  return {
    name, settings, materials, hotbar, world,
    ...(timelapse?.length ? { timelapse } : {}),
    ...(markers ? { markers } : {}),
  };
}

function parseMarkers(input: unknown): SceneMarkers {
  if (!input || typeof input !== 'object') throw new Error('场景标记格式无效');
  const { origin, mirrorOrigin, mirrorForward, empties } = input as Partial<SceneMarkers>;
  if ((origin !== null && !isMarkerCell(origin)) || !Array.isArray(empties)) {
    throw new Error('场景标记格式无效');
  }
  if (mirrorForward !== undefined && !isMarkerCell(mirrorForward)) throw new Error('镜像标记方向无效');
  const cells = new Set<string>();
  const names = new Set<string>();
  function readCell(cell: unknown): MarkerCell {
    if (!isMarkerCell(cell)) throw new Error('标记坐标必须为整数');
    const key = markerCellKey(...cell);
    if (cells.has(key)) throw new Error('场景标记不能占用同一格');
    cells.add(key);
    return [...cell];
  }
  return {
    origin: origin === null ? null : readCell(origin),
    ...(mirrorOrigin === undefined ? {} : { mirrorOrigin: mirrorOrigin === null ? null : readCell(mirrorOrigin) }),
    ...(mirrorOrigin && mirrorForward ? { mirrorForward: snapMarkerForward(mirrorForward) } : {}),
    empties: Array.from(empties, (empty: Partial<EmptyMarker> | null): EmptyMarker => {
      if (!empty || typeof empty.name !== 'string' || !Array.isArray(empty.forward)
        || empty.forward.length !== 3 || ![...empty.forward].every(Number.isFinite)) {
        throw new Error('空物体标记格式无效');
      }
      const { rotation, anchor } = empty;
      if (anchor !== undefined && !isMarkerAnchor(anchor)) throw new Error('空物体锚点必须为三个 -1、0 或 1');
      if (rotation !== undefined && !isMarkerRotation(rotation)) throw new Error('空物体标记旋转必须为三个有限数字');
      const name = normalizeEmptyMarkerName(empty.name);
      if (!name || names.has(name)) throw new Error('空物体标记名称为空或重复');
      names.add(name);
      return {
        name, cell: readCell(empty.cell), forward: snapMarkerForward(empty.forward),
        ...(rotation === undefined ? {} : { rotation: [...rotation] }),
        ...(anchor === undefined ? {} : { anchor: [...anchor] }),
      };
    }),
  };
}

export function emptyProject(name = 'untitled'): ProjectData {
  const materials = createDefaultMaterials();
  return {
    name,
    settings: { voxelSizeMm: 1 },
    materials,
    hotbar: createDefaultHotbar(materials),
    world: new VoxelWorld(),
  };
}

function sanitizeHotbar(input: unknown, materials: MaterialDef[]): HotbarState {
  const fallback = createDefaultHotbar(materials);
  if (!input || typeof input !== 'object') return fallback;
  const candidate = input as Partial<HotbarState>;
  const valid = new Set(materials.map((material) => material.id));
  const slots = Array.from({ length: HOTBAR_SIZE }, (_, index) => {
    const value = Array.isArray(candidate.slots) ? candidate.slots[index] : undefined;
    return typeof value === 'number' && valid.has(value) ? value : 0;
  });
  const active = Number.isInteger(candidate.active) ? Number(candidate.active) : 0;
  return { slots, active: Math.min(HOTBAR_SIZE - 1, Math.max(0, active ?? 0)) };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
}

export function base64ToBytes(value: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(value, 'base64'));
}
