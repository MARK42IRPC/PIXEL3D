import { describe, expect, it } from 'vitest';
import { createDefaultMaterials, resolveMaterialAppearance } from '../src/core/materials';
import { evaluateBsdf, sampleBsdf, xorshift32, type Scattering } from '../src/render/raytrace/bake/transport';
import { normalize, type Vec3 } from '../src/render/raytrace/core';

describe('GGX VNDF and thin transmission energy', () => {
  it.each([
    [0, 0.6, 0, 1], [1, 0.4, 0, 1], [1, 0.8, 0, 0.1],
    [0.7, 0.25, 0, 0.3], [0, 0.6, 0.8, 0.3],
  ])('matches sphere quadrature at metal=%s roughness=%s SSS=%s cosWo=%s', (metallic, roughness, subsurface, cosWo) => {
    const def = createDefaultMaterials()[0]; Object.assign(def, { baseColor: '#ffffff', metallic, roughness, subsurface });
    const s: Scattering = { n: [0, 0, 1], geometric: [0, 0, 1], wo: normalize([Math.sqrt(1 - cosWo ** 2), 0, cosWo]),
      material: resolveMaterialAppearance(def, 0, 0, 0), diffuseOnly: false };
    // Deterministic, uniform solid-angle midpoint quadrature, independent of VNDF sampling.
    let integral = 0;
    const zSteps = 512, phiSteps = 256;
    for (let z = 0; z < zSteps; z++) for (let p = 0; p < phiSteps; p++) {
      const c = -1 + 2 * (z + 0.5) / zSteps, phi = 2 * Math.PI * (p + 0.5) / phiSteps;
      const wi: Vec3 = [Math.sqrt(1 - c * c) * Math.cos(phi), Math.sqrt(1 - c * c) * Math.sin(phi), c];
      integral += evaluateBsdf(s, wi).value[0] * Math.abs(c) * 4 * Math.PI / (zSteps * phiSteps);
    }
    const rng = xorshift32(9987); let sum = 0, sum2 = 0;
    const count = 65536;
    for (let i = 0; i < count; i++) {
      const sample = sampleBsdf(s, rng);
      const value = sample.pdf > 0 ? sample.value[0] * Math.abs(sample.wi[2]) / sample.pdf : 0;
      expect(Number.isFinite(value)).toBe(true); sum += value; sum2 += value * value;
    }
    const mean = sum / count, se = Math.sqrt(Math.max(0, sum2 / count - mean * mean) / count);
    expect(Math.abs(mean - integral)).toBeLessThan(5 * se + 0.004);
    expect(mean).toBeLessThanOrEqual(1.01); expect(integral).toBeGreaterThan(0);
  });
});
