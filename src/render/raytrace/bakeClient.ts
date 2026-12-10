import { serializeProject, type ProjectData } from '../../core/serialize';
import type { BakeOptions, BakeProgress, BakeReport } from './bake';
import type { TextureCompression } from '../../core/export/textureEncoding';
import { assertMarkerExportIsland } from '../../core/export/splitIslands';

export interface BakeExportOptions extends BakeOptions { textureCompression?: TextureCompression }

export interface BakeExportResult {
  buffer: ArrayBuffer; report: BakeReport; width: number; height: number;
  resolution: number; charts: number; faces: number; triangles: number; bevel: number; elapsedMs: number;
}
export class BakeExportError extends Error {
  constructor(message: string, public code: 'UNCONVERGED' | 'FAILED', public report?: BakeReport) { super(message); }
}
export function exportBakedGlbAsync(project: ProjectData, name: string, options: BakeExportOptions,
  onProgress?: (progress: BakeProgress) => void, signal?: AbortSignal): Promise<BakeExportResult> {
  if (signal?.aborted) return Promise.reject(new DOMException('烘焙已取消', 'AbortError'));
  try { assertMarkerExportIsland(project); }
  catch (error) { return Promise.reject(error); }
  // Serialization copies chunks/materials before control returns to the UI.
  const snapshot = serializeProject(project);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./bake.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = (): void => { worker.terminate(); signal?.removeEventListener('abort', abort); };
    const abort = (): void => { cleanup(); reject(new DOMException('烘焙已取消', 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
    worker.onerror = event => { cleanup(); reject(new Error(event.message || '烘焙后台任务失败')); };
    worker.onmessage = event => {
      const message = event.data;
      if (message.type === 'progress') onProgress?.(message.progress);
      else if (message.type === 'result') { cleanup(); resolve(message.result); }
      else if (message.type === 'error') { cleanup(); reject(new BakeExportError(message.message, message.code, message.report)); }
    };
    const { onProgress: _callback, ...serializable } = options;
    worker.postMessage({ project: snapshot, name, options: serializable });
  });
}
