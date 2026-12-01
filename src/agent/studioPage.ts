import { parseProject } from '../core/serialize';
import type { Box3 } from './geometry';
import { StudioRenderer, type StudioMode, type StudioOptions, type StudioPreset } from './render/studio';
import { presetById, type CameraOptions } from './views';
import { TimelapseCapture } from '../render/timelapseCapture';

const LIGHTING: Record<string, Omit<StudioOptions, 'showGround'> & { hdr: StudioPreset }> = {
  studio: { hdr: 'studio', background: '#141b1f', exposure: 1.02, environment: 0.6, ambient: 0.12, toneMapping: 'aces',
    sun: { intensity: 3.4, color: '#fff0d2', azimuth: 105, elevation: 47 } },
  golden: { hdr: 'sunset', background: '#191d21', exposure: 1.1, environment: 0.72, ambient: 0.16, toneMapping: 'aces',
    sun: { intensity: 3.0, color: '#ffddb3', azimuth: 135, elevation: 32 } },
  sunset: { hdr: 'sunset', background: '#1b151a', exposure: 1.18, environment: 0.6, ambient: 0.12, toneMapping: 'aces',
    sun: { intensity: 3.6, color: '#ffcf9e', azimuth: 102, elevation: 18 } },
  overcast: { hdr: 'room', background: '#1a2026', exposure: 1, environment: 1.05, ambient: 0.55, toneMapping: 'neutral', sun: null },
  night: { hdr: 'night', background: '#0a0f14', exposure: 1.35, environment: 0.5, ambient: 0.12, toneMapping: 'aces',
    sun: { intensity: 0.7, color: '#9fb8ff', azimuth: 250, elevation: 34 } },
};

interface LoadConfig {
  url: string;
  width: number;
  height: number;
  mode?: StudioMode;
  lighting?: string;
  exposure?: number;
  showGround?: boolean;
}

interface ViewMetrics {
  view: string;
  coverage: number;
  bbox: [number, number, number, number] | null;
  luminanceMean: number;
  luminanceStd: number;
  hueBuckets: number;
  edgeDensity: number;
  clippedHigh: number;
  clippedLow: number;
  ms: number;
}

interface Frame {
  label: string;
  canvas: HTMLCanvasElement;
  metrics: ViewMetrics;
}

function canvas2d(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建 2D 画布');
  return { canvas, ctx };
}

class StudioPage {
  private studio: StudioRenderer | null = null;
  private timelapse: TimelapseCapture | null = null;
  private bounds: Box3 | null = null;
  private readonly frames = new Map<string, Frame>();

  async load(config: LoadConfig) {
    this.dispose();
    const response = await fetch(config.url);
    if (!response.ok) throw new Error(`工程读取失败（HTTP ${response.status}）`);
    const project = parseProject(await response.json());
    const bounds = project.world.bounds();
    if (!bounds) throw new Error('工程里没有体素，请先运行 apply');
    const lighting = config.lighting ?? 'studio';
    const { hdr, ...setup } = LIGHTING[lighting] ?? LIGHTING.studio;
    const mode = config.mode ?? 'pbr';
    const studio = new StudioRenderer(config.width, config.height, {
      ...setup, exposure: config.exposure ?? setup.exposure, showGround: config.showGround ?? true,
    });
    this.studio = studio;
    const environment = mode === 'albedo' ? 'none' : await studio.setEnvironment(hdr);
    const started = performance.now();
    const stats = studio.setWorld(project.world, project.materials, bounds, mode);
    this.bounds = bounds;
    document.body.replaceChildren(studio.renderer.domElement);
    const gl = studio.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      name: project.name, mode, lighting, environment, exposure: config.exposure ?? setup.exposure,
      materials: project.world.materialCounts.size, voxels: project.world.voxelCount, ...stats, bounds,
      size: bounds.min.map((value, axis) => bounds.max[axis] - value + 1),
      surfaceMs: Math.round(performance.now() - started),
      renderer: String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    };
  }

  render(view: string, options: CameraOptions = {}) {
    if (!this.studio || !this.bounds) throw new Error('先载入工程再渲染');
    const start = performance.now();
    const mask = this.studio.capture(view, this.bounds, options);
    const { width, height } = mask;
    const { canvas, ctx } = canvas2d(width, height);
    ctx.drawImage(this.studio.renderer.domElement, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const silhouette = mask.getContext('2d')!.getImageData(0, 0, width, height).data;
    const metrics = measure(view, width, height, pixels, silhouette);
    const result = { ...metrics, ms: Math.round(performance.now() - start) };
    this.frames.set(view, { label: `${presetById(view).label} · ${view}`, canvas, metrics: result });
    return result;
  }

  sheet({ cols = 3, tileWidth = 480, tileHeight = 360 } = {}) {
    if (!this.frames.size) throw new Error('没有可合成的视角');
    const gap = 10, header = 26;
    const rows = Math.ceil(this.frames.size / cols);
    const width = cols * tileWidth + (cols + 1) * gap;
    const height = rows * (tileHeight + header) + (rows + 1) * gap;
    const { canvas, ctx } = canvas2d(width, height);
    ctx.fillStyle = '#0b0f12';
    ctx.fillRect(0, 0, width, height);
    let index = 0;
    for (const { label, canvas: frame, metrics } of this.frames.values()) {
      const x = gap + index % cols * (tileWidth + gap);
      const y = gap + Math.floor(index++ / cols) * (tileHeight + header + gap);
      ctx.fillStyle = '#111c22';
      ctx.fillRect(x, y, tileWidth, tileHeight + header);
      const scale = Math.min(tileWidth / frame.width, tileHeight / frame.height);
      const w = frame.width * scale, h = frame.height * scale;
      ctx.drawImage(frame, x + (tileWidth - w) / 2, y + header + (tileHeight - h) / 2, w, h);
      ctx.fillStyle = '#a3ddd7';
      ctx.font = 'bold 13px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(label, x + 8, y + 18, tileWidth - 16);
      if (tileWidth >= 270) {
        ctx.fillStyle = '#92aab1';
        ctx.font = '12px Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(`覆盖 ${(metrics.coverage * 100).toFixed(0)}%`, x + tileWidth - 8, y + 18);
        ctx.textAlign = 'left';
      }
    }
    return { dataUrl: canvas.toDataURL('image/png'), width, height };
  }

  captureTimelapse(input: unknown, caption: string, index: number, focus?: Box3) {
    const project = parseProject(input);
    this.timelapse ??= new TimelapseCapture();
    return this.timelapse.capture(project.world, project.materials, caption, index, focus);
  }

  dispose(): void {
    this.studio?.dispose();
    this.studio = null;
    this.timelapse?.dispose();
    this.timelapse = null;
    this.bounds = null;
    this.frames.clear();
  }
}

