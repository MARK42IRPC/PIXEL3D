import { describe, expect, it } from 'vitest';
import { packAtlas, type PackItem } from '../src/render/raytrace/bake/packing';

function items(rects: Array<[number, number]>): PackItem[] {
  return rects.map(([width, height]) => ({ width, height, x: 0, y: 0 }));
}
function overlapFree(list: PackItem[]): boolean {
  for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
    const p = list[a], q = list[b];
    if (p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height) return false;
  }
  return true;
}
function pseudoRandomRects(count: number, seed = 7): PackItem[] {
  let state = seed;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  return items(Array.from({ length: count }, () => {
    const large = next() < 0.25;
    return [16 + Math.floor(next() * (large ? 220 : 40)), 16 + Math.floor(next() * (large ? 220 : 40))] as [number, number];
  }));
}
function fit(list: PackItem[], width: number, height: number): void {
  for (const item of list) {
    expect(item.x).toBeGreaterThanOrEqual(0);
    expect(item.y).toBeGreaterThanOrEqual(0);
    expect(item.x + item.width).toBeLessThanOrEqual(width);
    expect(item.y + item.height).toBeLessThanOrEqual(height);
  }
  expect(overlapFree(list)).toBe(true);
}

describe('atlas packing', () => {
  it('places every chart inside the reported atlas without overlap', () => {
    for (const count of [1, 7, 136, 600, 2500]) {
      const list = pseudoRandomRects(count);
      const atlas = packAtlas(list, 4096);
      expect(atlas.width).toBeGreaterThan(0);
      expect(atlas.height).toBeGreaterThan(0);
      fit(list, atlas.width, atlas.height);
    }
  });
  it('keeps the atlas close to square for a cube-like chart mix', () => {
    const list = pseudoRandomRects(136);
    const atlas = packAtlas(list, 4096);
    expect(atlas.width / atlas.height).toBeGreaterThan(0.75);
    expect(atlas.width / atlas.height).toBeLessThan(1.33);
    const area = list.reduce((sum, item) => sum + item.width * item.height, 0);
    expect(area / (atlas.width * atlas.height)).toBeGreaterThan(0.85);
  });
  it('trims a genuinely elongated chart set instead of padding it into a square', () => {
    const list = items(Array.from({ length: 40 }, () => [64, 8] as [number, number]));
    const atlas = packAtlas(list, 4096);
    expect(atlas.width).toBeGreaterThan(atlas.height * 1.5);
    fit(list, atlas.width, atlas.height);
  });
  it('is deterministic so repeated exports share one atlas layout', () => {
    const first = pseudoRandomRects(200), second = pseudoRandomRects(200);
    const atlas = packAtlas(first, 4096);
    const again = packAtlas(second, 4096);
    expect([again.width, again.height]).toEqual([atlas.width, atlas.height]);
    expect(second.map(item => [item.x, item.y])).toEqual(first.map(item => [item.x, item.y]));
  });
  it('reports charts that cannot fit instead of shrinking resolution', () => {
    expect(() => packAtlas(items([[4097, 16]]), 4096)).toThrow(/4096/);
    expect(() => packAtlas(items([[4096, 4096], [64, 64]]), 4096)).toThrow(/容量不足/);
  });
  it('accepts an empty chart list', () => {
    expect(packAtlas([], 4096)).toEqual({ width: 0, height: 0 });
  });
});
