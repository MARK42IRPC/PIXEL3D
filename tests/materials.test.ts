import { describe, expect, it } from 'vitest';
import { hexToLinear } from '../src/core/color';
import {
  createDefaultMaterials,
  materialHasRandomization,
  randomUnitAt,
  resolveMaterialAppearance,
  sanitizeRandomization,
  type MaterialRandomization,
} from '../src/core/materials';

const ALL_RANDOM: MaterialRandomization = {
  hue: 1,
  saturation: 1,
  value: 1,
  metallic: 1,
  roughness: 1,
  emissive: 1,
  subsurface: 1,
};

describe('material placement randomization', () => {
  it('is exactly the authored material at 0%', () => {
    const material = createDefaultMaterials()[0];
    const expected = hexToLinear(material.baseColor);
    for (const [x, y, z] of [[0, 0, 0], [8, 3, -9], [-32, 12, 5]] as const) {
      const appearance = resolveMaterialAppearance(material, x, y, z);
      expect(appearance.baseColor).toEqual(expected);
      expect(appearance.metallic).toBe(material.metallic);
      expect(appearance.roughness).toBe(material.roughness);
      expect(appearance.emissive).toEqual([0, 0, 0]);
    }
    expect(materialHasRandomization(material)).toBe(false);
  });

  it('is deterministic per coordinate and varies between voxels at 100%', () => {
    const material = createDefaultMaterials()[0];
    material.baseColor = '#808080';
    material.randomization = { ...ALL_RANDOM };
    expect(materialHasRandomization(material)).toBe(true);

    const a = resolveMaterialAppearance(material, 2, 3, 4);
    const b = resolveMaterialAppearance(material, 2, 3, 4);
    expect(a).toEqual(b);

    const hues = new Set<string>();
    const metals = new Set<string>();
    const roughs = new Set<string>();
    const emissions = new Set<string>();
    for (let x = 0; x < 16; x++) {
      const value = resolveMaterialAppearance(material, x, 5, -2);
      hues.add(value.baseColor.map((channel) => channel.toFixed(4)).join(','));
      metals.add(value.metallic.toFixed(4));
      roughs.add(value.roughness.toFixed(4));
      emissions.add(value.emissive.map((channel) => channel.toFixed(4)).join(','));
    }
    expect(hues.size).toBeGreaterThan(2);
    expect(metals.size).toBeGreaterThan(2);
    expect(roughs.size).toBeGreaterThan(2);
    expect(emissions.size).toBeGreaterThan(2);
  });

  it('uses coordinate, material id and salt in the deterministic hash', () => {
    expect(randomUnitAt(1, 2, 3, 4, 0)).toBeGreaterThanOrEqual(0);
    expect(randomUnitAt(1, 2, 3, 4, 0)).toBeLessThan(1);
    expect(randomUnitAt(1, 2, 3, 4, 0)).not.toBe(randomUnitAt(1, 2, 3, 4, 1));
    expect(randomUnitAt(1, 2, 3, 4, 0)).not.toBe(randomUnitAt(1, 2, 3, 5, 0));
  });

  it('sanitizes missing and out-of-range randomization values', () => {
    expect(sanitizeRandomization(undefined)).toEqual({
      hue: 0,
      saturation: 0,
      value: 0,
      metallic: 0,
      roughness: 0,
      emissive: 0,
      subsurface: 0,
    });
    expect(sanitizeRandomization({
      hue: 9,
      saturation: -2,
      value: 0.4,
      metallic: Number.NaN,
      roughness: 2,
      emissive: 0.75,
    })).toEqual({
      hue: 1,
      saturation: 0,
      value: 0.4,
      metallic: 0,
      roughness: 1,
      emissive: 0.75,
      subsurface: 0,
    });
  });
});
