import type { RtCamera, RtScene } from './core';

/**
 * Minimal WebGPU compute path tracer. It shares the CPU tracer's scene layout
 * (packed u8 voxels, material table, 8^3 brick occupancy) and progressively
 * accumulates one sample per frame into a storage buffer. A tiny full-screen
 * render pass tone-maps the buffer to the overlay canvas.
 *
 * WebGPU types are intentionally kept behind `any`: TypeScript's DOM lib does
 * not ship the WebGPU definitions, and this module must also compile for the
 * CPU fallback path.
 */

const COMPUTE_SHADER = /* wgsl */ `
struct SceneData {
  origin: vec4f,
  size: vec4f,
  dims: vec4u,
  brickDims: vec4u,
};

struct CameraData {
  origin: vec4f,
  right: vec4f,
  up: vec4f,
  forward: vec4f,
  params: vec4f,
  params2: vec4f,
};

struct BoxHit {
  hit: bool,
  tmin: f32,
  tmax: f32,
};

struct Hit {
  hit: bool,
  t: f32,
  normal: vec3f,
  material: u32,
  cell: vec3i,
};

struct SurfaceMaterial {
  albedo: vec3f,
  metallic: f32,
  roughness: f32,
  emissive: vec3f,
  subsurface: f32,
};

@group(0) @binding(0) var<uniform> scene: SceneData;
@group(0) @binding(1) var<uniform> camera: CameraData;
@group(0) @binding(2) var<storage, read> voxels: array<u32>;
@group(0) @binding(3) var<storage, read> materials: array<f32>;
@group(0) @binding(4) var<storage, read> bricks: array<u32>;
@group(0) @binding(5) var<storage, read_write> accum: array<vec4f>;

const SUN_DIR = normalize(vec3f(0.46, 0.82, 0.34));
const SUN_COLOR = vec3f(1.0, 0.92, 0.78);
const SKY_HORIZON = vec3f(0.035, 0.045, 0.06);
const SKY_ZENITH = vec3f(0.06, 0.10, 0.17);

fn hash32(value: u32) -> u32 {
  var h = value;
  h = h ^ (h >> 16u);
  h = h * 0x7feb352du;
  h = h ^ (h >> 15u);
  h = h * 0x846ca68bu;
  h = h ^ (h >> 16u);
  return h;
}

fn rnd(state: ptr<function, u32>) -> f32 {
  *state = *state * 1664525u + 1013904223u;
  return f32(*state) / 4294967296.0;
}

fn voxelAt(worldCell: vec3i) -> u32 {
  let origin = vec3i(i32(scene.origin.x), i32(scene.origin.y), i32(scene.origin.z));
  let p = worldCell - origin;
  if (p.x < 0 || p.y < 0 || p.z < 0) { return 0u; }
  let dx = i32(scene.dims.x);
  let dy = i32(scene.dims.y);
  let dz = i32(scene.dims.z);
  if (p.x >= dx || p.y >= dy || p.z >= dz) { return 0u; }
  let idx = u32(p.x) + scene.dims.x * (u32(p.y) + scene.dims.y * u32(p.z));
  let word = voxels[idx >> 2u];
  return (word >> ((idx & 3u) * 8u)) & 255u;
}

fn brickSolid(b: vec3i) -> bool {
  if (b.x < 0 || b.y < 0 || b.z < 0) { return false; }
  if (b.x >= i32(scene.brickDims.x) || b.y >= i32(scene.brickDims.y) || b.z >= i32(scene.brickDims.z)) {
    return false;
  }
  let idx = u32(b.x) + scene.brickDims.x * (u32(b.y) + scene.brickDims.y * u32(b.z));
  return bricks[idx] != 0u;
}

fn intersectBox(ro: vec3f, rd: vec3f, bmin: vec3f, bmax: vec3f) -> BoxHit {
  var tmin = 0.0;
  var tmax = 1e30;
  for (var axis = 0u; axis < 3u; axis = axis + 1u) {
    let o = ro[axis];
    let d = rd[axis];
    let lo = bmin[axis];
    let hi = bmax[axis];
    if (abs(d) < 1e-9) {
      if (o < lo || o > hi) { return BoxHit(false, 0.0, 0.0); }
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      tmin = max(tmin, min(t1, t2));
      tmax = min(tmax, max(t1, t2));
      if (tmin > tmax) { return BoxHit(false, 0.0, 0.0); }
    }
  }
  return BoxHit(tmin <= tmax, tmin, tmax);
}

fn boxExit(ro: vec3f, rd: vec3f, bmin: vec3f, bmax: vec3f, tStart: f32) -> f32 {
  var exitT = 1e30;
  for (var axis = 0u; axis < 3u; axis = axis + 1u) {
    let d = rd[axis];
    if (abs(d) < 1e-9) { continue; }
    let plane = select(bmin[axis], bmax[axis], d > 0.0);
    let candidate = (plane - ro[axis]) / d;
    if (candidate > tStart && candidate < exitT) { exitT = candidate; }
  }
  return exitT;
}

fn trace(ro: vec3f, rd: vec3f) -> Hit {
  let bmin = scene.origin.xyz;
  let bmax = scene.origin.xyz + scene.size.xyz;
  let box = intersectBox(ro, rd, bmin, bmax);
  if (!box.hit) { return Hit(false, 0.0, vec3f(0.0), 0u, vec3i(0)); }

  var t = max(box.tmin, 0.0) + 1e-4;
  let endT = box.tmax;
  for (var guard = 0u; guard < 4096u; guard = guard + 1u) {
    if (t > endT) { break; }
    let p = ro + rd * t;
    let cell = vec3i(floor(p));
    let brick = vec3i(floor((p - bmin) / 8.0));
    if (!brickSolid(brick)) {
      let brickMin = bmin + vec3f(brick) * 8.0;
      let exitT = boxExit(ro, rd, brickMin, brickMin + vec3f(8.0), t);
      if (exitT <= t || exitT > endT) { break; }
      t = exitT + 1e-4;
      continue;
    }

    let material = voxelAt(cell);
    if (material != 0u) {
      let local = p - vec3f(cell);
      let dx = min(local.x, 1.0 - local.x);
      let dy = min(local.y, 1.0 - local.y);
      let dz = min(local.z, 1.0 - local.z);
      var normal = vec3f(0.0, 1.0, 0.0);
      if (dx <= dy && dx <= dz) {
        normal = vec3f(select(1.0, -1.0, rd.x > 0.0), 0.0, 0.0);
      } else if (dy <= dz) {
        normal = vec3f(0.0, select(1.0, -1.0, rd.y > 0.0), 0.0);
      } else {
        normal = vec3f(0.0, 0.0, select(1.0, -1.0, rd.z > 0.0));
      }
      return Hit(true, t, normal, material, cell);
    }

    let nextT = boxExit(ro, rd, vec3f(cell), vec3f(cell) + vec3f(1.0), t);
    if (nextT <= t || nextT > endT) { break; }
    t = nextT + 1e-4;
  }
  return Hit(false, 0.0, vec3f(0.0), 0u, vec3i(0));
}

fn skyColor(dir: vec3f) -> vec3f {
  let t = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  let base = mix(SKY_HORIZON, SKY_ZENITH, t);
  let sun = max(dot(dir, SUN_DIR), 0.0);
  let glow = pow(sun, 64.0) * 0.45 + pow(sun, 8.0) * 0.01;
  return base + SUN_COLOR * glow;
}

fn cosineHemisphere(n: vec3f, state: ptr<function, u32>) -> vec3f {
  let r1 = rnd(state);
  let r2 = rnd(state);
  let radius = sqrt(r1);
  let phi = 6.28318530718 * r2;
  let localX = radius * cos(phi);
  let localY = radius * sin(phi);
  let localZ = sqrt(max(0.0, 1.0 - r1));
  var tangent = cross(n, vec3f(0.0, 1.0, 0.0));
  if (length(tangent) < 0.01) { tangent = cross(n, vec3f(1.0, 0.0, 0.0)); }
  tangent = normalize(tangent);
  let bitangent = normalize(cross(n, tangent));
  return normalize(tangent * localX + bitangent * localY + n * localZ);
}

fn materialAt(m: u32, channel: u32) -> f32 {
  return materials[(m - 1u) * 24u + channel];
}

fn hashUnit(cell: vec3i, material: u32, salt: u32) -> f32 {
  var h = (u32(cell.x) * 73856093u) ^ (u32(cell.y) * 19349663u) ^ (u32(cell.z) * 83492791u);
  h = h ^ (material * 2654435761u) ^ ((salt + 1u) * 2246822519u);
  h = h ^ (h >> 16u);
  h = h * 0x7feb352du;
  h = h ^ (h >> 15u);
  h = h * 0x846ca68bu;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967296.0;
}

fn wrapDiffuse(subsurface: f32, ndotl: f32) -> f32 {
  if (subsurface <= 0.0) { return max(0.0, ndotl); }
  let wrapped = (ndotl + subsurface) / (1.0 + subsurface);
  return max(0.0, wrapped) * 0.7 + max(0.0, ndotl) * 0.3;
}

fn srgbToLinearChannel(value: f32) -> f32 {
  if (value <= 0.04045) { return value / 12.92; }
  return pow((value + 0.055) / 1.055, 2.4);
}

fn srgbToLinearRgb(value: vec3f) -> vec3f {
  return vec3f(
    srgbToLinearChannel(value.r),
    srgbToLinearChannel(value.g),
    srgbToLinearChannel(value.b),
  );
}

fn rgbToHsl(rgb: vec3f) -> vec3f {
  let high = max(rgb.r, max(rgb.g, rgb.b));
  let low = min(rgb.r, min(rgb.g, rgb.b));
  let delta = high - low;
  let lightness = (high + low) * 0.5;
  if (delta <= 1e-8) { return vec3f(0.0, 0.0, lightness); }
  let saturation = delta / (1.0 - abs(2.0 * lightness - 1.0));
  var hue = 0.0;
  if (high == rgb.r) {
    hue = ((rgb.g - rgb.b) / delta) % 6.0;
  } else if (high == rgb.g) {
    hue = (rgb.b - rgb.r) / delta + 2.0;
  } else {
    hue = (rgb.r - rgb.g) / delta + 4.0;
  }
  return vec3f(fract(hue / 6.0), saturation, lightness);
}

fn hslToRgb(hsl: vec3f) -> vec3f {
  let chroma = (1.0 - abs(2.0 * hsl.z - 1.0)) * hsl.y;
  let section = fract(hsl.x) * 6.0;
  let secondary = chroma * (1.0 - abs((section % 2.0) - 1.0));
  var rgb = vec3f(0.0);
  if (section < 1.0) { rgb = vec3f(chroma, secondary, 0.0); }
  else if (section < 2.0) { rgb = vec3f(secondary, chroma, 0.0); }
  else if (section < 3.0) { rgb = vec3f(0.0, chroma, secondary); }
  else if (section < 4.0) { rgb = vec3f(0.0, secondary, chroma); }
  else if (section < 5.0) { rgb = vec3f(secondary, 0.0, chroma); }
  else { rgb = vec3f(chroma, 0.0, secondary); }
  return rgb + vec3f(hsl.z - chroma * 0.5);
}

fn resolveSurfaceMaterial(m: u32, cell: vec3i) -> SurfaceMaterial {
  let baseSrgb = vec3f(materialAt(m, 16u), materialAt(m, 17u), materialAt(m, 18u));
  var hsl = rgbToHsl(baseSrgb);
  let hueAmount = materialAt(m, 9u);
  let saturationAmount = materialAt(m, 10u);
  let valueAmount = materialAt(m, 11u);
  if (hueAmount > 0.0) {
    let target = hashUnit(cell, m, 0u);
    let delta = ((target - hsl.x + 1.5) % 1.0) - 0.5;
    hsl.x = fract(hsl.x + delta * hueAmount);
  }
  if (saturationAmount > 0.0) {
    hsl.y = mix(hsl.y, hashUnit(cell, m, 1u), saturationAmount);
  }
  if (valueAmount > 0.0) {
    hsl.z = mix(hsl.z, hashUnit(cell, m, 2u), valueAmount);
  }
  let variedSrgb = hslToRgb(hsl);
  let albedo = srgbToLinearRgb(variedSrgb);
  let metallic = mix(materialAt(m, 3u), hashUnit(cell, m, 3u), materialAt(m, 12u));
  let roughness = mix(materialAt(m, 4u), hashUnit(cell, m, 4u), materialAt(m, 13u));

  var emissionSrgb = vec3f(materialAt(m, 19u), materialAt(m, 20u), materialAt(m, 21u));
  var emissionIntensity = materialAt(m, 8u);
  let emissionAmount = materialAt(m, 14u);
  if (emissionAmount > 0.0) {
    if (dot(emissionSrgb, vec3f(1.0)) <= 1e-6) { emissionSrgb = variedSrgb; }
    let randomIntensity = hashUnit(cell, m, 5u) * max(1.5, materialAt(m, 8u));
    emissionIntensity = mix(materialAt(m, 8u), randomIntensity, emissionAmount);
  }
  var subsurface = materialAt(m, 22u);
  let subsurfaceAmount = materialAt(m, 15u);
  if (subsurfaceAmount > 0.0) {
    subsurface = mix(subsurface, hashUnit(cell, m, 6u), subsurfaceAmount);
  }
  return SurfaceMaterial(
    albedo,
    metallic,
    roughness,
    srgbToLinearRgb(emissionSrgb) * emissionIntensity,
    clamp(subsurface, 0.0, 1.0),
  );
}

fn radiance(ro: vec3f, rd: vec3f, state: ptr<function, u32>) -> vec3f {
  var throughput = vec3f(1.0);
  var result = vec3f(0.0);
  var origin = ro;
  var direction = rd;
  let maxBounces = u32(max(1.0, camera.params2.y));

  for (var bounce = 0u; bounce < maxBounces; bounce = bounce + 1u) {
    let hit = trace(origin, direction);
    if (!hit.hit) {
      result = result + throughput * skyColor(direction);
      break;
    }

    let m = hit.material;
    let surface = resolveSurfaceMaterial(m, hit.cell);
    let albedo = surface.albedo;
    let metallic = surface.metallic;
    let roughness = max(0.08, surface.roughness);
    result = result + throughput * surface.emissive;

    let n = hit.normal;
    let p = origin + direction * hit.t + n * 1e-3;
    let shadow = trace(p, SUN_DIR);
    let sunVisibility = select(1.0, 0.0, shadow.hit);
    // Subsurface scatters light past the terminator (wrapped diffuse).
    let ndl = wrapDiffuse(surface.subsurface, dot(n, SUN_DIR));
    let diffuse = albedo * (1.0 - metallic);
    result = result + throughput * diffuse * SUN_COLOR * ndl * 1.2 * sunVisibility;
    result = result + throughput * diffuse * skyColor(n) * 0.35 * (1.0 + surface.subsurface * 0.5);

    let cosTheta = clamp(dot(-direction, n), 0.0, 1.0);
    let f0 = mix(vec3f(0.04), albedo, metallic);
    let fresnel = f0 + (vec3f(1.0) - f0) * pow(1.0 - cosTheta, 5.0);
    let specProbability = clamp(max(fresnel.r, max(fresnel.g, fresnel.b)), 0.06, 0.94);

    if (rnd(state) < specProbability) {
      let reflected = reflect(direction, n);
      let jitter = vec3f(rnd(state) * 2.0 - 1.0, rnd(state) * 2.0 - 1.0, rnd(state) * 2.0 - 1.0);
      direction = normalize(reflected + jitter * roughness * 0.9);
      if (dot(direction, n) <= 0.0) { direction = n; }
      throughput = throughput * fresnel / specProbability;
    } else {
      direction = cosineHemisphere(n, state);
      throughput = throughput * diffuse * (vec3f(1.0) - fresnel) / (1.0 - specProbability);
    }
    origin = p;

    if (bounce >= 1u) {
      let survival = clamp((throughput.r + throughput.g + throughput.b) / 3.0, 0.12, 0.95);
      if (rnd(state) > survival) { break; }
      throughput = throughput / survival;
    }
    throughput = min(throughput, vec3f(12.0));
  }
  return result;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let width = u32(camera.params.z);
  let height = u32(camera.params.w);
  if (id.x >= width || id.y >= height) { return; }

  let sampleIndex = u32(camera.params2.x);
  let pixel = id.y * width + id.x;
  var state = hash32(pixel + sampleIndex * 9781u + 17u);
  let jitter = vec2f(rnd(&state), rnd(&state));
  let uv = vec2f((f32(id.x) + jitter.x) / f32(width), (f32(id.y) + jitter.y) / f32(height));
  let tanHalfFov = tan(camera.params.x * 0.5);
  let aspect = camera.params.y;
  let direction = normalize(
    camera.forward.xyz +
    camera.right.xyz * ((uv.x * 2.0 - 1.0) * tanHalfFov * aspect) +
    camera.up.xyz * ((1.0 - uv.y * 2.0) * tanHalfFov)
  );
  let color = radiance(camera.origin.xyz, direction, &state);
  accum[pixel] = accum[pixel] + vec4f(color, 1.0);
}
`;

