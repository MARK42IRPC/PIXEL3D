import { hexToLinear, hexToSrgb255, srgbToLinear } from './color';

export interface MaterialRandomization {
  hue: number;
  saturation: number;
  value: number;
  metallic: number;
  roughness: number;
  emissive: number;
  /** Randomisation of the subsurface (thin-wall transmission) amount. */
  subsurface: number;
}

export interface MaterialDef {
  id: number;
  name: string;
  baseColor: string;
  metallic: number;
  roughness: number;
  emissive: string;
  /**
   * Emission multiplier. Values above 1 are allowed and light the preview
   * harder; bakes preserve it during transport and clamp only the final combined output
   * to 1, as required by the baked-export contract.
   */
  emissiveIntensity: number;
  /**
   * Subsurface amount, 0..1. Renders as soft wrapped (translucent) diffuse and
   * bakes into a thickness texture so a DCC can do real transmission.
   */
  subsurface: number;
  /** Per-voxel variation. 0 keeps the authored value; 1 is fully random. */
  randomization: MaterialRandomization;
}

export interface HotbarState {
  slots: number[];
  active: number;
}

export const HOTBAR_SIZE = 9;

type MaterialSeed = Omit<MaterialDef, 'id' | 'randomization'>;

export type ResolvedMaterial = {
  /** Linear-light base color. */
  baseColor: [number, number, number];
  metallic: number;
  roughness: number;
  /** Linear-light emission already multiplied by intensity. */
  emissive: [number, number, number];
  /** 0..1 subsurface / thin-wall transmission amount. */
  subsurface: number;
};

export const RANDOMIZATION_KEYS: ReadonlyArray<keyof MaterialRandomization> = [
  'hue',
  'saturation',
  'value',
  'metallic',
  'roughness',
  'emissive',
  'subsurface',
];

/** Highest allowed emissive intensity. Anything above 1 needs HDR output. */
export const EMISSIVE_INTENSITY_MAX = 8;
/** Product contract: clamp final combined linear lighting, never individual paths. */
export const EMISSIVE_BAKE_LIMIT = 1;

export const DEFAULT_RANDOMIZATION: Readonly<MaterialRandomization> = {
  hue: 0,
  saturation: 0,
  value: 0,
  metallic: 0,
  roughness: 0,
  emissive: 0,
  subsurface: 0,
};

const SEEDS: MaterialSeed[] = [
  { name: '石灰岩', baseColor: '#8a8f98', metallic: 0, roughness: 0.86, emissive: '#000000', emissiveIntensity: 0, subsurface: 0 },
  { name: '草地', baseColor: '#5f8f45', metallic: 0, roughness: 0.92, emissive: '#000000', emissiveIntensity: 0, subsurface: 0.12 },
  { name: '泥土', baseColor: '#7a5637', metallic: 0, roughness: 0.95, emissive: '#000000', emissiveIntensity: 0, subsurface: 0 },
  { name: '橡木', baseColor: '#a5753f', metallic: 0, roughness: 0.7, emissive: '#000000', emissiveIntensity: 0, subsurface: 0.08 },
  { name: '树叶', baseColor: '#3f7a35', metallic: 0, roughness: 0.8, emissive: '#000000', emissiveIntensity: 0, subsurface: 0.45 },
  { name: '铜', baseColor: '#b87333', metallic: 1, roughness: 0.35, emissive: '#000000', emissiveIntensity: 0, subsurface: 0 },
  { name: '黄金', baseColor: '#d4a72c', metallic: 1, roughness: 0.22, emissive: '#000000', emissiveIntensity: 0, subsurface: 0 },
  { name: '黑曜石', baseColor: '#1d1a24', metallic: 0.2, roughness: 0.18, emissive: '#000000', emissiveIntensity: 0, subsurface: 0 },
  { name: '发光晶体', baseColor: '#4cc9f0', metallic: 0, roughness: 0.25, emissive: '#4cc9f0', emissiveIntensity: 3, subsurface: 0.6 },
  { name: '白瓷', baseColor: '#e8e6e1', metallic: 0, roughness: 0.3, emissive: '#000000', emissiveIntensity: 0, subsurface: 0.3 },
  { name: '橡胶', baseColor: '#24262b', metallic: 0, roughness: 1, emissive: '#000000', emissiveIntensity: 0, subsurface: 0 },
  { name: '红塑料', baseColor: '#c1352f', metallic: 0, roughness: 0.4, emissive: '#000000', emissiveIntensity: 0, subsurface: 0.2 },
];

