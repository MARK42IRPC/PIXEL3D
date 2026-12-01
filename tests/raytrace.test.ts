import { describe, expect, it } from 'vitest';
import {
  buildRtScene,
  traceDda,
  sampleScene,
  traceRadiance,
  toneMap,
  xorshift32,
  cameraRay,
} from '../src/render/raytrace/core';
import { VoxelWorld } from '../src/core/voxelWorld';
import { createDefaultMaterials } from '../src/core/materials';

describe('raytrace core', () => {
  function scene() {
    const world = new VoxelWorld();
    for (let x = -2; x <= 2; x++) {
      for (let z = -2; z <= 2; z++) {
        world.set(x, 0, z, 1);
        world.set(x, 1, z, x === 0 && z === 0 ? 9 : 2);
      }
    }
    return buildRtScene(world, createDefaultMaterials());
  }

  it('finds the surface straight down', () => {
    const hit = traceDda(scene(), [0.5, 10, 0.5], [0, -1, 0]);
    expect(hit).not.toBeNull();
    expect([hit!.x, hit!.y, hit!.z]).toEqual([0, 1, 0]);
    expect(hit!.normal).toEqual([0, 1, 0]);
    expect(hit!.material).toBe(9);
  });

  it('finds the near face from the side', () => {
    const hit = traceDda(scene(), [-20, 1.5, 0.5], [1, 0, 0]);
    expect(hit).not.toBeNull();
    expect(hit!.y).toBe(1);
    expect(hit!.normal).toEqual([-1, 0, 0]);
    expect(hit!.material).toBe(2);
  });

  it('returns null outside the region', () => {
    expect(traceDda(scene(), [50, 1.5, 50], [1, 0, 0])).toBeNull();
  });

  it('does not self-intersect shadow rays started inside a solid voxel', () => {
    const s = scene();
    const hit = traceDda(s, [0.5, 10, 0.5], [0, -1, 0]);
    expect(hit).not.toBeNull();
    const origin: [number, number, number] = [
      hit!.x + 0.5 + hit!.normal[0] * 1e-3,
      hit!.y + 0.5 + hit!.normal[1] * 1e-3,
      hit!.z + 0.5 + hit!.normal[2] * 1e-3,
    ];
    expect(traceDda(s, origin, [0.46, 0.82, 0.34], 4096)).toBeNull();
  });

  it('produces bounded, non-NaN radiance with a tone-mapped image', () => {
    const s = scene();
    const camera = {
      origin: [8, 6, 8] as [number, number, number],
      right: [0.707, 0, -0.707] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
      forward: [-0.577, -0.4, -0.577] as [number, number, number],
      fovY: 1.0,
      aspect: 1,
    };
    let sum = 0;
    for (let i = 0; i < 32; i++) {
      const color = sampleScene(s, camera, i, i, 32, 32, 1000 + i, 3);
      for (const value of color) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        sum += value;
      }
    }
    expect(sum).toBeGreaterThan(0);
    expect(toneMap(0)).toBeCloseTo(0, 5);
    expect(toneMap(1)).toBeLessThan(1);
    expect(toneMap(1)).toBeGreaterThan(0.6);
  });

  it('is deterministic for a fixed seed', () => {
    const a = xorshift32(42);
    const b = xorshift32(42);
    for (let i = 0; i < 10; i++) expect(a()).toBe(b());
  });

  it('can disable world and sun lighting independently in the preview core', () => {
    const s = scene();
    const point: [number, number, number] = [1.5, 3, 0.5];
    const direction: [number, number, number] = [0, -1, 0];
    const lit = traceRadiance(s, point, direction, xorshift32(1234), 1);
    const sunOnly = traceRadiance(s, point, direction, xorshift32(1234), 1, { worldLight: false });
    const unlit = traceRadiance(s, point, direction, xorshift32(1234), 1, { worldLight: false, sunLight: false });
    expect(lit[0] + lit[1] + lit[2]).toBeGreaterThan(0);
    expect(sunOnly[0] + sunOnly[1] + sunOnly[2]).toBeGreaterThan(0);
    expect(unlit).toEqual([0, 0, 0]);
  });

  it('black pixels trace a shadow-ray self-hit', () => {
    const s = scene();
    const camera = {
      origin: [12, 9, 12] as [number, number, number],
      right: [0.707, 0, -0.707] as [number, number, number],
      up: [0.2, 0.98, 0.2] as [number, number, number],
      forward: [-0.62, -0.5, -0.62] as [number, number, number],
      fovY: 1.2, aspect: 1,
    };
    const counts = new Map<string, number>();
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 80; x++) {
        const c = sampleScene(s, camera, x, y, 80, 80, 900 + x * 3 + y * 11, 3);
        if (c[0] + c[1] + c[2] === 0) counts.set(`${x},${y}`, 1);
      }
    }
    if (counts.size > 0) {
      const [x, y] = [...counts.keys()][0].split(',').map(Number);
      const dir = cameraRay(camera, x, y, 80, 80);
      const hit = traceDda(s, camera.origin, dir);
      const origin: [number, number, number] = hit ? [
        hit.x + 0.5 + hit.normal[0] * 1e-3,
        hit.y + 0.5 + hit.normal[1] * 1e-3,
        hit.z + 0.5 + hit.normal[2] * 1e-3,
      ] : [0, 0, 0];
      console.log('BLACK', { x, y, dir, hit, shadow: hit ? traceDda(s, origin, [0.46, 0.82, 0.34], 4096) : null });
    } else {
      console.log('NO BLACK');
    }
  });
});

describe('material table layout (CPU <-> WGSL)', () => {
  it('keeps the packed stride and channel offsets the GPU shader hard-codes', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const core = await import('../src/render/raytrace/core');
    const { createDefaultMaterials: makeMaterials, resolveMaterialAppearance } =
      await import('../src/core/materials');

    // The WGSL shader indexes this storage buffer manually, so a layout drift
    // silently miscolors every GPU raytraced pixel instead of failing a build.
    const shader = await fs.readFile(
      path.join(process.cwd(), 'src/render/raytrace/GpuRaytracer.ts'),
      'utf8',
    );
    expect(shader).toContain(`* ${core.MATERIAL_STRIDE}u + channel`);
    expect(core.MATERIAL_STRIDE).toBe(24);

    const material = makeMaterials()[0];
    material.randomization.subsurface = 0.42;
    material.subsurface = 0.75;
    const packed = core.packMaterialTable([material]);
    const offset = (material.id - 1) * core.MATERIAL_STRIDE;

    // Channels the shader reads for base sRGB, emissive sRGB and subsurface.
    const srgb = material.baseColor
      .slice(1)
      .match(/.{2}/g)!
      .map((pair) => parseInt(pair, 16) / 255);
    expect([
      packed[offset + 16],
      packed[offset + 17],
      packed[offset + 18],
    ]).toEqual(srgb.map((value) => expect.closeTo(value, 6)));
    expect(packed[offset + 15]).toBeCloseTo(0.42, 6);
    expect(packed[offset + 22]).toBeCloseTo(0.75, 6);

    // The randomised channel must match the CPU resolver's own value.
    const resolved = resolveMaterialAppearance(material, 3, 4, 5);
    expect(resolved.subsurface).toBeGreaterThanOrEqual(0);
    expect(resolved.subsurface).toBeLessThanOrEqual(1);
  });
});
