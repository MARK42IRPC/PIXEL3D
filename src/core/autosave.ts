/**
 * Local autosave. Every few minutes the editor snapshots the current project
 * into localStorage, so a crashed tab or an accidental "new project" never
 * loses more than one interval of work.
 *
 * The store keeps a bounded ring of snapshots per project name (newest first)
 * plus a lightweight index, so the restore list never has to parse the full
 * voxel payloads just to render.
 *
 * Everything here is pure apart from the injected Storage, which makes the
 * rotation/eviction rules testable without a browser.
 */
import { parseProject, serializeProject, type ProjectData } from '../core/serialize';

export const AUTOSAVE_INTERVAL_MS = 5 * 60 * 1000;
/** Snapshots retained per project name. */
export const AUTOSAVE_SLOTS = 3;
/** Storage budget: older snapshots are dropped before we blow the quota. */
export const AUTOSAVE_MAX_BYTES = 3_500_000;

const PREFIX = 'pixel3d:autosave:v1';

export interface AutosaveEntry {
  id: string;
  projectName: string;
  savedAt: number;
  voxelCount: number;
  bytes: number;
  /** How many voxels differ from the previous snapshot of the same project. */
  changedVoxels: number;
}

interface StoredAutosave {
  entry: AutosaveEntry;
  file: unknown;
}

function indexKey(projectName: string): string {
  return `${PREFIX}:index:${normalizeProjectKey(projectName)}`;
}

function entryKey(id: string): string {
  return `${PREFIX}:entry:${id}`;
}

/**
 * Project names are free text, so the storage key only needs to be stable and
 * unique per name: trim, collapse whitespace and lower-case.
 */
export function normalizeProjectKey(name: string): string {
  const trimmed = (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return trimmed.length > 0 ? trimmed.slice(0, 80) : 'untitled';
}

export function autosaveIdFor(projectName: string, savedAt: number): string {
  return `${normalizeProjectKey(projectName)}@${savedAt}`;
}

export function readAutosaveIndex(storage: Storage, projectName: string): AutosaveEntry[] {
  try {
    const raw = storage.getItem(indexKey(projectName));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is AutosaveEntry => Boolean(entry) && typeof entry.id === 'string')
      .sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

/** Every autosave of every project name, newest first — for the restore list. */
export function readAllAutosaves(storage: Storage): AutosaveEntry[] {
  const entries: AutosaveEntry[] = [];
  const seen = new Set<string>();
  let length = 0;
  try {
    length = storage.length;
  } catch {
    return entries;
  }
  for (let i = 0; i < length; i++) {
    const key = storage.key(i);
    if (!key || !key.startsWith(`${PREFIX}:index:`)) continue;
    const raw = storage.getItem(key);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (!entry || typeof entry.id !== 'string' || seen.has(entry.id)) continue;
        seen.add(entry.id);
        entries.push(entry as AutosaveEntry);
      }
    } catch {
      // A corrupt index is not worth failing the whole list over.
    }
  }
  return entries.sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * Writes a snapshot and prunes this project's older entries. Returns the new
 * entry, or null when the payload does not fit into the remaining quota.
 */
export function writeAutosave(
  storage: Storage,
  project: ProjectData,
  now = Date.now(),
): AutosaveEntry | null {
  // Full PNG sequences use the portable project file. Keep localStorage
  // snapshots small enough to continue saving the editable scene.
  const file = serializeProject({ ...project, timelapse: undefined });
  const payload = JSON.stringify(file);
  const entry: AutosaveEntry = {
    id: autosaveIdFor(project.name, now),
    projectName: project.name,
    savedAt: now,
    voxelCount: project.world.voxelCount,
    bytes: payload.length,
    changedVoxels: 0,
  };

  const existing = readAutosaveIndex(storage, project.name);
  const evicted = existing.slice(AUTOSAVE_SLOTS - 1);
  for (const old of evicted) storage.removeItem(entryKey(old.id));

  const stored: StoredAutosave = { entry, file };
  try {
    storage.setItem(entryKey(entry.id), JSON.stringify(stored));
  } catch {
    // Quota exceeded: drop the oldest snapshots across *all* projects until the
    // write fits, so autosave degrades instead of silently stopping.
    if (!dropOldest(storage, entry.id)) return null;
    try {
      storage.setItem(entryKey(entry.id), JSON.stringify(stored));
    } catch {
      return null;
    }
  }

  const nextIndex = [entry, ...existing.filter((old) => old.id !== entry.id)]
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(0, AUTOSAVE_SLOTS);
  try {
    storage.setItem(indexKey(project.name), JSON.stringify(nextIndex));
  } catch {
    return null;
  }
  pruneToBudget(storage);
  return entry;
}

/** Loads a snapshot back into a ProjectData, throwing on corrupt payloads. */
export function readAutosave(storage: Storage, id: string): ProjectData {
  const raw = storage.getItem(entryKey(id));
  if (!raw) throw new Error('自动保存已不存在');
  const stored = JSON.parse(raw) as Partial<StoredAutosave>;
  if (!stored.file) throw new Error('自动保存数据损坏');
  return parseProject(stored.file);
}

export function deleteAutosave(storage: Storage, entry: AutosaveEntry): void {
  storage.removeItem(entryKey(entry.id));
  const rest = readAutosaveIndex(storage, entry.projectName).filter((old) => old.id !== entry.id);
  if (rest.length === 0) storage.removeItem(indexKey(entry.projectName));
  else storage.setItem(indexKey(entry.projectName), JSON.stringify(rest));
}

export function clearAutosaves(storage: Storage): void {
  for (const entry of readAllAutosaves(storage)) storage.removeItem(entryKey(entry.id));
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && key.startsWith(`${PREFIX}:index:`)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

export function formatAutosaveTime(savedAt: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - savedAt) / 1000));
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const date = new Date(savedAt);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Drops the single oldest snapshot store-wide; false when there is nothing left. */
function dropOldest(storage: Storage, keepId: string): boolean {
  const candidates = readAllAutosaves(storage).filter((entry) => entry.id !== keepId);
  if (candidates.length === 0) return false;
  const oldest = candidates[candidates.length - 1];
  deleteAutosave(storage, oldest);
  return true;
}

/** After inserting, keep the total below the budget by dropping the oldest. */
function pruneToBudget(storage: Storage): void {
  for (let guard = 0; guard < 32; guard++) {
    const entries = readAllAutosaves(storage);
    const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    if (total <= AUTOSAVE_MAX_BYTES || entries.length <= 1) return;
    deleteAutosave(storage, entries[entries.length - 1]);
  }
}
