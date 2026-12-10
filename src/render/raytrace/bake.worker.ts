import { parseProject, type ProjectFile } from '../../core/serialize';
import { exportGlb } from '../../core/export/glb';
import { encodeBakedImages } from '../../core/export/textureEncoding';
import { BakeConvergenceError } from './bake';
import type { BakeExportOptions } from './bakeClient';
import { bakeRaytracedSurfaceAsync } from './bake/backend';

const worker = self as unknown as { onmessage: ((event: MessageEvent) => void) | null; postMessage: (message: unknown, transfer?: Transferable[]) => void };
worker.onmessage = async (event: MessageEvent<{ project: ProjectFile; name: string; options: BakeExportOptions }>) => {
  const started = performance.now();
  try {
    const project = parseProject(event.data.project);
    const { textureCompression = 'lossless', ...bakeOptions } = event.data.options;
    const baked = await bakeRaytracedSurfaceAsync(project, {
      ...bakeOptions, requireConvergence: true,
      onProgress: progress => worker.postMessage({ type: 'progress', progress: { ...progress, phase: progress.phase === 'complete' ? 'encode' : progress.phase } }),
    });
    const encodedImages = await encodeBakedImages(baked, textureCompression);
    const buffer = exportGlb(project, event.data.name, { baked, encodedImages });
    worker.postMessage({ type: 'result', result: {
      buffer, report: baked.report, width: baked.albedo.width, height: baked.albedo.height,
      resolution: baked.texelsPerFace, charts: baked.atlas.charts.length, faces: baked.faceCount,
      triangles: baked.mesh.indices.length / 3, bevel: baked.normal.bevelRatio, elapsedMs: performance.now() - started,
    } }, [buffer]);
  } catch (error) {
    worker.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error),
      code: error instanceof BakeConvergenceError ? 'UNCONVERGED' : 'FAILED',
      report: error instanceof BakeConvergenceError ? error.report : undefined });
  }
};
