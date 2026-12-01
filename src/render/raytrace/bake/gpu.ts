import type { ProjectData } from '../../../core/serialize';
import { bakeRaytracedSurface, BakeConvergenceError, encodeRadiance, validInt, type BakeOptions, type BakeProgress, type BakedSurface } from '../bake';
import { dilateCharts } from './atlas';
import { BAKE_SHADER } from './gpuShader';
import { GPU_TILE_SIZE, STATE_WORDS, GpuBakeUnavailable, packGpuScene } from './gpuPacking';

/** WebGPU is kept behind a narrow runtime boundary, matching the preview backend. */
export async function bakeRaytracedSurfaceGpu(project: ProjectData, options: BakeOptions = {}): Promise<BakedSurface> {
  const started = performance.now();
  const gpu = (globalThis.navigator as unknown as { gpu?: any } | undefined)?.gpu;
  if (!gpu) throw new GpuBakeUnavailable('浏览器未提供 WebGPU（需要安全上下文和硬件加速）');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new GpuBakeUnavailable('未找到可用的 WebGPU 适配器');
  const info = adapter.info;
  const label = [info?.description, info?.vendor, info?.architecture].filter(Boolean).join(' / ') || 'WebGPU 硬件适配器';
  if (info?.isFallbackAdapter || adapter.isFallbackAdapter || /swiftshader|llvmpipe|software/i.test(label)) {
    throw new GpuBakeUnavailable('浏览器只提供软件 GPU 适配器，不能用于硬件加速烘焙');
  }
  const minimum = validInt(options.samplesPerPoint ?? options.minSamples, 256, 1, 1048576);
  const maximum = validInt(options.samplesPerPoint ?? options.maxSamples, 16384, minimum, 1048576);
  const depth = validInt(options.bounces, 64, 1, 256);
  const baked = bakeRaytracedSurface(project, {
    ...options, surfaceOnly: true,
    onProgress: p => options.onProgress?.({ ...p, phase: p.phase === 'uv' ? 'uv' : 'prepare', completed: 0, samples: 0, converged: 0, backend: 'webgpu', device: label }),
  });
  const packed = packGpuScene(project, baked, options.seed ?? 1);
  const report = baked.report;
  Object.assign(report, { backend: 'webgpu', device: label, mode: 'lighting', totalSamples: 0, minSamples: Infinity, maxSamples: 0,
    converged: false, convergedTexels: 0, unconvergedTexels: 0, maxStandardError: 0, pathTruncations: 0,
    gpu: { dispatches: 0, computeMs: 0, lightSampling: packed.localDistributions ? 'geometry-power-alias' : 'power-alias' } });
  const progress = (phase: BakeProgress['phase'], completed: number, samples = report.totalSamples, converged = report.convergedTexels) =>
    options.onProgress?.({ phase, completed, total: report.texels, samples, converged, elapsedMs: performance.now() - started,
      backend: 'webgpu', device: label, backendReason: report.backendReason });
  if (!packed.lightIds.length) {
    report.converged = true; report.convergedTexels = report.texels; report.minSamples = 0;
    report.backendReason = '没有发光面，无需光照积分'; report.elapsedMs = performance.now() - started;
    progress('complete', report.texels); return baked;
  }
  const data = [packed.voxels, new Uint8Array(packed.faceData), packed.lookup, packed.lightIds, new Uint8Array(packed.aliases)];
  const largest = Math.max(...data.map(d => d.byteLength), GPU_TILE_SIZE * STATE_WORDS * 4);
  if (largest > adapter.limits.maxStorageBufferBindingSize || largest > adapter.limits.maxBufferSize) {
    throw new GpuBakeUnavailable('场景缓冲超过显卡 WebGPU 存储上限，保留精度并转 CPU');
  }
  const device = await adapter.requestDevice({ requiredLimits: {
    maxStorageBufferBindingSize: Math.max(128 * 1024 * 1024, largest), maxBufferSize: Math.max(256 * 1024 * 1024, largest),
  } });
  const resources: any[] = [];
  let lost = '', unexpected = '', destroyed = false;
  device.lost.then((reason: { message: string }) => { if (!destroyed) lost = reason.message || '设备已丢失'; });
  device.addEventListener('uncapturederror', (e: any) => { unexpected = e.error?.message || 'WebGPU 未捕获错误'; });
  const usage = (globalThis as any).GPUBufferUsage, mapMode = (globalThis as any).GPUMapMode;
  const checkDevice = () => { if (lost || unexpected) throw new Error(`GPU 烘焙失败：${lost || unexpected}；未导出不完整结果`); };
  const create = (size: number, flags: number) => {
    const buffer = device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage: flags }); resources.push(buffer); return buffer;
  };
  try {
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ label: 'PIXEL3D accurate bake transport', code: BAKE_SHADER });
    const compilation = await module.getCompilationInfo();
    const errors = compilation.messages.filter((m: any) => m.type === 'error');
    if (errors.length) throw new Error(errors.map((m: any) => `GPU shader ${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
    const pipeline = await device.createComputePipelineAsync({ label: 'PIXEL3D accurate export', layout: 'auto', compute: { module, entryPoint: 'main' } });
    const params = create(80, usage.UNIFORM | usage.COPY_DST);
    const buffers = data.map(d => { const b = create(d.byteLength, usage.STORAGE | usage.COPY_DST); device.queue.writeBuffer(b, 0, d); return b; });
    const active = create(GPU_TILE_SIZE * 4, usage.STORAGE | usage.COPY_DST);
    const stateBytes = GPU_TILE_SIZE * STATE_WORDS * 4;
    const state = create(stateBytes, usage.STORAGE | usage.COPY_DST | usage.COPY_SRC);
    const readback = create(stateBytes, usage.MAP_READ | usage.COPY_DST);
    const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [params, ...buffers, active, state].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const validation = await device.popErrorScope(); if (validation) throw new Error(`GPU 验证失败：${validation.message}`);
    const parameters = new ArrayBuffer(80), pu = new Uint32Array(parameters), pf = new Float32Array(parameters);
    pu.set([...packed.size, packed.lookupMask], 0); pu.set([baked.faceCount, packed.lightIds.length, baked.texelsPerFace, depth], 4);
    pu.set([minimum, maximum, 0, 0], 8); pu[14] = Number(packed.localDistributions);
    pf.set([report.absoluteError, report.relativeError, baked.normal.bevelRatio, 0], 16);
    const resolution = baked.texelsPerFace, facePixels = resolution * resolution;
    let completed = 0; const computeStarted = performance.now();
    progress('integrate', 0);
    for (let start = 0; start < report.texels; start += GPU_TILE_SIZE) {
      const length = Math.min(GPU_TILE_SIZE, report.texels - start), initial = new Uint32Array(length * STATE_WORDS);
      let pending: number[] = [];
      for (let i = 0; i < length; i++) {
        if (baked.atlas.faces[Math.floor((start + i) / facePixels)].appearance.metallic >= 1) initial[i * STATE_WORDS + 17] = 1;
        else pending.push(i);
      }
      device.queue.writeBuffer(state, 0, initial); pu[13] = start;
      let values: ArrayBuffer = initial.buffer;
      while (pending.length) {
        checkDevice(); pu[12] = pending.length;
        device.queue.writeBuffer(params, 0, parameters); device.queue.writeBuffer(active, 0, new Uint32Array(pending));
        // Four short dispatches, checking convergence after each 64 samples on GPU.
        const encoder = device.createCommandEncoder();
        for (let pass = 0; pass < 4; pass++) {
          const compute = encoder.beginComputePass(); compute.setPipeline(pipeline); compute.setBindGroup(0, bindGroup);
          compute.dispatchWorkgroups(pending.length); compute.end(); report.gpu!.dispatches++;
        }
        encoder.copyBufferToBuffer(state, 0, readback, 0, length * STATE_WORDS * 4);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(mapMode.READ, 0, length * STATE_WORDS * 4); checkDevice();
        values = readback.getMappedRange(0, length * STATE_WORDS * 4).slice(0); readback.unmap();
        const u = new Uint32Array(values); pending = [];
        let samples = 0, finished = 0, converged = 0;
        for (let i = 0; i < length; i++) {
          const o = i * STATE_WORDS; samples += u[o + 16];
          if (u[o + 19]) throw new Error(`GPU 路径校验失败（texel ${start + i}, flags ${u[o + 19]}）；未输出有误贴图`);
          if (!u[o + 17]) pending.push(i); else { finished++; if (u[o + 17] === 1) converged++; }
        }
        progress('integrate', completed + finished, report.totalSamples + samples, report.convergedTexels + converged);
      }
      const f32 = new Float32Array(values), u32 = new Uint32Array(values);
      for (let i = 0; i < length; i++) {
        const global = start + i, face = baked.atlas.faces[Math.floor(global / facePixels)];
        const pixel = (face.tileY + Math.floor(global % facePixels / resolution)) * baked.albedo.width + face.tileX + global % resolution;
        const o = i * STATE_WORDS, count = u32[o + 16];
        for (let c = 0; c < 3; c++) {
          const direct = f32[o + c], indirect = f32[o + 4 + c];
          const error = count > 1 ? Math.sqrt(Math.max(0, f32[o + 12 + c]) / (count - 1) / count) : count ? Infinity : 0;
          if (![direct, indirect, f32[o + 8 + c], f32[o + 12 + c]].every(Number.isFinite)) throw new Error('GPU 累积产生非有限值');
          baked.linear.direct[pixel * 3 + c] = direct; baked.linear.indirect[pixel * 3 + c] = indirect;
          baked.linear.standardError[pixel * 3 + c] = error; report.maxStandardError = Math.max(report.maxStandardError, error);
          baked.emissive.rgba[pixel * 4 + c] = encodeRadiance(face.appearance.emissive[c] + direct + indirect);
        }
        baked.linear.sampleCount[pixel] = count; report.totalSamples += count;
        report.minSamples = Math.min(report.minSamples, count); report.maxSamples = Math.max(report.maxSamples, count);
        report.pathTruncations += u32[o + 18];
        if (u32[o + 17] === 1) report.convergedTexels++; else report.unconvergedTexels++;
      }
      completed += length;
    }
    report.gpu!.computeMs = performance.now() - computeStarted;
    report.converged = report.unconvergedTexels === 0 && report.pathTruncations === 0;
    report.elapsedMs = performance.now() - started;
    if (!report.converged && options.requireConvergence !== false) throw new BakeConvergenceError(report);
    progress('padding', completed); dilateCharts(baked.atlas, [baked.emissive.rgba]);
    report.elapsedMs = performance.now() - started; baked.samplesPerPoint = report.maxSamples;
    progress('complete', completed); return baked;
  } finally {
    destroyed = true; for (const resource of resources) resource.destroy(); device.destroy();
  }
}
