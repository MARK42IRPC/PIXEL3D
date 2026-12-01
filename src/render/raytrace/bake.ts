import { linearToSrgb } from '../../core/color';
import { meshWorld, type MeshData } from '../../core/mesher';
import type { ProjectData } from '../../core/serialize';
import type { VoxelWorld } from '../../core/voxelWorld';
import { buildRtScene, type Vec3 } from './core';
import { buildSurfaceAtlas, dilateCharts, type SurfaceAtlas } from './bake/atlas';
import { TransportScene, sampleTransport, xorshift32, type SurfaceHit } from './bake/transport';
import { aoAt, surfaceNormal, worldNormal } from './bake/surface';

export interface BakeOptions {
  /** Automatic hardware WebGPU with an explicitly reported CPU fallback. */
  backend?: 'auto' | 'webgpu' | 'cpu';
  texelsPerFace?: number;
  /** Deprecated: actual transport always samples every texel. */
  sampleGrid?: number;
  /** Fixed-sample diagnostic override; production uses min/maxSamples. */
  samplesPerPoint?: number;
  minSamples?: number; maxSamples?: number;
  relativeError?: number; absoluteError?: number;
  /** Safety limit, not a substitute for Russian roulette. Reaching it marks incomplete. */
  bounces?: number;
  edgeBevel?: number;
  surfaceOnly?: boolean;
  /** Only diagnostic callers may request incomplete buffers. GLB export refuses them. */
  requireConvergence?: boolean;
  seed?: number;
  onProgress?: (progress: BakeProgress) => void;
}
export interface BakeProgress {
  phase: 'prepare' | 'uv' | 'integrate' | 'padding' | 'encode' | 'complete';
  completed: number; total: number; samples: number; converged: number; elapsedMs: number;
  backend?: 'cpu' | 'webgpu'; device?: string; backendReason?: string;
}
export interface BakedTexture { width: number; height: number; rgba: Uint8Array }
export interface BakedNormalTexture extends BakedTexture { bevelRatio: number; bevelTexels: number }
export interface BakeReport {
  schemaVersion: 2; mode: 'surface' | 'lighting'; converged: boolean;
  texels: number; convergedTexels: number; unconvergedTexels: number;
  totalSamples: number; minSamples: number; maxSamples: number;
  relativeError: number; absoluteError: number; maxStandardError: number;
  pathTruncations: number; elapsedMs: number; charts: number; padding: number;
  lighting: 'black-world'; output: 'clamp(Le+directDiffuse+indirectDiffuse,0,1)';
  specular: 'runtime-only'; sss: 'thin-diffuse-transmission';
  backend?: 'cpu' | 'webgpu'; device?: string; backendReason?: string;
  gpu?: { dispatches: number; computeMs: number; lightSampling: string };
}
export interface BakedSurface {
  mesh: MeshData; albedo: BakedTexture; emissive: BakedTexture;
  /** R=0, G=roughness, B=metallic, A=thin diffuse transmission amount. */
  metallicRoughness: BakedTexture;
  normal: BakedNormalTexture; tangents: Float32Array;
  /** No separate thickness image: retained only to reject obsolete callers at migration. */
  subsurface?: BakedTexture;
  hasSubsurface: boolean; atlas: SurfaceAtlas; report: BakeReport;
  linear: { emission: Float32Array; direct: Float32Array; indirect: Float32Array; standardError: Float32Array; sampleCount: Uint32Array };
  faceCount: number; texelsPerFace: number; bleedPixels: number;
  sampleGrid: number; samplesPerPoint: number; bounces: number;
}
export class BakeConvergenceError extends Error {
  constructor(public report: BakeReport) {
    super(`烘焙未收敛：${report.unconvergedTexels} 个像素未满足误差目标，${report.pathTruncations} 条路径触及安全深度；请增加采样后重试`);
    this.name = 'BakeConvergenceError';
  }
}
export const validInt = (v: number | undefined, fallback: number, min: number, max: number): number => {
  const n = v ?? fallback;
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`无效烘焙参数 ${n}（允许 ${min}–${max}）`);
  return n;
};
const radical = (n: number, base: number): number => { let value = 0, f = 1 / base; while (n) { value += (n % base) * f; n = Math.floor(n / base); f /= base; } return value; };
/** Gutter texels owned by every chart; reported so the GLB metadata stays truthful. */
export const BLEED_PIXELS = 4;
export const encodeRadiance = (v: number): number => Math.round(linearToSrgb(Math.max(0, Math.min(1, v))) * 255);