const RENDER_SHADER = /* wgsl */ `
struct CameraData {
  origin: vec4f,
  right: vec4f,
  up: vec4f,
  forward: vec4f,
  params: vec4f,
  params2: vec4f,
};

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};

@group(0) @binding(0) var<storage, read> accum: array<vec4f>;
@group(0) @binding(1) var<uniform> camera: CameraData;

@vertex
fn vs(@builtin(vertex_index) index: u32) -> VSOut {
  let positions = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let p = positions[index];
  var out: VSOut;
  out.position = vec4f(p, 0.0, 1.0);
  out.uv = vec2f((p.x + 1.0) * 0.5, 1.0 - (p.y + 1.0) * 0.5);
  return out;
}

fn aces(value: vec3f) -> vec3f {
  let x = max(value, vec3f(0.0)) * 0.9;
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let width = u32(camera.params.z);
  let height = u32(camera.params.w);
  let x = min(u32(in.uv.x * f32(width)), width - 1u);
  let y = min(u32(in.uv.y * f32(height)), height - 1u);
  let samples = max(camera.params2.x + 1.0, 1.0);
  let color = accum[y * width + x].rgb / samples;
  let mapped = aces(color);
  let srgb = pow(mapped, vec3f(1.0 / 2.2));
  return vec4f(srgb, 1.0);
}
`;

