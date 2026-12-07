import { describe, expect, it } from 'vitest';
import { mirrorAxesInWorld, mirrorLabel, mirrorPositions, NO_MIRROR } from '../src/core/mirror';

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

  it.each([
    ['xyPositive', [3, 2, 5]], ['xyNegative', [-3, -2, 5]],
    ['yzPositive', [2, 5, 3]], ['yzNegative', [2, -5, -3]],
    ['zxPositive', [5, 3, 2]], ['zxNegative', [-5, 3, -2]],
  ])('reflects %s in the identity basis', (axis, reflection) => {
    expect(mirrorPositions(2, 3, 5, { ...NO_MIRROR, [axis]: true })).toEqual([[2, 3, 5], reflection]);
  });

  it('deduplicates fixed voxels and computes the horizontal D4 orbit', () => {
    expect(mirrorPositions(2, 9, 2, { ...NO_MIRROR, zxPositive: true })).toEqual([[2, 9, 2]]);
    const axes = { ...NO_MIRROR, x: true, zxPositive: true };
    expect(mirrorPositions(2, 9, 5, axes)).toEqual(expect.arrayContaining([
      [2, 9, 5], [-2, 9, 5], [5, 9, 2], [5, 9, -2],
      [-5, 9, 2], [-5, 9, -2], [2, 9, -5], [-2, 9, -5],
    ]));
    expect(mirrorPositions(2, 9, 5, axes)).toHaveLength(8);
    expect(mirrorPositions(0, 9, 0, axes)).toEqual([[0, 9, 0]]);
  });

  it('closes across axes and noncommuting diagonals, yielding all 48 signed permutations', () => {
    const position = [2, 3, 5] as const;
    const axes = { ...NO_MIRROR, x: true, xyPositive: true, yzPositive: true };
    const copies = mirrorPositions(...position, axes);
    expect(copies[0]).toEqual(position);
    expect(copies).toHaveLength(48);
    const orbit = new Set(copies.map((copy) => copy.join(',')));
    expect(orbit.size).toBe(48);
    for (const copy of copies) {
      expect(new Set(mirrorPositions(...copy, axes).map((other) => other.join(',')))).toEqual(orbit);
    }
  });

  it.each([
    [[1, 0, 0], 'yzNegative'], [[-1, 0, 0], 'yzPositive'],
    [[0, 1, 0], 'zxNegative'], [[0, -1, 0], 'zxPositive'],
    [[0, 0, 1], 'xyPositive'], [[0, 0, -1], 'xyNegative'],
  ])('maps a local diagonal to its signed world plane with forward %j', (forward, worldAxis) => {
    expect(mirrorAxesInWorld({ ...NO_MIRROR, xyPositive: true }, forward)).toEqual({ ...NO_MIRROR, [worldAxis]: true });
  });

  it('describes the active axes', () => {
    expect(mirrorLabel({ x: true, y: false, z: true })).toBe('镜像 XZ');
  });
});
