import type { SceneMarkers } from './markers';
import type { VoxelWorld } from './voxelWorld';

interface HistoryStep {
  voxels?: VoxelChange[];
  markers?: { before: SceneMarkers; after: SceneMarkers };
}

export interface VoxelChange {
  x: number;
  y: number;
  z: number;
  before: number;
  after: number;
}

/** Upper bound on undo steps the editor keeps. */
export const HISTORY_LIMIT = 128;

export class History {
  private stack: HistoryStep[] = [];
  private cursor = 0;
  private limit: number;

  constructor(limit = HISTORY_LIMIT) {
    this.limit = limit;
  }

  push(changes: VoxelChange[]): void {
    if (changes.length === 0) return;
    // Each push merges the oversized stamp into one step, so a single brush
    // stroke always undoes as a whole no matter how many cells it touched.
    const merged = mergeChanges(changes);
    if (merged.length) this.pushStep({ voxels: merged });
  }

  pushMarkers(before: SceneMarkers, after: SceneMarkers): void {
    if (before !== after) this.pushStep({ markers: { before, after } });
  }

  private pushStep(step: HistoryStep): void {
    this.stack.length = this.cursor;
    this.stack.push(step);
    if (this.stack.length > this.limit) {
      this.stack.shift();
    }
    this.cursor = this.stack.length;
  }

  undo(world: VoxelWorld, setMarkers?: (markers: SceneMarkers) => void): boolean {
    const step = this.stack[this.cursor - 1];
    if (!step || (step.markers && !setMarkers)) return false;
    const changes = step.voxels ?? [];
    for (let i = changes.length - 1; i >= 0; i--) {
      const change = changes[i];
      world.set(change.x, change.y, change.z, change.before);
    }
    if (step.markers) setMarkers?.(step.markers.before);
    this.cursor -= 1;
    return true;
  }

  redo(world: VoxelWorld, setMarkers?: (markers: SceneMarkers) => void): boolean {
    const step = this.stack[this.cursor];
    if (!step || (step.markers && !setMarkers)) return false;
    for (const change of step.voxels ?? []) {
      world.set(change.x, change.y, change.z, change.after);
    }
    if (step.markers) setMarkers?.(step.markers.after);
    this.cursor += 1;
    return true;
  }

  get canUndo(): boolean {
    return this.cursor > 0;
  }

  get canRedo(): boolean {
    return this.cursor < this.stack.length;
  }

  get nextUndoChanges(): readonly VoxelChange[] | undefined {
    return this.stack[this.cursor - 1]?.voxels;
  }

  get nextRedoChanges(): readonly VoxelChange[] | undefined {
    return this.stack[this.cursor]?.voxels;
  }

  get depth(): number {
    return this.cursor;
  }

  /** Steps still available to undo, capped by the configured limit. */
  get capacity(): number {
    return this.limit;
  }

  clear(): void {
    this.stack = [];
    this.cursor = 0;
  }
}

/**
 * Collapses repeated writes to the same cell into one change, keeping the
 * original "before" and the final "after". A brush can stamp a cell twice when
 * a drag revisits it, and only one entry per cell should reach the stack.
 */
export function mergeChanges(changes: VoxelChange[]): VoxelChange[] {
  const byCell = new Map<string, VoxelChange>();
  for (const change of changes) {
    const key = `${change.x},${change.y},${change.z}`;
    const existing = byCell.get(key);
    if (existing) existing.after = change.after;
    else byCell.set(key, { ...change });
  }
  const merged: VoxelChange[] = [];
  for (const change of byCell.values()) {
    if (change.before !== change.after) merged.push(change);
  }
  return merged;
}
