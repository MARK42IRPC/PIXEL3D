import {
  createDefaultHotbar,
  createZeroRandomization,
  EMISSIVE_INTENSITY_MAX,
  HOTBAR_SIZE,
  sanitizeRandomization,
  type MaterialDef,
} from '../core/materials';
import { parseProject, serializeProject, type ProjectFile, type ProjectSettings } from '../core/serialize';
import type { HotbarState } from '../core/materials';
import { VoxelWorld } from '../core/voxelWorld';
import { hexToLinear } from '../core/color';
import type { MaterialSeed } from './presets';
import type { VoxelBuilder } from './builder';
import type { TimelapseFrame } from '../core/timelapse';
import type { SceneMarkers } from '../core/markers';
import { getAgentMarkers, setAgentMarkers } from './markers';

/**
 * Workspace files, not just a scene dump.
 *
 * `scene.pixel3d.json` is the same format the browser editor imports, so any
 * scene an agent builds opens there unchanged. `materials.json` keeps the
 * palette as authoring seeds (names, no ids) so a rename or a reload cannot
 * silently renumber materials.
 */
export const AGENT_FORMAT = 'pixel3d-agent';
export const AGENT_VERSION = 1;

export interface AgentProject {
  format: typeof AGENT_FORMAT;
  version: number;
  name: string;
  createdAt: string;
  note?: string;
  materials: Array<MaterialSeed & { id: number }>;
}

export interface LoadedScene {
  world: VoxelWorld;
  name: string;
  materialSeeds: Array<MaterialSeed & { id: number }>;
  voxelSizeMm: number;
  hotbar: number[];
  hotbarActive: number;
  settings: ProjectSettings;
  timelapse?: TimelapseFrame[];
  readonly markers?: SceneMarkers;
}

export function readProject(input: unknown): LoadedScene {
  const { world, name, materials, settings, hotbar, timelapse, markers } = parseProject(input);
  setAgentMarkers(world, markers);
  setAgentSettings(world, settings);
  sourceProjects.set(world, { name, hotbar });
  return {
    world, name, materialSeeds: materials, hotbar: hotbar.slots, hotbarActive: hotbar.active, timelapse,
    get voxelSizeMm() { return getAgentSettings(world).voxelSizeMm; },
    get settings() { return { ...getAgentSettings(world) }; },
    get markers() { return structuredClone(getAgentMarkers(world)); },
  };
}

const sourceProjects = new WeakMap<VoxelWorld, { name: string; hotbar: HotbarState }>();
const projectSettings = new WeakMap<VoxelWorld, ProjectSettings>();
const defaultSettings: Readonly<ProjectSettings> = Object.freeze({ voxelSizeMm: 1 });

export function getAgentSettings(world: VoxelWorld): Readonly<ProjectSettings> {
  return projectSettings.get(world) ?? defaultSettings;
}

export function setAgentSettings(world: VoxelWorld, settings: Readonly<ProjectSettings>): void {
  projectSettings.set(world, { ...settings });
}

/** Builds the portable scene file for the current builder state. */
export function toProjectFile(
  builder: VoxelBuilder,
  options: { name?: string; voxelSizeMm?: number; settings?: ProjectSettings; note?: string; hotbar?: number[] | HotbarState; hotbarActive?: number } = {},
): ProjectFile {
  const seeds = builder.materialSeeds();
  const materials: MaterialDef[] = seeds.map((seed) => ({
    id: seed.id,
    name: seed.name,
    baseColor: seed.baseColor,
    metallic: clamp(seed.metallic ?? 0, 0, 1),
    roughness: clamp(seed.roughness ?? 0.8, 0, 1),
    emissive: seed.emissive ?? '#000000',
    emissiveIntensity: clamp(seed.emissiveIntensity ?? 0, 0, EMISSIVE_INTENSITY_MAX),
    subsurface: clamp(seed.subsurface ?? 0, 0, 1),
    randomization: sanitizeRandomization(seed.randomization ?? createZeroRandomization()),
  }));
  const source = sourceProjects.get(builder.world);
  const supplied = options.hotbar ?? source?.hotbar ?? createDefaultHotbar(materials);
  const slots = Array.isArray(supplied) ? supplied : supplied.slots;
  const active = options.hotbarActive ?? (Array.isArray(supplied) ? source?.hotbar.active ?? 0 : supplied.active);
  const ids = new Set(materials.map(({ id }) => id));
  const hotbar = {
    slots: Array.from({ length: HOTBAR_SIZE }, (_, i) => ids.has(slots[i]) ? slots[i] : 0),
    active: Number.isInteger(active) ? clamp(active, 0, HOTBAR_SIZE - 1) : 0,
  };
  const settings = { ...getAgentSettings(builder.world), ...options.settings };
  const configuredSize = options.voxelSizeMm ?? settings.voxelSizeMm;
  settings.voxelSizeMm = Number.isFinite(configuredSize) && configuredSize > 0 ? Math.min(configuredSize, 100) : 1;
  const markers = getAgentMarkers(builder.world);
  return serializeProject({ name: (options.name ?? source?.name ?? 'untitled').slice(0, 80), settings, materials, hotbar, world: builder.world, markers });
}
/** Bytes an agent can reason about before it exports a giant GLB. */
export function estimateProjectCells(world: VoxelWorld): { voxels: number; chunks: number; jsonBytes: number } {
  let voxels = 0;
  for (const count of world.materialCounts.values()) voxels += count;
  return {
    voxels,
    chunks: world.chunks.size,
    jsonBytes: world.chunks.size * 43770 + 4000,
  };
}

/** Linear-light base color, the value a renderer actually shades with. */
export function linearColor(hex: string): [number, number, number] {
  return hexToLinear(hex);
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return Buffer.from(binary, 'binary').toString('base64');
}

export function decodeBase64(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}
