import { describe, expect, it } from 'vitest';
import { VoxelBuilder } from '../src/agent/builder';
import { executeBatch, OP_CATALOG } from '../src/agent/ops';
import { NATURE_PALETTE } from '../src/agent/presets';
import { getAgentMarkers } from '../src/agent/markers';

function builder() {
  const b = new VoxelBuilder();
  b.registerMaterials(NATURE_PALETTE);
  return b;
}

describe('batched curves and transforms', () => {
  it('rasterizes a closed curve with requested mode and supports clear/fill/protection', () => {
    const b = builder();
    const closed = executeBatch(b, [{ op: 'curve', type: 'linear', points: [[0, 0, 0], [4, 0, 0], [2, 0, 3]], radius: 0, mat: 'stone', closed: true }]);
    expect(closed.ok).toBe(true);
    expect(b.nameAt(1, 0, 1)).toBe('stone');
    b.set(1, 0, 1, 'sand');
    const fill = executeBatch(b, [{ op: 'curve', type: 'linear', points: [[0, 0, 0], [4, 0, 0]], radius: 0, mat: 'dirt', mode: 'fill' }]);
    expect(fill.ok).toBe(true);
    expect(b.nameAt(1, 0, 1)).toBe('sand');
    b.protect({ min: [2, 0, 0], max: [2, 0, 0] });
    const clear = executeBatch(b, [{ op: 'curve', type: 'linear', points: [[0, 0, 0], [4, 0, 0]], radius: 0, mode: 'clear' }]);
    expect(clear.ok).toBe(true);
    expect(b.nameAt(2, 0, 0)).toBe('stone');
    expect(b.nameAt(0, 0, 0)).toBe('air');
  });

  it('makes tapered ellipse profiles discoverable and rejects a closed taper', () => {
    const b = builder();
    const shape = { op: 'curve', type: 'linear', points: [[0, 0, 0], [12, 0, 0]], radius: 4,
      endRadius: 0, section: 'ellipse', aspect: 0.5, interpolation: 'ease-in', mat: 'stone' };
    expect(executeBatch(b, [{ ...shape, closed: true }]).error).toContain('互斥');
    expect(executeBatch(b, [{ ...shape, section: 'circle' }]).error).toContain('curve.aspect');
    expect(b.world.voxelCount).toBe(0);
    expect(executeBatch(b, [shape]).ok).toBe(true);
    expect(b.nameAt(12, 0, 0)).toBe('stone');
    expect(b.nameAt(12, 1, 0)).toBe('air');
    expect(OP_CATALOG.find(({ op }) => op === 'curve')?.parameters.properties).toMatchObject({
      endRadius: { type: 'integer', minimum: 0 }, section: { enum: ['circle', 'square', 'rectangle', 'ellipse'] },
    });
  });

  it('rolls back a curve when a later op fails and skips marker cells', () => {
    const b = builder();
    b.set(0, 0, 0, 'sand');
    const failure = executeBatch(b, [
      { op: 'curve', type: 'linear', points: [[0, 0, 0], [3, 0, 0]], radius: 0, mat: 'stone' },
      { op: 'curve', type: 'linear', points: [[0, 0, 0], [3, 0, 0]], radius: 0, mat: 'unknown' },
    ]);
    expect(failure.ok).toBe(false);
    expect(b.nameAt(0, 0, 0)).toBe('sand');
    const marked = executeBatch(b, [{ op: 'setOrigin', cell: [1, 0, 0] }, { op: 'curve', type: 'linear', points: [[0, 0, 0], [2, 0, 0]], radius: 0, mat: 'stone' }]);
    expect(marked.ok).toBe(true);
    expect(getAgentMarkers(b.world)?.origin).toEqual([1, 0, 0]);
    expect(b.nameAt(1, 0, 0)).toBe('air');
  });

  it('rotates a selection around a pivot and rejects collision atomically', () => {
    const b = builder();
    b.set(1, 0, 0, 'stone');
    const rotated = executeBatch(b, [{ op: 'rotate', box: [1, 0, 0, 1, 0, 0], axis: 'y', pivot: [0, 0, 0], turns: 1 }]);
    expect(rotated.ok).toBe(true);
    expect(b.nameAt(0, 0, -1)).toBe('stone');
    expect(b.nameAt(1, 0, 0)).toBe('air');
    b.set(-1, 0, 0, 'sand');
    const blocked = executeBatch(b, [{ op: 'rotate', box: [0, 0, -1, 0, 0, -1], axis: 'y', pivot: [0, 0, 0], turns: 1 }]);
    expect(blocked.ok).toBe(false);
    expect(b.nameAt(0, 0, -1)).toBe('stone');
    expect(b.nameAt(1, 0, 0)).toBe('air');
  });

  it('radially copies original source, defines collision policy, and leaves markers in place', () => {
    const b = builder();
    b.set(2, 0, 0, 'stone');
    executeBatch(b, [{ op: 'setOrigin', cell: [0, 0, -2] }]);
    const array = executeBatch(b, [{ op: 'radialArray', box: [2, 0, 0, 2, 0, 0], axis: 'y', pivot: [0, 0, 0], count: 4 }]);
    expect(array.ok).toBe(true);
    expect([[2, 0, 0], [0, 0, -2], [-2, 0, 0], [0, 0, 2]].map((p) => b.nameAt(...p as [number, number, number]))).toEqual(['stone', 'air', 'stone', 'stone']);
    expect(getAgentMarkers(b.world)?.origin).toEqual([0, 0, -2]);
    b.set(0, 0, -2, 'sand');
    const conflict = executeBatch(b, [{ op: 'radialArray', box: [2, 0, 0, 2, 0, 0], axis: 'y', pivot: [0, 0, 0], count: 4, collision: 'error' }]);
    expect(conflict.ok).toBe(false);
    expect(b.nameAt(2, 0, 0)).toBe('stone');
  });

  it('publishes structured parameter schemas that agree with operation validation', () => {
    for (const item of OP_CATALOG) {
      expect(item.parameters.type).toBe('object');
      expect(item.parameters.required).toContain('op');
      expect(item.parameters.properties).toHaveProperty('op');
    }
    const curve = OP_CATALOG.find(({ op }) => op === 'curve')!;
    expect(curve.args).toContain('closed');
    expect(curve.parameters.properties).toHaveProperty('points');
    expect(OP_CATALOG.find(({ op }) => op === 'rotate')?.parameters.properties).toHaveProperty('pivot');
    expect(OP_CATALOG.find(({ op }) => op === 'radialArray')?.parameters.properties).toHaveProperty('collision');
  });
});