export class GpuRaytracer {
  private device: any;
  private context: any;
  private format: string;
  private computePipeline: any;
  private renderPipeline: any;
  private computeBindGroup: any = null;
  private renderBindGroup: any = null;
  private sceneBuffer: any = null;
  private cameraBuffer: any = null;
  private voxelBuffer: any = null;
  private materialBuffer: any = null;
  private brickBuffer: any = null;
  private accumBuffer: any = null;
  private zeros: Uint8Array = new Uint8Array(0);
  private width = 1;
  private height = 1;
  private disposed = false;
  private onLost?: (reason: string) => void;

  private constructor(device: any, context: any, format: string, onLost?: (reason: string) => void) {
    this.device = device;
    this.context = context;
    this.format = format;
    this.onLost = onLost;
    const computeModule = device.createShaderModule({ code: COMPUTE_SHADER, label: 'voxel-pathtrace' });
    const renderModule = device.createShaderModule({ code: RENDER_SHADER, label: 'voxel-present' });
    void this.validateShader(device, computeModule, '路径追踪 shader');
    void this.validateShader(device, renderModule, '显示 shader');
    this.computePipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: computeModule, entryPoint: 'main' },
      label: 'voxel-pathtrace-pipeline',
    });
    this.renderPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: renderModule, entryPoint: 'vs' },
      fragment: {
        module: renderModule,
        entryPoint: 'fs',
        targets: [{ format }],
      },
      primitive: { topology: 'triangle-list' },
      label: 'voxel-present-pipeline',
    });
    this.cameraBuffer = device.createBuffer({
      size: 96,
      usage: (globalThis as any).GPUBufferUsage.UNIFORM | (globalThis as any).GPUBufferUsage.COPY_DST,
    });
    void device.lost.then((info: { reason?: string; message?: string }) => {
      if (this.disposed) return;
      this.onLost?.(info.message || info.reason || 'WebGPU 设备丢失');
    });
  }

  private async validateShader(device: any, module: any, label: string): Promise<void> {
    if (typeof module.getCompilationInfo !== 'function') return;
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((message: { type: string }) => message.type === 'error');
    if (errors.length === 0) return;
    const detail = errors.map((message: { message: string; lineNum: number; linePos: number }) =>
      `${label} ${message.lineNum}:${message.linePos} ${message.message}`).join('\n');
    throw new Error(detail);
  }

  static async create(
    canvas: HTMLCanvasElement,
    onLost?: (reason: string) => void,
  ): Promise<GpuRaytracer | null> {
    const gpu = (navigator as unknown as { gpu?: any }).gpu;
    if (!gpu) return null;
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' })
      ?? await gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    if (!device) return null;
    const context = canvas.getContext('webgpu') as any;
    if (!context) {
      device.destroy();
      return null;
    }
    const format = gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    device.pushErrorScope('validation');
    const raytracer = new GpuRaytracer(device, context, format, onLost);
    const validationError = await device.popErrorScope();
    if (validationError) {
      raytracer.dispose();
      throw new Error(validationError.message);
    }
    return raytracer;
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (w === this.width && h === this.height && this.accumBuffer) return;
    this.width = w;
    this.height = h;
    this.accumBuffer?.destroy();
    const byteLength = w * h * 16;
    this.accumBuffer = this.device.createBuffer({
      size: byteLength,
      usage: (globalThis as any).GPUBufferUsage.STORAGE | (globalThis as any).GPUBufferUsage.COPY_DST,
    });
    this.zeros = new Uint8Array(byteLength);
    this.buildBindGroups();
  }

  setScene(scene: RtScene | null): void {
    if (!scene) {
      this.voxelBuffer?.destroy();
      this.materialBuffer?.destroy();
      this.brickBuffer?.destroy();
      this.voxelBuffer = null;
      this.materialBuffer = null;
      this.brickBuffer = null;
      this.computeBindGroup = null;
      this.renderBindGroup = null;
      return;
    }
    const bytes = scene.voxels.length;
    const words = new Uint32Array(Math.ceil(bytes / 4));
    for (let i = 0; i < bytes; i++) {
      words[i >> 2] |= scene.voxels[i] << ((i & 3) * 8);
    }
    const bricks = new Uint32Array(scene.bricks.bricks.length);
    for (let i = 0; i < bricks.length; i++) bricks[i] = scene.bricks.bricks[i];

    const maxStorage = this.device.limits.maxStorageBufferBindingSize;
    if (words.byteLength > maxStorage || scene.materials.byteLength > maxStorage) {
      throw new Error('场景超过 WebGPU 存储缓冲上限');
    }

    this.sceneBuffer?.destroy();
    this.voxelBuffer?.destroy();
    this.materialBuffer?.destroy();
    this.brickBuffer?.destroy();

    this.sceneBuffer = this.device.createBuffer({
      size: 64,
      usage: (globalThis as any).GPUBufferUsage.UNIFORM | (globalThis as any).GPUBufferUsage.COPY_DST,
    });
    this.voxelBuffer = this.createStorage(words);
    this.materialBuffer = this.createStorage(scene.materials);
    this.brickBuffer = this.createStorage(bricks);

    const sceneBytes = new ArrayBuffer(64);
    const floats = new Float32Array(sceneBytes);
    const uints = new Uint32Array(sceneBytes);
    floats[0] = scene.origin[0];
    floats[1] = scene.origin[1];
    floats[2] = scene.origin[2];
    floats[4] = scene.size[0];
    floats[5] = scene.size[1];
    floats[6] = scene.size[2];
    uints[8] = scene.size[0];
    uints[9] = scene.size[1];
    uints[10] = scene.size[2];
    uints[12] = scene.bricks.dims[0];
    uints[13] = scene.bricks.dims[1];
    uints[14] = scene.bricks.dims[2];
    this.device.queue.writeBuffer(this.sceneBuffer, 0, sceneBytes);
    this.buildBindGroups();
  }

  reset(): void {
    if (!this.accumBuffer) return;
    this.device.queue.writeBuffer(this.accumBuffer, 0, this.zeros);
  }

  renderSample(camera: RtCamera, sampleIndex: number): void {
    if (!this.accumBuffer || !this.computeBindGroup || !this.renderBindGroup) return;
    const cameraData = new Float32Array(24);
    cameraData.set(camera.origin, 0);
    cameraData.set(camera.right, 4);
    cameraData.set(camera.up, 8);
    cameraData.set(camera.forward, 12);
    cameraData.set([camera.fovY, camera.aspect, this.width, this.height], 16);
    cameraData.set([sampleIndex, 6, 0, 0], 20);
    this.device.queue.writeBuffer(this.cameraBuffer, 0, cameraData);

    const encoder = this.device.createCommandEncoder();
    const compute = encoder.beginComputePass();
    compute.setPipeline(this.computePipeline);
    compute.setBindGroup(0, this.computeBindGroup);
    compute.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8), 1);
    compute.end();

    const view = this.context.getCurrentTexture().createView();
    const render = encoder.beginRenderPass({
      colorAttachments: [{
        view,
        clearValue: { r: 0.015, g: 0.02, b: 0.025, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    render.setPipeline(this.renderPipeline);
    render.setBindGroup(0, this.renderBindGroup);
    render.draw(3);
    render.end();
    this.device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    this.disposed = true;
    this.sceneBuffer?.destroy();
    this.cameraBuffer?.destroy();
    this.voxelBuffer?.destroy();
    this.materialBuffer?.destroy();
    this.brickBuffer?.destroy();
    this.accumBuffer?.destroy();
    this.device.destroy();
  }

  private createStorage(data: Float32Array | Uint32Array): any {
    const buffer = this.device.createBuffer({
      size: Math.max(4, data.byteLength),
      usage: (globalThis as any).GPUBufferUsage.STORAGE | (globalThis as any).GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }

  private buildBindGroups(): void {
    if (!this.sceneBuffer || !this.voxelBuffer || !this.materialBuffer || !this.brickBuffer || !this.accumBuffer) {
      return;
    }
    this.computeBindGroup = this.device.createBindGroup({
      layout: this.computePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.sceneBuffer } },
        { binding: 1, resource: { buffer: this.cameraBuffer } },
        { binding: 2, resource: { buffer: this.voxelBuffer } },
        { binding: 3, resource: { buffer: this.materialBuffer } },
        { binding: 4, resource: { buffer: this.brickBuffer } },
        { binding: 5, resource: { buffer: this.accumBuffer } },
      ],
    });
    this.renderBindGroup = this.device.createBindGroup({
      layout: this.renderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.accumBuffer } },
        { binding: 1, resource: { buffer: this.cameraBuffer } },
      ],
    });
  }
}