function measure(view: string, width: number, height: number, pixels: Uint8ClampedArray, silhouette: Uint8ClampedArray): Omit<ViewMetrics, 'ms'> {
  const bins = new Uint32Array(12);
  const luminance = new Float32Array(width * height);
  let visible = 0, sum = 0, square = 0, clippedHigh = 0, clippedLow = 0, hueTotal = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let i = 0; i < width * height; i++) {
    if (silhouette[i * 4] < 128) continue;
    const x = i % width, y = Math.floor(i / width);
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    const r = pixels[i * 4] / 255, g = pixels[i * 4 + 1] / 255, b = pixels[i * 4 + 2] / 255;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luminance[i] = luma;
    visible++;
    sum += luma;
    square += luma * luma;
    if (luma > 0.99) clippedHigh++;
    if (luma < 0.02) clippedLow++;
    const max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
    if (max > 0.08 && delta / max > 0.12) {
      const hue = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
      bins[Math.floor(((hue + 6) % 6) * 2)]++;
      hueTotal++;
    }
  }
  let edges = 0, pairs = 0;
  for (let i = 0; i < luminance.length; i++) {
    if (silhouette[i * 4] < 128) continue;
    for (const other of [(i + 1) % width ? i + 1 : -1, i + width]) {
      if (other < 0 || other >= luminance.length || silhouette[other * 4] < 128) continue;
      pairs++;
      if (Math.abs(luminance[i] - luminance[other]) > 0.045) edges++;
    }
  }
  const luminanceMean = visible ? sum / visible : 0;
  return {
    view, coverage: visible / (width * height),
    bbox: visible ? [minX / width, minY / height, (maxX + 1) / width, (maxY + 1) / height] : null,
    luminanceMean, luminanceStd: visible ? Math.sqrt(Math.max(0, square / visible - luminanceMean ** 2)) : 0,
    hueBuckets: hueTotal ? bins.filter((count) => count >= hueTotal * 0.02).length : 0,
    edgeDensity: pairs ? edges / pairs : 0,
    clippedHigh: visible ? clippedHigh / visible : 0,
    clippedLow: visible ? clippedLow / visible : 0,
  };
}

export function mountStudioPage(): void {
  const page = new StudioPage();
  Object.assign(window, { pixel3dAgent: {
    load: (config: LoadConfig) => page.load(config),
    render: (view: string, options?: CameraOptions) => page.render(view, options),
    sheet: (options: { cols?: number; tileWidth?: number; tileHeight?: number }) => page.sheet(options),
    captureTimelapse: (input: unknown, caption: string, index: number, focus?: Box3) =>
      page.captureTimelapse(input, caption, index, focus),
    dispose: () => page.dispose(),
  } });
}
