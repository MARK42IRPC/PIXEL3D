import { describe, expect, it } from 'vitest';
import { mirrorLabel, mirrorPositions, NO_MIRROR } from '../src/core/mirror';

describe('mirror', () => {
  it('returns only the source when every axis is off', () => {
    expect(mirrorPositions(2, 3, 4, NO_MIRROR)).toEqual([[2, 3, 4]]);
    expect(mirrorLabel(NO_MIRROR)).toBe('');
  });

  it('mirrors a single axis around the origin', () => {
    expect(mirrorPositions(2, 3, 4, { x: true, y: false, z: false })).toEqual([[2, 3, 4], [-2, 3, 4]]);
    expect(mirrorPositions(2, 3, 4, { x: false, y: true, z: false })).toEqual([[2, 3, 4], [2, -3, 4]]);
    expect(mirrorPositions(2, 3, 4, { x: false, y: false, z: true })).toEqual([[2, 3, 4], [2, 3, -4]]);
  });

  it('produces every combination for multiple axes', () => {
    expect(mirrorPositions(1, 2, 3, { x: true, y: true, z: false })).toEqual([
      [1, 2, 3], [1, -2, 3], [-1, 2, 3], [-1, -2, 3],
    ]);
    expect(mirrorPositions(1, 2, 3, { x: true, y: true, z: true })).toHaveLength(8);
  });

  it('does not duplicate cells on the mirror plane', () => {
    expect(mirrorPositions(0, 2, 0, { x: true, y: true, z: true })).toEqual([
      [0, 2, 0], [0, -2, 0],
    ]);
    expect(mirrorPositions(0, 0, 0, { x: true, y: true, z: true })).toEqual([[0, 0, 0]]);
  });

  it('describes the active axes', () => {
    expect(mirrorLabel({ x: true, y: false, z: true })).toBe('镜像 XZ');
  });
});
