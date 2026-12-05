import * as THREE from 'three';
import type { MaterialDef } from '../../core/materials';
import type { VoxelWorld } from '../../core/voxelWorld';
import { GpuRaytracer } from './GpuRaytracer';
import {
  buildRtScene,
  sampleScene,
  toneMap,
  type RtCamera,
  type RtScene,
  type Vec3,
} from './core';

export interface RaytraceOptions {
  camera: THREE.PerspectiveCamera;
  world: VoxelWorld;
  materials: MaterialDef[];
  width: number;
  height: number;
}

export interface RaytraceStatus {
  samples: number;
  target: number;
  scale: number;
  ms: number;
  backend: 'gpu' | 'cpu' | 'starting';
  message?: string;
}

/**
 * Progressive path tracer layered above the WebGL viewport. WebGPU compute is
 * preferred; the CPU tracer remains as a universal fallback so the preview
 * still works in older browsers or when the GPU device is lost.
 */
export class RaytraceOverlay {
  readonly canvas: HTMLCanvasElement;
  readonly gpuCanvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null = null;
  private scene: RtScene | null = null;
  private camera: THREE.PerspectiveCamera;
  private world: VoxelWorld;
  private materials: MaterialDef[];
  private width: number;
  private height: number;
  private scale = 0.5;
  private samples = new Float32Array(0);
  private sampleCount = 0;
  private frame = 0;
  private targetSamples = 16;
  private presented = false;
  private disposed = false;
  private gpuPending = false;
  private active = false;
  private dirty = true;
  private lastKey = '';
  private hasScene = false;
  private onStatus?: (status: RaytraceStatus) => void;
  private lastTime = 0;
  private raf = 0;
  private lastSampleAt = 0;
  private estimatedSppMs = 0;
  private gpu: GpuRaytracer | null = null;
  private gpuInit: Promise<GpuRaytracer | null> | null = null;
  private backend: 'gpu' | 'cpu' | 'starting' = 'starting';
  private gpuFailure: string | null = null;
  private backendMessage: string | null = null;
  private lastCameraKey = '';
  private gpuSample = 0;

