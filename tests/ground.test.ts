import { describe, expect, it } from 'vitest';
import { pickGroundPlane } from '../src/core/ground';

describe('build plane', () => {
  it('hits the plane from above and returns the cell below it', () => {
    const hit = pickGroundPlane([0.5, 10, 0.5], [0, -1, 0]);
    expect(hit).not.toBeNull();
    expect([hit!.x, hit!.y, hit!.z]).toEqual([0, -1, 0]);
    expect(hit!.distance).toBeCloseTo(10, 5);
  });

  it('uses the exact intersection point for the cell index', () => {
    const hit = pickGroundPlane([0, 10, 0], [0.6, -0.8, 0.2]);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBe(Math.floor((0.6 / 0.8) * 10));
    expect(hit!.z).toBe(Math.floor((0.2 / 0.8) * 10));
  });

  it('misses when looking up or outside the build extent', () => {
    expect(pickGroundPlane([0, 10, 0], [0, 1, 0])).toBeNull();
    expect(pickGroundPlane([500, 10, 0], [0, -1, 0])).toBeNull();
  });
});
