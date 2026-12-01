import { resolveMaterialAppearance, type ResolvedMaterial } from '../../../core/materials';
import { type RtScene, type Vec3, normalize, xorshift32 } from '../core';
import type { SurfaceFace } from './atlas';
export { xorshift32 };
export const EPSILON = 1e-5;
const PI = Math.PI;
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mul = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const max = (a: Vec3): number => Math.max(...a);
const lum = (a: Vec3): number => a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722;
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export interface SurfaceHit { position: Vec3; normal: Vec3; voxel: Vec3; materialId: number; t: number }
const faceKey = (voxel: Vec3, normal: Vec3): string => `${voxel.join(',')}|${normal.join(',')}`;

/** Boundary DDA: reports BOTH entry and exit, never ignores an arbitrary solid cell.
 * Only exposed boundaries are surfaces, matching the exported mesh. */
export function traceSurface(scene: RtScene, origin: Vec3, direction: Vec3, maxDistance = Infinity): SurfaceHit | null {
  let near = -Infinity, far = Infinity, nearAxis = 0;
  for (let axis = 0; axis < 3; axis++) {
    const lo = scene.origin[axis], hi = lo + scene.size[axis], d = direction[axis];
    if (d === 0) { if (origin[axis] < lo || origin[axis] >= hi) return null; continue; }
    const a = (lo - origin[axis]) / d, b = (hi - origin[axis]) / d;
    if (Math.min(a, b) > near) { near = Math.min(a, b); nearAxis = axis; }
    far = Math.min(far, Math.max(a, b));
  }
  far = Math.min(far, maxDistance);
  if (far < 0 || near > far) return null;
  const start = Math.max(0, near), sample = start + EPSILON * 0.01;
  const cell = origin.map((value, axis) => Math.floor(value + direction[axis] * sample)) as Vec3;
  const get = (p: Vec3): number => {
    const x = p[0] - scene.origin[0], y = p[1] - scene.origin[1], z = p[2] - scene.origin[2];
    if (x < 0 || y < 0 || z < 0 || x >= scene.size[0] || y >= scene.size[1] || z >= scene.size[2]) return 0;
    return scene.voxels[x + scene.size[0] * (y + scene.size[1] * z)];
  };
  let material = get(cell);
  if (near > 0 && material) {
    const n: Vec3 = [0, 0, 0]; n[nearAxis] = direction[nearAxis] > 0 ? -1 : 1;
    return { position: add(origin, scale(direction, near)), normal: n, voxel: [...cell], materialId: material, t: near };
  }
  const step = direction.map(d => Math.sign(d));
  const delta = direction.map(d => d === 0 ? Infinity : Math.abs(1 / d));
  const next = direction.map((d, axis) => d === 0 ? Infinity : (cell[axis] + (d > 0 ? 1 : 0) - origin[axis]) / d);
  // Every event crosses at least one grid plane; the bound follows the actual box size.
  const bound = scene.size[0] + scene.size[1] + scene.size[2] + 6;
  for (let guard = 0; guard < bound; guard++) {
    const t = Math.min(...next); if (!Number.isFinite(t) || t > far) return null;
    const previous: Vec3 = [...cell]; let axis = next.indexOf(t);
    // Advance tied axes together so a ray touching an edge does not hit a zero-width cell.
    for (let a = 0; a < 3; a++) if (Math.abs(next[a] - t) <= 1e-10 * Math.max(1, Math.abs(t))) {
      cell[a] += step[a]; next[a] += delta[a];
    }
    const after = get(cell);
    if (!!material !== !!after) {
      const n: Vec3 = [0, 0, 0]; n[axis] = material ? step[axis] : -step[axis];
      return { position: add(origin, scale(direction, t)), normal: n, voxel: material ? previous : [...cell], materialId: material || after, t };
    }
    material = after;
  }
  throw new Error('DDA 未在几何边界内结束');
}

export function offsetPoint(position: Vec3, normal: Vec3, direction: Vec3): Vec3 {
  return add(position, scale(normal, dot(normal, direction) >= 0 ? EPSILON : -EPSILON));
}

