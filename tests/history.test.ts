import { describe, expect, it } from 'vitest';
import { HISTORY_LIMIT, History, mergeChanges } from '../src/core/history';
import { VoxelWorld } from '../src/core/voxelWorld';

describe('History', () => {
  it('undoes and redoes a stroke', () => {
    const world = new VoxelWorld();
    const history = new History();
    const change = { x: 0, y: 0, z: 0, before: 0, after: 3 };
    world.set(0, 0, 0, 3);
    history.push([change]);
    expect(history.canUndo).toBe(true);
    expect(history.undo(world)).toBe(true);
    expect(world.get(0, 0, 0)).toBe(0);
    expect(history.redo(world)).toBe(true);
    expect(world.get(0, 0, 0)).toBe(3);
  });

  it('drops the redo branch after a new edit', () => {
    const world = new VoxelWorld();
    const history = new History();
    history.push([{ x: 0, y: 0, z: 0, before: 0, after: 1 }]);
    history.undo(world);
    history.push([{ x: 0, y: 0, z: 0, before: 0, after: 2 }]);
    expect(history.canRedo).toBe(false);
    history.redo(world);
    expect(world.get(0, 0, 0)).toBe(0);
  });

  it('caps the stack', () => {
    const history = new History(3);
    for (let i = 0; i < 5; i++) {
      history.push([{ x: i, y: 0, z: 0, before: 0, after: 1 }]);
    }
    expect(history.depth).toBe(3);
  });

  it('keeps 128 steps by default', () => {
    expect(HISTORY_LIMIT).toBe(128);
    const world = new VoxelWorld();
    const history = new History();
    for (let i = 0; i < 200; i++) {
      world.set(i, 0, 0, 1);
      history.push([{ x: i, y: 0, z: 0, before: 0, after: 1 }]);
    }
    expect(history.depth).toBe(128);
    // Undoing every retained step must leave the 72 oldest cells in place.
    let undone = 0;
    while (history.undo(world)) undone += 1;
    expect(undone).toBe(128);
    expect(world.get(0, 0, 0)).toBe(1);
    expect(world.get(71, 0, 0)).toBe(1);
    expect(world.get(72, 0, 0)).toBe(0);
    expect(world.get(199, 0, 0)).toBe(0);
  });

  it('undoes a whole stamp as one step', () => {
    const world = new VoxelWorld();
    const history = new History();
    const changes = [];
    for (let x = 0; x < 4; x++) {
      for (let z = 0; z < 4; z++) {
        world.set(x, 0, z, 7);
        changes.push({ x, y: 0, z, before: 0, after: 7 });
      }
    }
    history.push(changes);
    expect(history.depth).toBe(1);
    expect(history.undo(world)).toBe(true);
    expect(world.voxelCount).toBe(0);
  });

  it('merges repeated writes to one cell into a single change', () => {
    const merged = mergeChanges([
      { x: 0, y: 0, z: 0, before: 0, after: 1 },
      { x: 0, y: 0, z: 0, before: 1, after: 2 },
      { x: 1, y: 0, z: 0, before: 0, after: 3 },
    ]);
    expect(merged).toHaveLength(2);
    const first = merged.find((change) => change.x === 0);
    expect(first).toMatchObject({ before: 0, after: 2 });
  });

  it('drops changes that end where they started', () => {
    expect(mergeChanges([
      { x: 0, y: 0, z: 0, before: 4, after: 4 },
    ])).toHaveLength(0);
    const world = new VoxelWorld();
    const history = new History();
    history.push([{ x: 0, y: 0, z: 0, before: 5, after: 5 }]);
    expect(history.canUndo).toBe(false);
    expect(history.undo(world)).toBe(false);
  });
});