export function createDefaultMaterials(): MaterialDef[] {
  return SEEDS.map((seed, index) => ({
    ...seed,
    id: index + 1,
    randomization: createZeroRandomization(),
  }));
}

export function createDefaultHotbar(materials: MaterialDef[]): HotbarState {
  const slots = Array.from({ length: HOTBAR_SIZE }, (_, index) => materials[index]?.id ?? 0);
  return { slots, active: 0 };
}

export function sanitizeMaterial(material: MaterialDef, fallbackId: number): MaterialDef {
  return {
    id: clampInt(material.id || fallbackId, 1, 255),
    name: String(material.name || '材质').slice(0, 64),
    baseColor: normalizeHex(material.baseColor, '#888888'),
    metallic: clamp01(material.metallic),
    roughness: clamp01(material.roughness),
    emissive: normalizeHex(material.emissive, '#000000'),
    emissiveIntensity: clampNumber(material.emissiveIntensity, 0, EMISSIVE_INTENSITY_MAX),
    subsurface: clamp01(material.subsurface),
    randomization: sanitizeRandomization((material as Partial<MaterialDef>).randomization),
  };
}

export function createZeroRandomization(): MaterialRandomization {
  return { ...DEFAULT_RANDOMIZATION };
}

export function sanitizeRandomization(input: unknown): MaterialRandomization {
  const source = input && typeof input === 'object'
    ? input as Partial<MaterialRandomization>
    : {};
  return {
    hue: clamp01(source.hue),
    saturation: clamp01(source.saturation),
    value: clamp01(source.value),
    metallic: clamp01(source.metallic),
    roughness: clamp01(source.roughness),
    emissive: clamp01(source.emissive),
    subsurface: clamp01(source.subsurface),
  };
}

export function cloneMaterial(material: MaterialDef): MaterialDef {
  return {
    ...material,
    randomization: { ...material.randomization },
  };
}

export function materialHasRandomization(material: MaterialDef): boolean {
  return RANDOMIZATION_KEYS.some((key) => material.randomization[key] > 0);
}

/** Stable coordinate hash shared conceptually with the WGSL preview shader. */
export function randomUnitAt(
  x: number,
  y: number,
  z: number,
  materialId: number,
  salt: number,
): number {
  let hash = (
    Math.imul(x | 0, 73856093)
    ^ Math.imul(y | 0, 19349663)
    ^ Math.imul(z | 0, 83492791)
    ^ Math.imul(materialId | 0, 2654435761)
    ^ Math.imul((salt + 1) | 0, 2246822519)
  ) >>> 0;
  hash = (hash ^ (hash >>> 16)) >>> 0;
  hash = Math.imul(hash, 0x7feb352d) >>> 0;
  hash = (hash ^ (hash >>> 15)) >>> 0;
  hash = Math.imul(hash, 0x846ca68b) >>> 0;
  hash = (hash ^ (hash >>> 16)) >>> 0;
  return hash / 4294967296;
}

/**
 * Resolves the authored PBR values plus deterministic per-voxel variation.
 * Keeping this pure and coordinate-based makes raster, CPU/GPU raytracing and
 * baked GLB exports agree without adding another per-voxel storage channel.
 */