export interface Light { face: SurfaceFace; probability: number; cumulative: number }
interface LightDistribution { weights: number[]; total: number }
export class TransportScene {
  lights: Light[] = [];
  byFace = new Map<string, Light>();
  appearanceCache = new Map<string, ResolvedMaterial>();
  distributionCache = new Map<string, LightDistribution>();
  constructor(public scene: RtScene, faces: SurfaceFace[]) {
    const sources = faces.filter(f => max(f.appearance.emissive) > 0);
    const power = sources.reduce((sum, f) => sum + lum(f.appearance.emissive), 0);
    let cdf = 0;
    for (const face of sources) {
      const probability = lum(face.appearance.emissive) / power;
      const light = { face, probability, cumulative: cdf += probability };
      this.lights.push(light); this.byFace.set(faceKey(face.voxel, face.normal), light);
    }
    if (this.lights.length) this.lights[this.lights.length - 1].cumulative = 1;
    for (const face of faces) this.appearanceCache.set(`${face.materialId}|${face.voxel.join(',')}`, face.appearance);
  }
  appearance(hit: SurfaceHit): ResolvedMaterial {
    const key = `${hit.materialId}|${hit.voxel.join(',')}`;
    let value = this.appearanceCache.get(key);
    if (!value) {
      const def = this.scene.materialDefs.get(hit.materialId);
      if (!def) throw new Error(`缺少材质 #${hit.materialId}`);
      value = resolveMaterialAppearance(def, ...hit.voxel); this.appearanceCache.set(key, value);
    }
    return value;
  }
  pick(u: number): Light | undefined {
    if (!this.lights.length) return undefined;
    let a = 0, b = this.lights.length - 1;
    while (a < b) { const m = (a + b) >>> 1; if (u < this.lights[m].cumulative) b = m; else a = m + 1; }
    return this.lights[a];
  }
  /** Geometry-guided power sampling, with a nonzero power-mixture floor.
   * This changes variance, not energy: every light remains in the PDF support. */
  distribution(surface: SurfaceHit, normal: Vec3, transmission: number): LightDistribution {
    const orientation = dot(surface.normal, normal) >= 0 ? 1 : -1;
    const key = `${faceKey(surface.voxel, surface.normal)}|${orientation}`;
    const cached = this.distributionCache.get(key); if (cached) return cached;
    // The fixed face-center proposal is shared by its texels; actual positions
    // still determine the estimator, visibility and area-to-solid-angle PDF.
    const position = surface.voxel.map((v, i) => v + 0.5 + surface.normal[i] * 0.5) as Vec3;
    normal = scale(surface.normal, orientation);
    const projected = this.lights.map(light => {
      const f = light.face, center = add(add(f.p, scale(f.u, 0.5)), scale(f.v, 0.5));
      const d = add(center, scale(position, -1)), r2 = dot(d, d), wi = normalize(d);
      const receiver = transmission > 0 ? Math.abs(dot(normal, wi)) : Math.max(0, dot(normal, wi));
      return light.probability * receiver * Math.max(0, -dot(f.normal, wi)) / Math.max(0.25, r2);
    });
    const sum = projected.reduce((s, w) => s + w, 0);
    const weights = this.lights.map((light, i) => sum > 0 ? 0.05 * light.probability + 0.95 * projected[i] / sum : light.probability);
    const distribution = { weights, total: weights.reduce((s, w) => s + w, 0) };
    this.distributionCache.set(key, distribution); return distribution;
  }
  pdf(from: Vec3, hit: SurfaceHit): number {
    const source = this.byFace.get(faceKey(hit.voxel, hit.normal)); if (!source) return 0;
    const d = add(hit.position, scale(from, -1)), r2 = dot(d, d);
    const cosine = -dot(hit.normal, normalize(d));
    return cosine > 0 ? source.probability * r2 / cosine : 0; // all source faces have unit area
  }
}