/** Synchronous CPU reference. Production selects the backend in bake/backend.ts. */
export function bakeRaytracedSurface(project: ProjectData, options: BakeOptions = {}): BakedSurface {
  const started = performance.now(); let lastProgress = -Infinity;
  const report: BakeReport = {
    schemaVersion: 2, mode: options.surfaceOnly ? 'surface' : 'lighting', converged: false,
    texels: 0, convergedTexels: 0, unconvergedTexels: 0, totalSamples: 0, minSamples: Infinity, maxSamples: 0,
    relativeError: options.relativeError ?? 0.03, absoluteError: options.absoluteError ?? 0.002,
    maxStandardError: 0, pathTruncations: 0, elapsedMs: 0, charts: 0, padding: 4,
    lighting: 'black-world', output: 'clamp(Le+directDiffuse+indirectDiffuse,0,1)',
    specular: 'runtime-only', sss: 'thin-diffuse-transmission',
    backend: 'cpu',
  };
  if (![report.relativeError, report.absoluteError].every(v => Number.isFinite(v) && v >= 0) || report.relativeError + report.absoluteError <= 0) throw new Error('误差目标必须为有限正数');
  const progress = (phase: BakeProgress['phase'], completed: number, force = false): void => {
    const now = performance.now();
    if (force || now - lastProgress >= 100) {
      options.onProgress?.({ phase, completed, total: report.texels, samples: report.totalSamples, converged: report.convergedTexels, elapsedMs: now - started, backend: 'cpu' });
      lastProgress = now;
    }
  };
  progress('prepare', 0, true);
  const resolution = validInt(options.texelsPerFace, 8, 1, 32);
  const minSamples = validInt(options.samplesPerPoint ?? options.minSamples, 256, 1, 1_048_576);
  const maxSamples = validInt(options.samplesPerPoint ?? options.maxSamples, 16384, minSamples, 1_048_576);
  const bounces = validInt(options.bounces, 64, 1, 256);
  const mesh = meshWorld(project.world, { local: false, uvScale: 1, ao: true, materials: project.materials });
  if (!mesh.quadCount) throw new Error('场景里还没有体素，无法烘焙贴图');
  progress('uv', 0, true);
  const atlas = buildSurfaceAtlas(mesh, project.materials, resolution, BLEED_PIXELS);
  const { width, height } = atlas, pixels = width * height;
  const texture = (): BakedTexture => ({ width, height, rgba: new Uint8Array(pixels * 4) });
  const albedo = texture(), emissive = texture(), metallicRoughness = texture();
  const bevelTexels = Math.min(Math.floor(resolution / 4), Math.round(Math.max(0, Math.min(0.25, options.edgeBevel ?? 0)) * resolution));
  const normal: BakedNormalTexture = { ...texture(), bevelRatio: bevelTexels / resolution, bevelTexels };
  const tangents = new Float32Array(mesh.positions.length / 3 * 4);
  for (let i = 0; i < pixels; i++) {
    albedo.rgba[i * 4 + 3] = emissive.rgba[i * 4 + 3] = normal.rgba[i * 4 + 3] = 255;
    normal.rgba.set([128, 128, 255], i * 4);
  }
  const linear = {
    emission: new Float32Array(pixels * 3), direct: new Float32Array(pixels * 3), indirect: new Float32Array(pixels * 3),
    standardError: new Float32Array(pixels * 3), sampleCount: new Uint32Array(pixels),
  };
  const transport = options.surfaceOnly ? null : new TransportScene(buildRtScene(project.world, project.materials), atlas.faces);
  report.texels = mesh.quadCount * resolution * resolution; report.charts = atlas.charts.length;
  let completed = 0, hasSubsurface = false;
  progress('integrate', completed, true);
  for (const face of atlas.faces) {
    const m = face.appearance; hasSubsurface ||= m.subsurface > 0;
    for (let corner = 0; corner < 4; corner++) tangents.set([...face.u, 1], (face.vertex + corner) * 4);
    for (let y = 0; y < resolution; y++) for (let x = 0; x < resolution; x++) {
      const pixel = (face.tileY + y) * width + face.tileX + x, p4 = pixel * 4, p3 = pixel * 3;
      const u = (x + 0.5) / resolution, v = (y + 0.5) / resolution, ao = aoAt(face, u, v);
      const tangent = surfaceNormal(project.world, face, u, v, normal.bevelRatio);
      for (let c = 0; c < 3; c++) {
        albedo.rgba[p4 + c] = Math.round(linearToSrgb(m.baseColor[c] * ao) * 255);
        normal.rgba[p4 + c] = Math.round((tangent[c] * 0.5 + 0.5) * 255);
        linear.emission[p3 + c] = m.emissive[c];
      }
      metallicRoughness.rgba.set([0, Math.round(m.roughness * 255), Math.round(m.metallic * 255), Math.round(m.subsurface * 255)], p4);
      const sumDirect = [0, 0, 0], sumIndirect = [0, 0, 0], mean = [0, 0, 0], m2 = [0, 0, 0], error = [0, 0, 0];
      let count = 0, converged = !transport?.lights.length || m.metallic >= 1;
      if (!converged && transport) {
        const seed = ((face.voxel[0] * 73856093 ^ face.voxel[1] * 19349663 ^ face.voxel[2] * 83492791) + (face.id + 1) * 104729 + x * 193 + y * 769 + (options.seed ?? 1)) >>> 0;
        const shiftRng = xorshift32(seed), shiftU = shiftRng(), shiftV = shiftRng();
        for (let sample = 0; sample < maxSamples; sample++) {
          const su = (x + (radical(sample + 1, 2) + shiftU) % 1) / resolution;
          const sv = (y + (radical(sample + 1, 3) + shiftV) % 1) / resolution;
          const position = face.p.map((p, a) => p + face.u[a] * su + face.v[a] * sv) as Vec3;
          const surface: SurfaceHit = { position, normal: face.normal, voxel: face.voxel, materialId: face.materialId, t: 0 };
          const shading = worldNormal(face, surfaceNormal(project.world, face, su, sv, normal.bevelRatio));
          const sampleSeed = (Math.imul(sample + 1, 0x9e3779b1) ^ seed) >>> 0;
          const result = sampleTransport(transport, surface, shading, m, xorshift32(sampleSeed), bounces);
          report.pathTruncations += result.truncated ? 1 : 0;
          count++;
          for (let c = 0; c < 3; c++) {
            sumDirect[c] += result.direct[c]; sumIndirect[c] += result.indirect[c];
            const value = result.direct[c] + result.indirect[c], delta = value - mean[c];
            mean[c] += delta / count; m2[c] += delta * (value - mean[c]);
          }
          if (count >= minSamples && (count % 64 === 0 || count === maxSamples)) {
            for (let c = 0; c < 3; c++) error[c] = count > 1 ? Math.sqrt(Math.max(0, m2[c]) / (count - 1) / count) : Infinity;
            converged = error.every((e, c) => 2.576 * e <= report.absoluteError + report.relativeError * Math.abs(mean[c]));
            if (converged) break;
          }
          if (sample % 1024 === 0) progress('integrate', completed);
        }
      }
      for (let c = 0; c < 3; c++) {
        linear.direct[p3 + c] = count ? sumDirect[c] / count : 0;
        linear.indirect[p3 + c] = count ? sumIndirect[c] / count : 0;
        linear.standardError[p3 + c] = error[c];
        emissive.rgba[p4 + c] = encodeRadiance(m.emissive[c] + (count ? (sumDirect[c] + sumIndirect[c]) / count : 0));
      }
      linear.sampleCount[pixel] = count;
      report.totalSamples += count; report.minSamples = Math.min(report.minSamples, count); report.maxSamples = Math.max(report.maxSamples, count);
      report.maxStandardError = Math.max(report.maxStandardError, ...error);
      if (converged) report.convergedTexels++; else report.unconvergedTexels++;
      completed++; progress('integrate', completed);
    }
  }
  report.converged = report.unconvergedTexels === 0 && report.pathTruncations === 0;
  report.elapsedMs = performance.now() - started;
  if (!report.converged && options.requireConvergence !== false) throw new BakeConvergenceError(report);
  progress('padding', completed, true);
  dilateCharts(atlas, [albedo.rgba, emissive.rgba, metallicRoughness.rgba, normal.rgba]);
  mesh.colors.fill(1); report.elapsedMs = performance.now() - started;
  progress('complete', completed, true);
  return { mesh, albedo, emissive, metallicRoughness, normal, tangents, hasSubsurface, atlas, report, linear,
    faceCount: mesh.quadCount, texelsPerFace: resolution, bleedPixels: BLEED_PIXELS, sampleGrid: resolution,
    samplesPerPoint: report.maxSamples, bounces };
}

/** Legacy geometric utility; thickness is no longer packed over roughness. */
export const BAKED_THICKNESS_DEPTH = 8;
export function wallThickness(world: VoxelWorld, voxel: Vec3, normal: Vec3, maxDepth = BAKED_THICKNESS_DEPTH): number {
  let depth = 1;
  while (depth < maxDepth && world.get(voxel[0] - normal[0] * depth, voxel[1] - normal[1] * depth, voxel[2] - normal[2] * depth)) depth++;
  return Math.min(1, depth / maxDepth);
}
