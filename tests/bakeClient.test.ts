import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyProject, parseProject } from '../src/core/serialize';
import { BakeExportError, exportBakedGlbAsync } from '../src/render/raytrace/bakeClient';

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: any }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  posted: any; terminated = false;
  constructor() { FakeWorker.instances.push(this); }
  postMessage(value: any) { this.posted = value; }
  terminate() { this.terminated = true; }
  reply(data: any) { this.onmessage?.({ data }); }
}
afterEach(() => { vi.unstubAllGlobals(); FakeWorker.instances = []; });

describe('bake Worker task boundary', () => {
  it('freezes source materials and voxels and strips the noncloneable callback', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const p = emptyProject(); p.world.set(0, 0, 0, 1); p.materials[0].baseColor = '#ff0000';
    const callback = vi.fn(), task = exportBakedGlbAsync(p, 'snapshot', { texelsPerFace: 4, onProgress: callback, textureCompression: 'jpeg-85' }, callback);
    const worker = FakeWorker.instances[0];
    p.world.set(0, 0, 0, 0); p.materials[0].baseColor = '#0000ff';
    const frozen = parseProject(worker.posted.project);
    expect(frozen.world.get(0, 0, 0)).toBe(1); expect(frozen.materials[0].baseColor).toBe('#ff0000');
    expect(worker.posted.options.onProgress).toBeUndefined();
    expect(worker.posted.options.textureCompression).toBe('jpeg-85');
    worker.reply({ type: 'progress', progress: { phase: 'uv' } }); expect(callback).toHaveBeenCalledOnce();
    worker.reply({ type: 'result', result: { buffer: new ArrayBuffer(4) } });
    expect((await task).buffer.byteLength).toBe(4); expect(worker.terminated).toBe(true);
  });
  it('aborts by terminating the Worker and never resolves with a partial file', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const controller = new AbortController();
    const task = exportBakedGlbAsync(emptyProject(), 'cancel', {}, undefined, controller.signal);
    const assertion = expect(task).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort(); await assertion; expect(FakeWorker.instances[0].terminated).toBe(true);
  });
  it('does not start a Worker for an already canceled request', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const controller = new AbortController(); controller.abort();
    await expect(exportBakedGlbAsync(emptyProject(), 'cancel', {}, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeWorker.instances).toHaveLength(0);
  });
  it('preserves a nonconvergence report and terminates on error', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const task = exportBakedGlbAsync(emptyProject(), 'failed', {}), worker = FakeWorker.instances[0];
    const assertion = expect(task).rejects.toMatchObject({ code: 'UNCONVERGED', report: { unconvergedTexels: 5 } });
    worker.reply({ type: 'error', code: 'UNCONVERGED', message: 'retry', report: { unconvergedTexels: 5 } });
    await assertion; await expect(task).rejects.toBeInstanceOf(BakeExportError); expect(worker.terminated).toBe(true);
  });
});