function frameDirection(n: Vec3, x: number, y: number, z: number): Vec3 {
  const t = normalize(cross(Math.abs(n[2]) < 0.99 ? [0, 0, 1] : [0, 1, 0], n));
  const b = cross(n, t);
  return normalize(add(add(scale(t, x), scale(b, y)), scale(n, z)));
}
function cosine(n: Vec3, rng: () => number): Vec3 {
  const r = Math.sqrt(rng()), phi = 2 * PI * rng();
  return frameDirection(n, r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(Math.max(0, 1 - r * r)));
}
function fresnel(material: ResolvedMaterial, cosine: number): Vec3 {
  const f = Math.pow(1 - Math.max(0, cosine), 5);
  return material.baseColor.map(c => {
    const f0 = 0.04 * (1 - material.metallic) + c * material.metallic;
    return f0 + (1 - f0) * f;
  }) as Vec3;
}
function smithG1(c: number, alpha: number): number {
  return c <= 0 ? 0 : 2 * c / (c + Math.sqrt(alpha * alpha + (1 - alpha * alpha) * c * c));
}
function ggxD(c: number, alpha: number): number {
  const d = c * c * (alpha * alpha - 1) + 1;
  return c <= 0 ? 0 : alpha * alpha / (PI * d * d);
}
export interface Scattering { n: Vec3; geometric: Vec3; wo: Vec3; material: ResolvedMaterial; diffuseOnly: boolean }
function specProbability(s: Scattering): number {
  if (s.diffuseOnly) return 0;
  if (s.material.metallic >= 1) return 1;
  return Math.min(0.95, Math.max(0.05, lum(fresnel(s.material, dot(s.n, s.wo)))));
}
/** Lambert reflection + thin diffuse transmission + Cook-Torrance GGX.
 * First surface outputs only view-independent diffuse lighting; specular remains runtime PBR. */
export function evaluateBsdf(s: Scattering, wi: Vec3): { value: Vec3; pdf: number } {
  const no = dot(s.n, s.wo), ni = dot(s.n, wi), same = ni > 0;
  const geometricSame = dot(s.geometric, wi) > 0;
  if (no <= 0 || ni === 0 || same !== geometricSame) return { value: [0, 0, 0], pdf: 0 };
  const m = s.material, ps = specProbability(s), fraction = same ? 1 - m.subsurface : m.subsurface;
  const fo = fresnel(m, no), fi = fresnel(m, Math.abs(ni));
  const value = m.baseColor.map((c, channel) => c * (1 - m.metallic) * (1 - fo[channel]) * (1 - fi[channel]) * fraction / PI) as Vec3;
  let pdf = (1 - ps) * fraction * Math.abs(ni) / PI;
  if (same && !s.diffuseOnly) {
    const h = normalize(add(s.wo, wi)), nh = dot(s.n, h), oh = dot(s.wo, h);
    if (oh > 0) {
      const alpha = Math.max(0.001, m.roughness * m.roughness), d = ggxD(nh, alpha);
      const f = fresnel(m, oh), g = smithG1(no, alpha) * smithG1(ni, alpha);
      for (let i = 0; i < 3; i++) value[i] += f[i] * d * g / (4 * no * ni);
      pdf += ps * d * smithG1(no, alpha) / (4 * no);
    }
  }
  return { value, pdf };
}
/** Exported for independent quadrature / white-furnace regression checks. */
export function sampleBsdf(s: Scattering, rng: () => number): { wi: Vec3; value: Vec3; pdf: number } {
  let wi: Vec3;
  if (rng() < specProbability(s)) {
    // Isotropic GGX visible-normal sampling (Heitz): matched to the VNDF PDF.
    const alpha = Math.max(0.001, s.material.roughness ** 2);
    const tangent = normalize(cross(Math.abs(s.n[2]) < 0.99 ? [0, 0, 1] : [0, 1, 0], s.n));
    const bitangent = cross(s.n, tangent);
    const view = normalize([alpha * dot(s.wo, tangent), alpha * dot(s.wo, bitangent), dot(s.wo, s.n)]);
    const lensq = view[0] * view[0] + view[1] * view[1];
    const t1: Vec3 = lensq > 0 ? [-view[1] / Math.sqrt(lensq), view[0] / Math.sqrt(lensq), 0] : [1, 0, 0];
    const t2 = cross(view, t1), r = Math.sqrt(rng()), phi = 2 * PI * rng();
    const diskX = r * Math.cos(phi), blend = 0.5 * (1 + view[2]);
    const diskY = (1 - blend) * Math.sqrt(1 - diskX * diskX) + blend * r * Math.sin(phi);
    const nh = add(add(scale(t1, diskX), scale(t2, diskY)), scale(view, Math.sqrt(Math.max(0, 1 - diskX * diskX - diskY * diskY))));
    const localH = normalize([alpha * nh[0], alpha * nh[1], Math.max(0, nh[2])]);
    const h = add(add(scale(tangent, localH[0]), scale(bitangent, localH[1])), scale(s.n, localH[2]));
    wi = add(scale(s.wo, -1), scale(h, 2 * dot(s.wo, h)));
    // Invalid VNDF samples contribute zero; never resample or replace them.
    if (dot(wi, s.n) <= 0) return { wi, value: [0, 0, 0], pdf: 0 };
  } else wi = cosine(rng() < s.material.subsurface ? scale(s.n, -1) : s.n, rng);
  return { wi, ...evaluateBsdf(s, wi) };
}
const heuristic = (a: number, b: number): number => a * a / (a * a + b * b || 1);