  constructor(container: HTMLElement, options: RaytraceOptions) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'raytrace-canvas';
    container.appendChild(this.canvas);
    this.canvas.setAttribute('aria-label', '光线追踪预览');
    this.gpuCanvas = document.createElement('canvas');
    this.gpuCanvas.className = 'raytrace-canvas';
    container.appendChild(this.gpuCanvas);
    this.gpuCanvas.setAttribute('aria-label', 'GPU 光线追踪预览');
    this.gpuCanvas.style.display = 'none';
    this.camera = options.camera;
    this.world = options.world;
    this.materials = options.materials;
    this.width = options.width;
    this.height = options.height;
    this.resize(options.width, options.height);
  }

  setStatusListener(listener: (status: RaytraceStatus) => void): void {
    this.onStatus = listener;
  }

  setScene(world: VoxelWorld, materials: MaterialDef[]): void {
    this.world = world;
    this.materials = materials;
    this.rebuild();
  }

  setMaterials(materials: MaterialDef[]): void {
    this.materials = materials;
    this.rebuild();
  }

  setSize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.resize(width, height);
    this.reset();
  }

  setActive(active: boolean): void {
    this.active = active;
    this.presented = false;
    this.syncVisibility();
    if (!active) {
      this.backend = 'starting';
      this.gpuFailure = null;
      this.backendMessage = null;
      if (this.gpu) {
        this.gpu.dispose();
        this.gpu = null;
      }
    }
    if (active && this.hasScene) {
      void this.ensureGpu();
      this.reset();
      this.start();
    } else {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  /**
   * Called by the viewport every frame while the preview is visible. When the
   * camera moved, the old accumulation is invalid, so restart from sample 0.
   * This also restarts sampling after the previous view reached its target.
   */
  notifyCameraChanged(): void {
    if (!this.active || !this.scene) return;
    const key = cameraKey(this.snapshotCamera());
    const lastKey = this.gpu ? this.lastCameraKey : this.lastKey;
    if (key === lastKey) return;
    this.lastKey = key;
    this.lastCameraKey = key;
    this.reset();
    this.start();
  }

  get isActive(): boolean {
    return this.active;
  }

  get backendName(): 'gpu' | 'cpu' | 'starting' {
    return this.backend;
  }

  get hasPresentedFrame(): boolean {
    return this.active && this.presented;
  }

  setScale(scale: number): void {
    this.setQuality({ scale });
  }

  setQuality({ scale, samples }: { scale?: number; samples?: number }): void {
    if (samples !== undefined && Number.isFinite(samples)) {
      this.targetSamples = Math.max(1, Math.min(96, Math.round(samples)));
    }
    if (scale !== undefined && Number.isFinite(scale)) {
      this.scale = Math.max(0.25, Math.min(1, scale));
      this.resize(this.width, this.height);
    }
    this.reset();
    if (this.active) this.start();
  }

  private syncVisibility(): void {
    const visible = this.active && this.presented;
    this.canvas.style.display = visible && this.backend === 'cpu' ? 'block' : 'none';
    this.gpuCanvas.style.display = visible && this.backend === 'gpu' ? 'block' : 'none';
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    cancelAnimationFrame(this.raf);
    this.gpu?.dispose();
    this.gpu = null;
    this.canvas.remove();
    this.gpuCanvas.remove();
  }

  private rebuild(): void {
    try {
      this.scene = buildRtScene(this.world, this.materials);
      this.hasScene = true;
      this.gpu?.setScene(this.scene);
    } catch {
      this.scene = null;
      this.hasScene = false;
      this.gpu?.setScene(null);
      this.canvas.style.display = 'none';
      this.gpuCanvas.style.display = 'none';
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.onStatus?.({
        samples: 0,
        target: this.targetSamples,
        scale: this.scale,
        ms: 0,
        backend: this.backend,
        message: '光追场景不可用',
      });
      return;
    }
    this.reset();
    if (this.active) this.start();
  }

  private resize(width: number, height: number): void {
    const cpuScale = Math.min(this.scale, 0.2, 240 / Math.max(width, height));
    this.canvas.width = Math.max(1, Math.round(width * cpuScale));
    this.canvas.height = Math.max(1, Math.round(height * cpuScale));
    this.gpuCanvas.width = Math.max(1, Math.round(width * this.scale));
    this.gpuCanvas.height = Math.max(1, Math.round(height * this.scale));
    this.gpu?.setSize(this.gpuCanvas.width, this.gpuCanvas.height);
    this.samples = new Float32Array(this.canvas.width * this.canvas.height * 3);
    this.sampleCount = 0;
    this.dirty = true;
    this.presented = false;
    this.syncVisibility();
  }

  private reset(): void {
    this.presented = this.backend === 'gpu' && this.presented;
    this.syncVisibility();
    this.samples.fill(0);
    this.sampleCount = 0;
    this.frame = 0;
    this.dirty = true;
    this.gpuSample = 0;
  }

  private start(): void {
    if (this.raf) return;
    this.lastTime = performance.now();
    this.tick();
  }

  private ensureGpu(): void {
    if (this.gpu || this.gpuFailure || this.gpuInit) return;
    this.gpuInit = GpuRaytracer.create(this.gpuCanvas, (reason) => {
      this.gpuFailure = reason;
      this.gpu?.dispose();
      this.gpu = null;
      this.backend = 'cpu';
      this.resize(this.width, this.height);
      this.ensureCpuContext();
      this.canvas.style.display = this.active ? 'block' : 'none';
      this.gpuCanvas.style.display = 'none';
      this.onStatus?.({
        samples: 0,
        target: this.targetSamples,
        scale: this.scale,
        ms: 0,
        backend: 'cpu',
        message: `WebGPU 设备丢失：${reason}`,
      });
      this.reset();
      if (this.active) this.start();
    })
      .then((gpu) => {
        if (this.disposed || !this.active) {
          gpu?.dispose();
          return null;
        }
        if (!gpu) {
          this.gpuFailure = 'WebGPU 无适配器';
          this.backend = 'cpu';
          this.backendMessage = 'WebGPU 无适配器，已回退 CPU';
          this.canvas.style.display = this.active ? 'block' : 'none';
          this.gpuCanvas.style.display = 'none';
          this.resize(this.width, this.height);
          this.ensureCpuContext();
          this.reset();
          this.onStatus?.({
            samples: 0,
            target: this.targetSamples,
            scale: this.scale,
            ms: 0,
            backend: 'cpu',
            message: 'WebGPU 无适配器，已回退 CPU',
          });
          return null;
        }
        if (!this.hasScene || !this.scene) {
          gpu.dispose();
          this.gpuFailure = '场景为空';
          this.backend = 'cpu';
          this.ensureCpuContext();
          return null;
        }
        this.gpu = gpu;
        this.backend = 'gpu';
        this.backendMessage = null;
        this.canvas.style.display = 'none';
        this.gpuCanvas.style.display = this.active ? 'block' : 'none';
        this.resize(this.width, this.height);
        gpu.setSize(this.gpuCanvas.width, this.gpuCanvas.height);
        gpu.setScene(this.scene);
        this.gpuSample = 0;
        if (this.active) this.start();
        return gpu;
      })
      .catch((error: unknown) => {
        this.gpuFailure = error instanceof Error ? error.message : String(error);
        this.backend = 'cpu';
        this.backendMessage = `WebGPU 初始化失败：${this.gpuFailure}`;
        this.canvas.style.display = this.active ? 'block' : 'none';
        this.gpuCanvas.style.display = 'none';
        this.resize(this.width, this.height);
        this.ensureCpuContext();
        this.reset();
        return null;
      })
      .finally(() => {
        this.gpuInit = null;
      });
  }

  private ensureCpuContext(): void {
    if (this.context) return;
    this.context = this.canvas.getContext('2d');
    if (!this.context) throw new Error('无法创建 2D 画布');
  }

  private tick = (): void => {
    if (!this.active || !this.scene) {
      this.raf = 0;
      return;
    }
    if (this.gpu) {
      this.tickGpu();
      return;
    }
    if (this.backend === 'starting' && this.gpuInit) {
      this.onStatus?.({
        samples: 0,
        target: this.targetSamples,
        scale: this.scale,
        ms: 0,
        backend: 'starting',
        message: 'GPU 初始化…',
      });
      this.raf = requestAnimationFrame(this.tick);
      return;
    }
    this.ensureCpuContext();
    if (!this.context) {
      this.raf = 0;
      return;
    }
    const started = performance.now();
    const camera = this.snapshotCamera();
    const key = cameraKey(camera);
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.reset();
    }
    if (this.sampleCount >= this.targetSamples) {
      this.raf = 0;
      this.onStatus?.({
        samples: this.sampleCount,
        target: this.targetSamples,
        scale: this.scale,
        ms: 0,
        backend: 'cpu',
        message: this.backendMessage ?? undefined,
      });
      return;
    }

    if (this.estimatedSppMs > 0 && performance.now() - this.lastSampleAt < this.estimatedSppMs) {
      this.raf = requestAnimationFrame(this.tick);
      return;
    }

    const budgetMs = 5;
    const width = this.canvas.width;
    const height = this.canvas.height;
    const scene = this.scene;
    let rows = 0;
    for (let y = this.frame; y < height; y += 1) {
      const seedOffset = (this.sampleCount + 1) * 7919;
      for (let x = 0; x < width; x++) {
        const jitter = hash2(x, y, seedOffset);
        const radiance = sampleScene(scene, camera, x + jitter.x, y + jitter.y, width, height, seedOffset + x * 31 + y * 17, 3);
        const offset = (y * width + x) * 3;
        this.samples[offset] += radiance[0];
        this.samples[offset + 1] += radiance[1];
        this.samples[offset + 2] += radiance[2];
      }
      this.frame = y + 1;
      rows += 1;
      if (performance.now() - started > budgetMs) break;
    }

    if (this.frame >= height) {
      this.frame = 0;
      this.sampleCount += 1;
      this.estimatedSppMs = performance.now() - started;
      this.lastSampleAt = performance.now();
      this.present();
    }
    this.onStatus?.({
      samples: this.sampleCount,
      target: this.targetSamples,
      scale: this.scale,
      ms: performance.now() - started,
      backend: 'cpu',
      message: this.backendMessage ?? undefined,
    });
    this.raf = requestAnimationFrame(this.tick);
  };

  private tickGpu(): void {
    if (!this.gpu || !this.scene) {
      this.raf = 0;
      return;
    }
    const started = performance.now();
    const camera = this.snapshotCamera();
    const key = cameraKey(camera);
    if (key !== this.lastCameraKey) {
      this.lastCameraKey = key;
      this.gpuSample = 0;
    }
    if (this.gpuSample >= this.targetSamples) {
      this.raf = 0;
      this.onStatus?.({
        samples: this.gpuSample,
        target: this.targetSamples,
        scale: this.scale,
        ms: 0,
        backend: 'gpu',
      });
      return;
    }
    if (this.gpuPending) {
      this.raf = requestAnimationFrame(this.tick);
      return;
    }
    const gpu = this.gpu;
    const work = gpu.renderSample(camera, this.gpuSample);
    if (!work) {
      this.raf = 0;
      return;
    }
    this.gpuPending = true;
    void work.catch(() => {}).finally(() => {
      if (this.gpu === gpu) this.gpuPending = false;
    });
    this.gpuSample += 1;
    this.presented = true;
    this.syncVisibility();
    this.onStatus?.({
      samples: this.gpuSample,
      target: this.targetSamples,
      scale: this.scale,
      ms: performance.now() - started,
      backend: 'gpu',
    });
    if (this.gpuSample < this.targetSamples) {
      this.raf = requestAnimationFrame(this.tick);
    } else {
      this.raf = 0;
    }
  }

  private present(): void {
    if (!this.context) return;
    const width = this.canvas.width;
    const height = this.canvas.height;
    const image = this.context.createImageData(width, height);
    const inv = 1 / Math.max(1, this.sampleCount);
    for (let i = 0, o = 0; i < width * height; i++, o += 3) {
      image.data[i * 4] = Math.round(toneMap(this.samples[o] * inv) * 255);
      image.data[i * 4 + 1] = Math.round(toneMap(this.samples[o + 1] * inv) * 255);
      image.data[i * 4 + 2] = Math.round(toneMap(this.samples[o + 2] * inv) * 255);
      image.data[i * 4 + 3] = 255;
    }
    this.context.putImageData(image, 0, 0);
    this.presented = true;
    this.syncVisibility();
    this.dirty = false;
  }

  /** A tiny bilateral filter; cleans up low-sample grain without blurring edges. */
  private denoise(): void {
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (width * height < 4) return;
    const src = new Float32Array(this.samples);
    const inv = 1 / Math.max(1, this.sampleCount);
    const radius = 1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 3;
        let r = 0, g = 0, b = 0, weight = 0;
        for (let oy = -radius; oy <= radius; oy++) {
          const sy = y + oy;
          if (sy < 0 || sy >= height) continue;
          for (let ox = -radius; ox <= radius; ox++) {
            const sx = x + ox;
            if (sx < 0 || sx >= width) continue;
            const offset = (sy * width + sx) * 3;
            const nr = src[offset] * inv, ng = src[offset + 1] * inv, nb = src[offset + 2] * inv;
            const lumA = Math.log(1 + (src[index] + src[index + 1] + src[index + 2]) * inv * 0.33);
            const lumB = Math.log(1 + (nr + ng + nb) * 0.33);
            const w = Math.exp(-Math.abs(lumA - lumB) * 3.2) / (1 + Math.abs(ox) + Math.abs(oy));
            r += nr * w; g += ng * w; b += nb * w; weight += w;
          }
        }
        if (weight > 0) {
          this.samples[index] = (r / weight) * this.sampleCount;
          this.samples[index + 1] = (g / weight) * this.sampleCount;
          this.samples[index + 2] = (b / weight) * this.sampleCount;
        }
      }
    }
  }

  private snapshotCamera(): RtCamera {
    const position = this.camera.position;
    const matrix = this.camera.matrixWorld;
    const right: Vec3 = [matrix.elements[0], matrix.elements[1], matrix.elements[2]];
    const up: Vec3 = [matrix.elements[4], matrix.elements[5], matrix.elements[6]];
    const forward: Vec3 = [-matrix.elements[8], -matrix.elements[9], -matrix.elements[10]];
    return {
      origin: [position.x, position.y, position.z],
      right,
      up,
      forward,
      fovY: (this.camera.fov * Math.PI) / 180,
      aspect: this.width / Math.max(1, this.height),
    };
  }
}

function cameraKey(camera: RtCamera): string {
  return [
    ...camera.origin.map((v) => v.toFixed(3)),
    ...camera.right.map((v) => v.toFixed(4)),
    ...camera.up.map((v) => v.toFixed(4)),
  ].join(',');
}

function hash2(x: number, y: number, seed: number): { x: number; y: number } {
  let h = (x * 374761393 + y * 668265263 + seed * 362437) >>> 0;
  h = (h ^ (h >>> 13)) * 1274126177 >>> 0;
  const a = (h & 0xffff) / 65536;
  h = (h * 1103515245 + 12345) >>> 0;
  const b = (h & 0xffff) / 65536;
  return { x: a, y: b };
}
