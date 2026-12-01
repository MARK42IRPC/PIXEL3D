import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyProject } from '../src/core/serialize';
import { bakeRaytracedSurfaceAsync } from '../src/render/raytrace/bake/backend';
import { BakeConvergenceError } from '../src/render/raytrace/bake';
import * as gpu from '../src/render/raytrace/bake/gpu';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const scene = () => { const p = emptyProject(); p.world.set(0, 0, 0, 1); return p; };

describe('accurate bake backend policy', () => {
  it('reports missing WebGPU explicitly on CPU progress and final metadata', async () => {
    vi.stubGlobal('navigator', {}); const progress = vi.fn();
    const result = await bakeRaytracedSurfaceAsync(scene(), { texelsPerFace: 1, onProgress: progress });
    expect(result.report.backend).toBe('cpu'); expect(result.report.backendReason).toContain('WebGPU');
    expect(progress.mock.calls.every(([p]) => p.backend === 'cpu' && p.backendReason)).toBe(true);
  });
  it('never silently switches a forced GPU request to CPU', async () => {
    vi.stubGlobal('navigator', {});
    await expect(bakeRaytracedSurfaceAsync(scene(), { backend: 'webgpu' })).rejects.toThrow('WebGPU');
  });
  it('reports an unavailable adapter and refuses software GPU adapters', async () => {
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => null } });
    expect((await bakeRaytracedSurfaceAsync(scene(), { texelsPerFace: 1 })).report.backendReason).toContain('适配器');
    const requestDevice = vi.fn();
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info: { description: 'SwiftShader' }, requestDevice }) } });
    expect((await bakeRaytracedSurfaceAsync(scene(), { texelsPerFace: 1 })).report.backendReason).toContain('软件');
    expect(requestDevice).not.toHaveBeenCalled();
  });
  it('propagates shader/device failures instead of disguising them as CPU fallback', async () => {
    vi.spyOn(gpu, 'bakeRaytracedSurfaceGpu').mockRejectedValue(new Error('GPU device lost'));
    await expect(bakeRaytracedSurfaceAsync(scene())).rejects.toThrow('GPU device lost');
  });
  it('does not touch WebGPU for explicit CPU or surface-only work', async () => {
    const spy = vi.spyOn(gpu, 'bakeRaytracedSurfaceGpu').mockRejectedValue(new Error('must not run'));
    expect((await bakeRaytracedSurfaceAsync(scene(), { backend: 'cpu', texelsPerFace: 1 })).report.backend).toBe('cpu');
    expect((await bakeRaytracedSurfaceAsync(scene(), { surfaceOnly: true, texelsPerFace: 1 })).report.mode).toBe('surface');
    expect(spy).not.toHaveBeenCalled();
  });
  it('retains the fallback explanation even when CPU convergence fails', async () => {
    vi.stubGlobal('navigator', {}); const p = scene(); p.world.set(0, 3, 0, 9);
    try { await bakeRaytracedSurfaceAsync(p, { texelsPerFace: 1, samplesPerPoint: 1 }); throw new Error('must fail'); }
    catch (error) {
      expect(error).toBeInstanceOf(BakeConvergenceError);
      expect((error as BakeConvergenceError).report.backendReason).toContain('WebGPU');
    }
  });
});