export interface PathResult { direct: Vec3; indirect: Vec3; truncated: boolean }
export function sampleTransport(
  transport: TransportScene, surface: SurfaceHit, shadingNormal: Vec3,
  material: ResolvedMaterial, rng: () => number, maxDepth = 64,
): PathResult {
  const direct: Vec3 = [0, 0, 0], indirect: Vec3 = [0, 0, 0];
  let hit = surface, m = material, beta: Vec3 = [1, 1, 1], wo = shadingNormal, n = shadingNormal;
  let truncated = false;
  if (!transport.lights.length || m.metallic >= 1) return { direct, indirect, truncated };
  for (let depth = 0; depth < maxDepth; depth++) {
    const geometric = dot(hit.normal, wo) >= 0 ? hit.normal : scale(hit.normal, -1);
    if (depth) n = geometric;
    const scattering: Scattering = { n, geometric, wo, material: m, diffuseOnly: depth === 0 };
    const distribution = transport.distribution(hit, n, m.subsurface);
    const chosen = rng() * distribution.total;
    let lightIndex = 0, cumulative = 0;
    for (; lightIndex < transport.lights.length - 1; lightIndex++) {
      cumulative += distribution.weights[lightIndex]; if (chosen < cumulative) break;
    }
    const light = transport.lights[lightIndex];
    if (light) {
      const f = light.face, target = add(add(f.p, scale(f.u, rng())), scale(f.v, rng()));
      const delta = add(target, scale(hit.position, -1)), r2 = dot(delta, delta), wi = normalize(delta);
      const cosLight = -dot(f.normal, wi);
      if (cosLight > 0 && r2 > EPSILON * EPSILON) {
        const bsdf = evaluateBsdf(scattering, wi), lightPdf = distribution.weights[lightIndex] / distribution.total * r2 / cosLight;
        if (max(bsdf.value) > 0) {
          const origin = offsetPoint(hit.position, hit.normal, wi);
          const shadowDelta = add(target, scale(origin, -1)), distance = Math.hypot(...shadowDelta);
          if (!traceSurface(transport.scene, origin, normalize(shadowDelta), distance - EPSILON * 0.1)) {
            const weight = Math.abs(dot(n, wi)) * heuristic(lightPdf, bsdf.pdf) / lightPdf;
            const out = depth === 0 ? direct : indirect;
            for (let c = 0; c < 3; c++) out[c] += beta[c] * bsdf.value[c] * f.appearance.emissive[c] * weight;
          }
        }
      }
    }
    const sampled = sampleBsdf(scattering, rng);
    if (!(sampled.pdf > 0) || max(sampled.value) <= 0) break;
    beta = mul(beta, scale(sampled.value, Math.abs(dot(n, sampled.wi)) / sampled.pdf));
    const origin = offsetPoint(hit.position, hit.normal, sampled.wi);
    const next = traceSurface(transport.scene, origin, sampled.wi);
    if (!next) break;
    const nextMaterial = transport.appearance(next);
    if (dot(next.normal, sampled.wi) < 0) {
      const emitter = transport.byFace.get(faceKey(next.voxel, next.normal));
      const emitterIndex = emitter ? transport.lights.indexOf(emitter) : -1;
      const powerPdf = transport.pdf(hit.position, next);
      const lightPdf = emitter && emitterIndex >= 0 ? powerPdf * distribution.weights[emitterIndex] / distribution.total / emitter.probability : 0;
      const weight = heuristic(sampled.pdf, lightPdf);
      const out = depth === 0 ? direct : indirect;
      for (let c = 0; c < 3; c++) out[c] += beta[c] * nextMaterial.emissive[c] * weight;
    }
    if (depth + 1 >= maxDepth) { truncated = max(beta) > 0; break; }
    if (depth >= 2) {
      const survival = Math.min(0.95, Math.max(0.05, max(beta)));
      if (rng() >= survival) break;
      beta = scale(beta, 1 / survival);
    }
    hit = next; m = nextMaterial; wo = scale(sampled.wi, -1);
  }
  if (![...direct, ...indirect].every(Number.isFinite)) throw new Error('光传输产生非有限值');
  return { direct, indirect, truncated };
}
