import { describe, expect, it } from 'vitest';
import type { Box3 } from '../src/agent/geometry';
import { cameraFor, resolveViews } from '../src/agent/views';

const scene: Box3 = { min: [-4, -3, -8], max: [123, 52, 119] };

describe('agent camera framing', () => {
  it('preserves requested order when resolving a contact sheet', () => {
    expect(resolveViews(['front', 'hero', 'top'])).toEqual(['front', 'hero', 'top']);
    expect(resolveViews('sheet')).toEqual(['hero', 'front', 'side', 'back', 'top', 'closeup']);
    expect(() => resolveViews('__proto__')).toThrow(/未知视角/);
  });

  it('fits the complete landscape from the requested direction', () => {
    const camera = cameraFor(scene, 'hero', { aspect: 4 / 3 });
    const center = [(scene.min[0] + scene.max[0] + 1) / 2, (scene.min[1] + scene.max[1] + 1) / 2, (scene.min[2] + scene.max[2] + 1) / 2];
    expect(camera.position[0]).toBeGreaterThan(center[0]);
    expect(camera.position[1]).toBeGreaterThan(center[1]);
    expect(camera.position[2]).toBeGreaterThan(center[2]);
    expect(camera.near).toBeGreaterThan(0);
    expect(camera.far).toBeGreaterThan(camera.distance);
    expect(Math.hypot(...camera.up)).toBeCloseTo(1);
  });

  it('zooms and focuses without losing the requested azimuth or projection type', () => {
    const focus: Box3 = { min: [50, 0, 50], max: [80, 18, 82] };
    const hero = cameraFor(scene, 'hero', { aspect: 4 / 3 });
    const tight = cameraFor(scene, 'hero', { aspect: 4 / 3, focus, target: [65, 7, 66], azimuth: 90, elevation: 28, zoom: 1.5 });
    expect(tight.distance).toBeLessThan(hero.distance);
    expect(tight.target).toEqual([65, 7, 66]);
    expect(tight.position[0]).toBeGreaterThan(tight.target[0]);
    expect(tight.position[2]).toBeCloseTo(tight.target[2]);
    expect(tight.ortho).toBe(false);
    expect(cameraFor(scene, 'topdown').ortho).toBe(true);
  });
});
