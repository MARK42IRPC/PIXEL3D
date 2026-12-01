import type { ProjectData } from '../../../core/serialize';
import { bakeRaytracedSurface, BakeConvergenceError, type BakeOptions, type BakedSurface } from '../bake';
import { bakeRaytracedSurfaceGpu } from './gpu';
import { GpuBakeUnavailable } from './gpuPacking';

export async function bakeRaytracedSurfaceAsync(project: ProjectData, options: BakeOptions = {}): Promise<BakedSurface> {
  if (options.backend === 'cpu' || options.surfaceOnly) return bakeRaytracedSurface(project, options);
  try { return await bakeRaytracedSurfaceGpu(project, options); }
  catch (error) {
    // Never mask shader errors, device loss, nonconvergence or invalid radiance.
    if (!(error instanceof GpuBakeUnavailable) || options.backend === 'webgpu') throw error;
    try {
      const result = bakeRaytracedSurface(project, { ...options,
        onProgress: p => options.onProgress?.({ ...p, backend: 'cpu', backendReason: error.message }),
      });
      result.report.backendReason = error.message; return result;
    } catch (cpuError) {
      if (cpuError instanceof BakeConvergenceError) cpuError.report.backendReason = error.message;
      throw cpuError;
    }
  }
}
