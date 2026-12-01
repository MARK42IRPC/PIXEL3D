import { describe, expect, it } from 'vitest';
import {
  AUTOSAVE_SLOTS,
  clearAutosaves,
  deleteAutosave,
  formatAutosaveTime,
  normalizeProjectKey,
  readAllAutosaves,
  readAutosave,
  readAutosaveIndex,
  writeAutosave,
} from '../src/core/autosave';
import { emptyProject } from '../src/core/serialize';

/** Minimal in-memory Storage, including a quota so eviction can be tested. */
class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  constructor(private quota = Infinity) {}

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    const used = Array.from(this.map.entries())
      .filter(([existing]) => existing !== key)
      .reduce((sum, [, text]) => sum + text.length, 0);
    if (used + value.length > this.quota) {
      throw new Error('QuotaExceededError');
    }
    this.map.set(key, value);
  }
}

function projectWith(name: string, voxels: number) {
  const project = emptyProject(name);
  for (let x = 0; x < voxels; x++) project.world.set(x, 0, 0, 1);
  return project;
}

describe('autosave', () => {
  it('stores a snapshot and reads the project back byte for byte', () => {
    const storage = new MemoryStorage();
    const project = projectWith('house', 3);
    project.materials[0].baseColor = '#123456';
    project.materials[0].subsurface = 0.5;

    const entry = writeAutosave(storage, project, 1_000);
    expect(entry).not.toBeNull();
    expect(entry!.projectName).toBe('house');
    expect(entry!.voxelCount).toBe(3);

    const restored = readAutosave(storage, entry!.id);
    expect(restored.name).toBe('house');
    expect(restored.world.voxelCount).toBe(3);
    expect(restored.materials[0].baseColor).toBe('#123456');
    expect(restored.materials[0].subsurface).toBe(0.5);
  });

  it('keeps only the newest slots for one project and prunes the rest', () => {
    const storage = new MemoryStorage();
    for (let i = 0; i < AUTOSAVE_SLOTS + 2; i++) {
      writeAutosave(storage, projectWith('house', i + 1), 1_000 + i * 1000);
    }
    const index = readAutosaveIndex(storage, 'house');
    expect(index).toHaveLength(AUTOSAVE_SLOTS);
    expect(index[0].savedAt).toBe(1_000 + (AUTOSAVE_SLOTS + 1) * 1000);
    // The pruned payloads must be gone, not just unlinked: one index + slots.
    expect(storage.length).toBe(AUTOSAVE_SLOTS + 1);
  });

  it('keeps each project separate so two names never evict each other', () => {
    const storage = new MemoryStorage();
    writeAutosave(storage, projectWith('house', 1), 1_000);
    writeAutosave(storage, projectWith('tower', 2), 2_000);
    writeAutosave(storage, projectWith('  HOUSE ', 3), 3_000);

    const all = readAllAutosaves(storage);
    // Whitespace and case collapse onto the same project key, so "house" and
    // "  HOUSE " share one slot ring while "tower" keeps its own.
    expect(all).toHaveLength(3);
    expect(readAutosaveIndex(storage, 'house')).toHaveLength(2);
    expect(readAutosaveIndex(storage, 'tower')).toHaveLength(1);
  });

  it('drops the oldest snapshot instead of failing when the quota is tight', () => {
    const probe = new MemoryStorage();
    writeAutosave(probe, projectWith('house', 20), 1_000);
    const storedSize = probe.getItem(probe.key(0)!)!.length;
    // Room for barely more than two payloads.
    const storage = new MemoryStorage(storedSize * 2.05);
    expect(writeAutosave(storage, projectWith('house', 20), 1_000)).not.toBeNull();
    expect(writeAutosave(storage, projectWith('other', 20), 2_000)).not.toBeNull();
    // Third write cannot fit next to two → the oldest is evicted, not an error.
    const third = writeAutosave(storage, projectWith('third', 20), 3_000);
    expect(third).not.toBeNull();
    const remaining = readAllAutosaves(storage);
    expect(remaining.length).toBeLessThanOrEqual(2);
    expect(remaining[0].id).toBe(third!.id);
  });

  it('reports a failure instead of throwing when nothing can be evicted', () => {
    const storage = new MemoryStorage(10);
    expect(writeAutosave(storage, projectWith('house', 5), 1_000)).toBeNull();
  });

  it('deletes single entries and clears the whole store', () => {
    const storage = new MemoryStorage();
    const first = writeAutosave(storage, projectWith('house', 1), 1_000)!;
    writeAutosave(storage, projectWith('house', 2), 2_000);

    deleteAutosave(storage, first);
    expect(readAutosaveIndex(storage, 'house').map((entry) => entry.id)).not.toContain(first.id);
    expect(() => readAutosave(storage, first.id)).toThrow(/不存在/);

    clearAutosaves(storage);
    expect(readAllAutosaves(storage)).toHaveLength(0);
    expect(storage.length).toBe(0);
  });

  it('normalises keys and formats ages for the restore list', () => {
    expect(normalizeProjectKey('  My  House ')).toBe('my house');
    expect(normalizeProjectKey('   ')).toBe('untitled');
    expect(normalizeProjectKey('x'.repeat(200))).toHaveLength(80);

    const now = 10_000_000;
    expect(formatAutosaveTime(now, now)).toBe('0 秒前');
    expect(formatAutosaveTime(now - 90_000, now)).toBe('2 分钟前');
    expect(formatAutosaveTime(now - 5 * 3_600_000, now)).toBe('5 小时前');
    expect(formatAutosaveTime(now - 3 * 86_400_000, now)).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });
});
