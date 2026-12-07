import { describe, expect, it } from 'vitest';
import { DEFAULT_RANDOM_PLACEMENT, OFFSET_DIRECTIONS, placementKey, randomPlacementMoves, type PlacementPoint } from '../src/core/randomPlacement';

const settings = { ...DEFAULT_RANDOM_PLACEMENT, enabled: true, probability: 100 };
const free = () => true;

describe('random placement', () => {
  it('uses the kernel quota without duplicate selections and is repeatable', () => {
    const cells = Array.from({ length: 6 }, (_, x): PlacementPoint => [x, 0, 0]);
    const half = { ...settings, kernelRadius: 3, probability: 50, direction: '+y' as const };
    const moves = randomPlacementMoves([...cells, cells[0]], half, 42, free);
    expect(moves.size).toBe(3);
    expect(moves).toEqual(randomPlacementMoves(cells, half, 42, free));
    expect(randomPlacementMoves(cells, { ...half, probability: 0 }, 42, free).size).toBe(0);
    expect(randomPlacementMoves(cells, { ...half, distance: 0 }, 42, free).size).toBe(0);
    expect(randomPlacementMoves(cells, { ...half, enabled: false }, 42, free).size).toBe(0);
  });

  it('enforces all six signed locks at 100 percent', () => {
    for (const [i, direction] of OFFSET_DIRECTIONS.entries()) {
      const cell: PlacementPoint = [0, 0, 0];
      const moves = randomPlacementMoves([cell], { ...settings, direction, distance: 3 }, 10, free);
      const target = moves.get(placementKey(cell))!;
      expect(target.filter((component) => component !== 0)).toHaveLength(1);
      const distance = target[i >> 1] * (i % 2 ? -1 : 1);
      expect(distance).toBeGreaterThanOrEqual(1);
      expect(distance).toBeLessThanOrEqual(3);
    }
  });

  it('keeps blocked sources and unique destinations', () => {
    const cells: PlacementPoint[] = [[0, 0, 0], [0, 2, 0], [0, 4, 0]];
    const moves = randomPlacementMoves(cells, { ...settings, direction: '+y', distance: 2 }, 7, ([, y]) => y < 4);
    const written = cells.map((cell) => moves.get(placementKey(cell)) ?? cell);
    expect(new Set(written.map(placementKey)).size).toBe(cells.length);
    expect(written[2]).toEqual(cells[2]);
    expect(written).not.toContainEqual([0, 5, 0]);
  });

  it('never exceeds the Euclidean distance when unlocked', () => {
    const cell: PlacementPoint = [0, 0, 0];
    for (let seed = 0; seed < 40; seed++) {
      const target = randomPlacementMoves([cell], { ...settings, distance: 3 }, seed, free).get(placementKey(cell))!;
      expect(Math.hypot(...target)).toBeGreaterThan(0);
      expect(Math.hypot(...target)).toBeLessThanOrEqual(3);
    }
  });
});