export function resolveMaterialAppearance(
  material: MaterialDef,
  x: number,
  y: number,
  z: number,
): ResolvedMaterial {
  const random = material.randomization;
  const baseSrgb = hexToSrgb255(material.baseColor).map((value) => value / 255) as [number, number, number];
  const authoredEmissiveSrgb = hexToSrgb255(material.emissive).map((value) => value / 255) as [number, number, number];
  let [hue, saturation, value] = rgbToHsl(baseSrgb);

  if (random.hue > 0) {
    const target = randomUnitAt(x, y, z, material.id, 0);
    const delta = ((target - hue + 1.5) % 1) - 0.5;
    hue = (hue + delta * random.hue + 1) % 1;
  }
  if (random.saturation > 0) {
    saturation = mix(saturation, randomUnitAt(x, y, z, material.id, 1), random.saturation);
  }
  if (random.value > 0) {
    value = mix(value, randomUnitAt(x, y, z, material.id, 2), random.value);
  }
  const baseColorSrgb = hslToRgb(hue, saturation, value);
  const baseColor = baseColorSrgb.map(srgbToLinear) as [number, number, number];
  const metallic = mix(
    material.metallic,
    randomUnitAt(x, y, z, material.id, 3),
    random.metallic,
  );
  const roughness = mix(
    material.roughness,
    randomUnitAt(x, y, z, material.id, 4),
    random.roughness,
  );

  let emissiveSrgb = authoredEmissiveSrgb;
  let emissiveIntensity = material.emissiveIntensity;
  if (random.emissive > 0) {
    const authoredEmissiveIsBlack =
      authoredEmissiveSrgb[0] <= 0 && authoredEmissiveSrgb[1] <= 0 && authoredEmissiveSrgb[2] <= 0;
    if (authoredEmissiveIsBlack) emissiveSrgb = baseColorSrgb;
    const randomIntensity =
      randomUnitAt(x, y, z, material.id, 5) * Math.max(1.5, material.emissiveIntensity);
    emissiveIntensity = mix(material.emissiveIntensity, randomIntensity, random.emissive);
  }
  const emissive = emissiveSrgb.map(
    (channel) => srgbToLinear(channel) * emissiveIntensity,
  ) as [number, number, number];

  // Subsurface rides on its own random salt so it varies independently of the
  // emission pattern, even though both are "glow-like".
  const subsurface = random.subsurface > 0
    ? mix(material.subsurface, randomUnitAt(x, y, z, material.id, 6), random.subsurface)
    : material.subsurface;

  return { baseColor, metallic, roughness, emissive, subsurface: clamp01(subsurface) };
}

/**
 * How much of a surface's diffuse response is wrapped around the terminator.
 * Thick, opaque materials read as plain Lambert; thin ones let light bleed to
 * the shadow side. Preview approximation only; accurate export traces actual
 * thin diffuse transmission through exposed boundaries instead.
 */
export function wrapDiffuse(subsurface: number, ndotl: number): number {
  if (subsurface <= 0) return Math.max(0, ndotl);
  const wrapped = (ndotl + subsurface) / (1 + subsurface);
  return Math.max(0, wrapped) * 0.7 + Math.max(0, ndotl) * 0.3;
}

export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  return match ? `#${match[1].toLowerCase()}` : fallback;
}

export function clamp01(value: unknown): number {
  return clampNumber(value, 0, 1);
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampNumber(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function mix(from: number, to: number, amount: number): number {
  return from + (to - from) * clamp01(amount);
}

function rgbToHsl(rgb: [number, number, number]): [number, number, number] {
  const max = Math.max(rgb[0], rgb[1], rgb[2]);
  const min = Math.min(rgb[0], rgb[1], rgb[2]);
  const delta = max - min;
  const lightness = (max + min) * 0.5;
  if (delta <= 1e-8) return [0, 0, lightness];
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue: number;
  if (max === rgb[0]) hue = ((rgb[1] - rgb[2]) / delta) % 6;
  else if (max === rgb[1]) hue = (rgb[2] - rgb[0]) / delta + 2;
  else hue = (rgb[0] - rgb[1]) / delta + 4;
  return [((hue / 6) % 1 + 1) % 1, saturation, lightness];
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = (((hue % 1) + 1) % 1) * 6;
  const secondary = chroma * (1 - Math.abs((section % 2) - 1));
  let rgb: [number, number, number];
  if (section < 1) rgb = [chroma, secondary, 0];
  else if (section < 2) rgb = [secondary, chroma, 0];
  else if (section < 3) rgb = [0, chroma, secondary];
  else if (section < 4) rgb = [0, secondary, chroma];
  else if (section < 5) rgb = [secondary, 0, chroma];
  else rgb = [chroma, 0, secondary];
  const offset = lightness - chroma * 0.5;
  return [rgb[0] + offset, rgb[1] + offset, rgb[2] + offset];
}




