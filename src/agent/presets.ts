import type { MaterialRandomization } from '../core/materials';

/**
 * Authoring seeds used by the agent interface.
 *
 * A seed is everything a material needs except its numeric id. The palette is
 * deliberately small and hand-tuned: a landscape reads as one place when the
 * greens share a hue family and the values step by ~8%, not when every voxel is
 * an independent random color.
 */
export interface MaterialSeed {
  name: string;
  baseColor: string;
  metallic?: number;
  roughness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  subsurface?: number;
  randomization?: Partial<MaterialRandomization>;
}

const grassJitter: Partial<MaterialRandomization> = {
  hue: 0.012,
  saturation: 0.05,
  value: 0.1,
};

const leafJitter: Partial<MaterialRandomization> = {
  hue: 0.018,
  saturation: 0.05,
  value: 0.13,
};

const stoneJitter: Partial<MaterialRandomization> = {
  hue: 0.01,
  saturation: 0.04,
  value: 0.09,
};

/** Nature palette for terrain, water, vegetation and props. */
export const NATURE_PALETTE: MaterialSeed[] = [
  { name: 'grass_light', baseColor: '#8db65b', roughness: 0.9, subsurface: 0.14, randomization: grassJitter },
  { name: 'grass_mid', baseColor: '#6d9a45', roughness: 0.92, subsurface: 0.12, randomization: grassJitter },
  { name: 'grass_dark', baseColor: '#4e7534', roughness: 0.93, subsurface: 0.1, randomization: grassJitter },
  { name: 'dirt', baseColor: '#6a4c33', roughness: 0.96, randomization: { hue: 0.012, saturation: 0.04, value: 0.08 } },
  { name: 'dirt_dark', baseColor: '#543d29', roughness: 0.97, randomization: { value: 0.06 } },
  { name: 'stone', baseColor: '#70747a', roughness: 0.88, randomization: stoneJitter },
  { name: 'stone_dark', baseColor: '#565a60', roughness: 0.9, randomization: stoneJitter },
  { name: 'sand', baseColor: '#c4b084', roughness: 0.95, randomization: { hue: 0.01, value: 0.08 } },
  { name: 'pebble', baseColor: '#9a948a', roughness: 0.85, randomization: stoneJitter },
  {
    name: 'water_deep',
    baseColor: '#164a57',
    roughness: 0.08,
    metallic: 0.05,
    subsurface: 0.45,
    randomization: { hue: 0.008, value: 0.04, roughness: 0.04 },
  },
  {
    name: 'water_shallow',
    baseColor: '#2c7f8c',
    roughness: 0.06,
    metallic: 0.03,
    subsurface: 0.55,
    randomization: { hue: 0.01, value: 0.05 },
  },
  {
    name: 'water_foam',
    baseColor: '#79b7bd',
    roughness: 0.18,
    subsurface: 0.6,
    randomization: { value: 0.1 },
  },
  { name: 'lotus_pad', baseColor: '#3f7c34', roughness: 0.52, subsurface: 0.4, randomization: { hue: 0.015, value: 0.1 } },
  { name: 'lotus_pad_dark', baseColor: '#2e5f2a', roughness: 0.55, subsurface: 0.36, randomization: { hue: 0.012, value: 0.09 } },
  { name: 'lotus_petal', baseColor: '#ef8fb0', roughness: 0.42, subsurface: 0.5, randomization: { hue: 0.012, value: 0.07 } },
  { name: 'lotus_petal_light', baseColor: '#f9c6d6', roughness: 0.4, subsurface: 0.55, randomization: { hue: 0.008, value: 0.06 } },
  { name: 'lotus_petal_deep', baseColor: '#cc5c86', roughness: 0.44, subsurface: 0.45, randomization: { hue: 0.012, value: 0.07 } },
  { name: 'lotus_core', baseColor: '#f2c14e', roughness: 0.5, subsurface: 0.2, randomization: { value: 0.08 } },
  { name: 'bark', baseColor: '#6a4a30', roughness: 0.78, subsurface: 0.06, randomization: { hue: 0.014, value: 0.1 } },
  { name: 'bark_dark', baseColor: '#4d3622', roughness: 0.82, randomization: { value: 0.08 } },
  { name: 'bark_light', baseColor: '#875c3b', roughness: 0.75, randomization: { value: 0.1 } },
  { name: 'leaf_light', baseColor: '#7fae4a', roughness: 0.78, subsurface: 0.45, randomization: leafJitter },
  { name: 'leaf_mid', baseColor: '#5b8c37', roughness: 0.8, subsurface: 0.42, randomization: leafJitter },
  { name: 'leaf_dark', baseColor: '#3d6529', roughness: 0.82, subsurface: 0.36, randomization: leafJitter },
  { name: 'leaf_deep', baseColor: '#2c4a20', roughness: 0.85, subsurface: 0.3, randomization: leafJitter },
  { name: 'moss', baseColor: '#4f6b35', roughness: 0.88, subsurface: 0.2, randomization: grassJitter },
  { name: 'rock', baseColor: '#757a7d', roughness: 0.84, randomization: stoneJitter },
  { name: 'rock_moss', baseColor: '#5c6b46', roughness: 0.86, subsurface: 0.12, randomization: { hue: 0.01, value: 0.08 } },
  { name: 'reed', baseColor: '#8aa957', roughness: 0.82, subsurface: 0.2, randomization: { hue: 0.015, value: 0.12 } },
  { name: 'cattail', baseColor: '#7b5a35', roughness: 0.8, randomization: { value: 0.08 } },
  { name: 'flower_red', baseColor: '#d9534f', roughness: 0.55, subsurface: 0.3, randomization: { hue: 0.015, value: 0.08 } },
  { name: 'flower_white', baseColor: '#f2efe6', roughness: 0.55, subsurface: 0.35, randomization: { value: 0.05 } },
  { name: 'flower_yellow', baseColor: '#f2cf5b', roughness: 0.55, subsurface: 0.3, randomization: { hue: 0.01, value: 0.08 } },
  { name: 'flower_blue', baseColor: '#6f8fd8', roughness: 0.55, subsurface: 0.3, randomization: { hue: 0.012, value: 0.08 } },
  { name: 'path_stone', baseColor: '#a3937a', roughness: 0.86, randomization: stoneJitter },
  { name: 'path_dirt', baseColor: '#8a6c4b', roughness: 0.94, randomization: { hue: 0.01, value: 0.08 } },
  { name: 'mushroom_cap', baseColor: '#c4553f', roughness: 0.6, subsurface: 0.2, randomization: { hue: 0.012, value: 0.08 } },
  { name: 'mushroom_stem', baseColor: '#e8e0cf', roughness: 0.75, randomization: { value: 0.05 } },
];

export type PaletteName = 'nature' | 'default';

export function paletteSeeds(name: PaletteName): MaterialSeed[] | null {
  if (name === 'nature') return NATURE_PALETTE;
  return null;
}
