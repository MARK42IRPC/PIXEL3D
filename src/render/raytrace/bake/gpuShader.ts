/** Accurate export transport. Keep BSDF/PDF/MIS in sync with transport.ts.
 * No preview sunlight, ambient fill, tone mapping, throughput cap or denoising. */
export const BAKE_SHADER = /* wgsl */ `
struct Parameters {
  dims: vec4u,         // xyz dimensions, w surface lookup mask
  counts: vec4u,       // faces, lights, texels/face edge, max path depth
  samples: vec4u,      // minimum, maximum, reserved, reserved
  dispatchInfo: vec4u, // active texels, tile start, local alias distributions, reserved
  quality: vec4f,      // absolute error, relative error, bevel ratio, reserved
};
struct Face {
  p: vec4f,
  u: vec4f,           // w roughness
  v: vec4f,           // w metallic
  n: vec4f,           // w subsurface
  base: vec4f,        // w light index as u32 bits, 0xffffffff if not emissive
  emission: vec4f,
  voxel: vec4u,       // local cell xyz; w world-coordinate seed
  bevel: vec4f,       // u-min, u-max, v-min, v-max signed bevel coefficients
};
struct Alias { threshold: f32, other: u32, pdf: f32, unused: u32 };
struct State { direct: vec4f, indirect: vec4f, mean: vec4f, m2: vec4f, status: vec4u };
struct Hit { position: vec3f, normal: vec3f, face: u32, t: f32, kind: u32 };
struct Scattering { n: vec3f, geometric: vec3f, wo: vec3f, face: u32, diffuseOnly: bool };
struct Bsdf { value: vec3f, pdf: f32 };
struct BsdfSample { wi: vec3f, value: vec3f, pdf: f32 };
struct Path { direct: vec3f, indirect: vec3f, truncated: u32, invalid: u32 };

@group(0) @binding(0) var<uniform> cfg: Parameters;
@group(0) @binding(1) var<storage, read> voxels: array<u32>;
@group(0) @binding(2) var<storage, read> faces: array<Face>;
@group(0) @binding(3) var<storage, read> surfaceLookup: array<vec2u>;
@group(0) @binding(4) var<storage, read> lightIds: array<u32>;
@group(0) @binding(5) var<storage, read> aliases: array<Alias>;
@group(0) @binding(6) var<storage, read> activeTexels: array<u32>;
@group(0) @binding(7) var<storage, read_write> states: array<State>;

const PI = 3.141592653589793;
const HUGE = 1e30;
const NONE = 0xffffffffu;
fn max3(v: vec3f) -> f32 { return max(v.x, max(v.y, v.z)); }
fn luminance(v: vec3f) -> f32 { return dot(v, vec3f(0.2126, 0.7152, 0.0722)); }
fn safeNormalize(v: vec3f) -> vec3f { return v * inverseSqrt(max(1e-30, dot(v, v))); }
fn rnd(state: ptr<function, u32>) -> f32 {
  var x = *state; x = x ^ (x << 13u); x = x ^ (x >> 17u); x = x ^ (x << 5u); *state = x;
  // f32 conversion of 0xffffffff / 2^32 can round to 1. Keep the range half-open.
  return f32(x >> 8u) / 16777216.0;
}
fn rngSeed(seed: u32) -> u32 { return select(seed, 0x9e3779b9u, seed == 0u); }
fn radical(index: u32, base: u32) -> f32 {
  var n = index; var value = 0.0; var factor = 1.0 / f32(base);
  while n > 0u { value += f32(n % base) * factor; n /= base; factor /= f32(base); }
  return value;
}
fn finite(v: vec3f) -> bool { return all((bitcast<vec3u>(v) & vec3u(0x7f800000u)) != vec3u(0x7f800000u)); }
fn voxelAt(cell: vec3i) -> u32 {
  if any(cell < vec3i(0)) || any(cell >= vec3i(cfg.dims.xyz)) { return 0u; }
  let c = vec3u(cell); let i = c.x + cfg.dims.x * (c.y + cfg.dims.y * c.z);
  return (voxels[i >> 2u] >> ((i & 3u) * 8u)) & 255u;
}
fn faceKey(cell: vec3i, n: vec3f) -> u32 {
  var axis = 2u; if n.x != 0.0 { axis = 0u; } else if n.y != 0.0 { axis = 1u; }
  let c = vec3u(cell); let linear = c.x + cfg.dims.x * (c.y + cfg.dims.y * c.z);
  return linear * 6u + axis * 2u + select(0u, 1u, n[axis] > 0.0) + 1u;
}
fn findFace(cell: vec3i, n: vec3f) -> u32 {
  let key = faceKey(cell, n);
  var slot = ((key ^ (key >> 16u)) * 0x7feb352du) & cfg.dims.w;
  for (var i = 0u; i <= cfg.dims.w; i++) {
    let entry = surfaceLookup[slot]; if entry.x == key { return entry.y; } if entry.x == 0u { break; }
    slot = (slot + 1u) & cfg.dims.w;
  }
  return NONE;
}
fn epsilon(p: vec3f) -> f32 { return max(1e-5, max3(abs(p)) * 2e-7); }
fn offsetPoint(p: vec3f, n: vec3f, wi: vec3f) -> vec3f {
  return p + n * select(-epsilon(p), epsilon(p), dot(n, wi) >= 0.0);
}
fn miss() -> Hit { return Hit(vec3f(0.0), vec3f(0.0), NONE, 0.0, 0u); }

// Exposed boundary DDA: matches entry/exit topology; solid-to-solid is not a surface.
fn trace(ro: vec3f, rd: vec3f, maxDistance: f32) -> Hit {
  var near = -HUGE; var far = maxDistance; var nearAxis = 0u;
  for (var axis = 0u; axis < 3u; axis++) {
    let d = rd[axis]; let hi = f32(cfg.dims[axis]);
    if d == 0.0 { if ro[axis] < 0.0 || ro[axis] >= hi { return miss(); } }
    else {
      let a = -ro[axis] / d; let b = (hi - ro[axis]) / d;
      if min(a, b) > near { near = min(a, b); nearAxis = axis; }
      far = min(far, max(a, b));
    }
  }
  if far < 0.0 || near > far { return miss(); }
  let start = max(0.0, near);
  var cell = vec3i(floor(ro + rd * start));
  // Exact boundary entry, avoiding a distance-dependent inward step.
  if near > 0.0 { cell[nearAxis] = select(i32(cfg.dims[nearAxis]) - 1, 0, rd[nearAxis] > 0.0); }
  var material = voxelAt(cell);
  if near > 0.0 && material != 0u {
    var n = vec3f(0.0); n[nearAxis] = select(1.0, -1.0, rd[nearAxis] > 0.0);
    let face = findFace(cell, n);
    return Hit(ro + rd * near, n, select(face, faceKey(cell, n), face == NONE), near, select(1u, 2u, face == NONE));
  }
  let step = vec3i(sign(rd)); var delta = vec3f(HUGE); var next = vec3f(HUGE);
  for (var axis = 0u; axis < 3u; axis++) {
    if rd[axis] != 0.0 {
      delta[axis] = abs(1.0 / rd[axis]);
      next[axis] = (f32(cell[axis] + select(0, 1, rd[axis] > 0.0)) - ro[axis]) / rd[axis];
    }
  }
  let bound = cfg.dims.x + cfg.dims.y + cfg.dims.z + 6u;
  for (var guard = 0u; guard < bound; guard++) {
    let t = min(next.x, min(next.y, next.z)); if t > far || t >= HUGE { return miss(); }
    var axis = 0u; var solid = cell; var n = vec3f(0.0); var intermediate = material;
    // At an exactly tied edge/corner, the first crossed axis may point to an
    // INTERNAL face of the old voxel. Resolve a real exposed boundary while
    // crossing the tied planes; only the aggregate occupancy change is a hit.
    // This also skips zero-width solid cells when both endpoints are empty.
    for (var a = 0u; a < 3u; a++) {
      if next[a] == t {
        let previous = cell; cell[a] += step[a]; next[a] += delta[a];
        let crossed = voxelAt(cell);
        if (intermediate != 0u) != (crossed != 0u) {
          axis = a; solid = select(cell, previous, intermediate != 0u);
          n = vec3f(0.0); n[a] = f32(select(-step[a], step[a], intermediate != 0u));
        }
        intermediate = crossed;
      }
    }
    let after = voxelAt(cell);
    if (material != 0u) != (after != 0u) {
      let face = findFace(solid, n);
      var position = ro + rd * t; position[axis] = f32(solid[axis]) + select(0.0, 1.0, n[axis] > 0.0);
      return Hit(position, n, select(face, faceKey(solid, n), face == NONE), t, select(1u, 2u, face == NONE));
    }
    material = after;
  }
  return Hit(vec3f(0.0), vec3f(0.0), NONE, 0.0, 3u);
}
fn tangent(n: vec3f) -> vec3f {
  return safeNormalize(cross(select(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(n.z) < 0.99), n));
}
fn cosine(n: vec3f, rng: ptr<function, u32>) -> vec3f {
  let r = sqrt(rnd(rng)); let phi = 2.0 * PI * rnd(rng); let t = tangent(n);
  return safeNormalize(t * (r * cos(phi)) + cross(n, t) * (r * sin(phi)) + n * sqrt(max(0.0, 1.0 - r * r)));
}
fn fresnel(face: u32, c: f32) -> vec3f {
  let f = faces[face]; let f0 = vec3f(0.04 * (1.0 - f.v.w)) + f.base.xyz * f.v.w;
  // Unit-vector dot products can round slightly above 1 in f32. WGSL pow
  // has no real-valued result for a negative base, including integer exponents.
  return f0 + (vec3f(1.0) - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0);
}
fn smithG1(c: f32, alpha: f32) -> f32 {
  if c <= 0.0 { return 0.0; }
  return 2.0 * c / (c + sqrt(alpha * alpha + (1.0 - alpha * alpha) * c * c));
}
fn ggxD(c: f32, alpha: f32) -> f32 {
  if c <= 0.0 { return 0.0; }
  let d = c * c * (alpha * alpha - 1.0) + 1.0;
  return alpha * alpha / (PI * d * d);
}
fn specProbability(s: Scattering) -> f32 {
  if s.diffuseOnly { return 0.0; } if faces[s.face].v.w >= 1.0 { return 1.0; }
  return clamp(luminance(fresnel(s.face, dot(s.n, s.wo))), 0.05, 0.95);
}
fn evaluateBsdf(s: Scattering, wi: vec3f) -> Bsdf {
  let no = dot(s.n, s.wo); let ni = dot(s.n, wi); let same = ni > 0.0;
  if no <= 0.0 || ni == 0.0 || same != (dot(s.geometric, wi) > 0.0) { return Bsdf(vec3f(0.0), 0.0); }
  let f = faces[s.face]; let ps = specProbability(s); let fraction = select(f.n.w, 1.0 - f.n.w, same);
  var value = f.base.xyz * (1.0 - f.v.w) * (vec3f(1.0) - fresnel(s.face, no)) * (vec3f(1.0) - fresnel(s.face, abs(ni))) * (fraction / PI);
  var pdf = (1.0 - ps) * fraction * abs(ni) / PI;
  if same && !s.diffuseOnly {
    let h = safeNormalize(s.wo + wi); let oh = dot(s.wo, h);
    if oh > 0.0 {
      let alpha = max(0.001, f.u.w * f.u.w); let d = ggxD(dot(s.n, h), alpha);
      value += fresnel(s.face, oh) * (d * smithG1(no, alpha) * smithG1(ni, alpha) / (4.0 * no * ni));
      pdf += ps * d * smithG1(no, alpha) / (4.0 * no);
    }
  }
  return Bsdf(value, pdf);
}
fn sampleBsdf(s: Scattering, rng: ptr<function, u32>) -> BsdfSample {
  var wi = vec3f(0.0);
  if rnd(rng) < specProbability(s) {
    let alpha = max(0.001, faces[s.face].u.w * faces[s.face].u.w);
    let t = tangent(s.n); let b = cross(s.n, t);
    let view = safeNormalize(vec3f(alpha * dot(s.wo, t), alpha * dot(s.wo, b), dot(s.wo, s.n)));
    let lensq = view.x * view.x + view.y * view.y;
    var t1 = vec3f(1.0, 0.0, 0.0); if lensq > 0.0 { t1 = vec3f(-view.y, view.x, 0.0) / sqrt(lensq); }
    let t2 = cross(view, t1); let r = sqrt(rnd(rng)); let phi = 2.0 * PI * rnd(rng);
    let diskX = r * cos(phi); let blend = 0.5 * (1.0 + view.z);
    let diskY = (1.0 - blend) * sqrt(max(0.0, 1.0 - diskX * diskX)) + blend * r * sin(phi);
    let nh = t1 * diskX + t2 * diskY + view * sqrt(max(0.0, 1.0 - diskX * diskX - diskY * diskY));
    let localH = safeNormalize(vec3f(alpha * nh.x, alpha * nh.y, max(0.0, nh.z)));
    let h = t * localH.x + b * localH.y + s.n * localH.z;
    wi = -s.wo + h * (2.0 * dot(s.wo, h));
    if dot(wi, s.n) <= 0.0 { return BsdfSample(wi, vec3f(0.0), 0.0); }
  } else { wi = cosine(select(s.n, -s.n, rnd(rng) < faces[s.face].n.w), rng); }
  let bsdf = evaluateBsdf(s, wi); return BsdfSample(wi, bsdf.value, bsdf.pdf);
}
fn heuristic(a: f32, b: f32) -> f32 {
  // Rescale before squaring to avoid overflow for nearly grazing area lights.
  let scale = max(a, b); if scale <= 0.0 { return 0.0; }
  let aa = a / scale; let bb = b / scale; return aa * aa / (aa * aa + bb * bb);
}
fn aliasOffset(face: u32, n: vec3f) -> u32 {
  if cfg.dispatchInfo.z == 0u { return 0u; }
  return (face * 2u + select(1u, 0u, dot(faces[face].n.xyz, n) >= 0.0)) * cfg.counts.y;
}
fn samplePath(surface: Hit, shading: vec3f, rng: ptr<function, u32>) -> Path {
  var result = Path(vec3f(0.0), vec3f(0.0), 0u, 0u);
  var hit = surface; var beta = vec3f(1.0); var wo = shading; var n = shading;
  for (var depth = 0u; depth < cfg.counts.w; depth++) {
    let geometric = select(-hit.normal, hit.normal, dot(hit.normal, wo) >= 0.0);
    if depth > 0u { n = geometric; }
    let s = Scattering(n, geometric, wo, hit.face, depth == 0u);
    let aliasBase = aliasOffset(hit.face, n);
    let selectSample = rnd(rng) * f32(cfg.counts.y);
    let column = min(u32(selectSample), cfg.counts.y - 1u);
    let entry = aliases[aliasBase + column];
    // Independent threshold draw avoids losing probability resolution as light count grows.
    let lightIndex = select(entry.other, column, rnd(rng) < entry.threshold);
    let lightFace = lightIds[lightIndex]; let light = faces[lightFace];
    let lu = rnd(rng); let lv = rnd(rng);
    let lightPoint = light.p.xyz + light.u.xyz * lu + light.v.xyz * lv;
    let delta = lightPoint - hit.position; let r2 = dot(delta, delta); let wi = safeNormalize(delta);
    let cosLight = -dot(light.n.xyz, wi);
    if cosLight > 0.0 && r2 > 1e-10 {
      let bsdf = evaluateBsdf(s, wi); let lightPdf = aliases[aliasBase + lightIndex].pdf * r2 / cosLight;
      if max3(bsdf.value) > 0.0 && lightPdf > 0.0 {
        let origin = offsetPoint(hit.position, hit.normal, wi); let shadowDelta = lightPoint - origin; let distance = length(shadowDelta);
        let eps = max(epsilon(lightPoint), epsilon(origin));
        let shadow = trace(origin, shadowDelta / distance, distance + eps * 4.0);
        if shadow.kind >= 2u { result.invalid = select(1u + shadow.face * 8u, 2u, shadow.kind == 3u); return result; }
        let visible = shadow.kind == 0u || (shadow.face == lightFace && abs(shadow.t - distance) <= eps * 4.0);
        if visible {
          let value = beta * bsdf.value * light.emission.xyz * (abs(dot(n, wi)) * heuristic(lightPdf, bsdf.pdf) / lightPdf);
          if depth == 0u { result.direct += value; } else { result.indirect += value; }
        }
      }
    }
    let sampled = sampleBsdf(s, rng);
    if sampled.pdf <= 0.0 || max3(sampled.value) <= 0.0 { break; }
    beta *= sampled.value * (abs(dot(n, sampled.wi)) / sampled.pdf);
    let origin = offsetPoint(hit.position, hit.normal, sampled.wi);
    let next = trace(origin, sampled.wi, HUGE);
    if next.kind >= 2u { result.invalid = select(1u + next.face * 8u, 2u, next.kind == 3u); return result; }
    if next.kind == 0u { break; }
    if dot(next.normal, sampled.wi) < 0.0 {
      let nextFace = faces[next.face]; let emitterIndex = bitcast<u32>(nextFace.base.w); var lightPdf = 0.0;
      if emitterIndex != NONE {
        let d = next.position - hit.position; let cosSource = -dot(next.normal, safeNormalize(d));
        if cosSource > 0.0 { lightPdf = aliases[aliasBase + emitterIndex].pdf * dot(d, d) / cosSource; }
      }
      let value = beta * nextFace.emission.xyz * heuristic(sampled.pdf, lightPdf);
      if depth == 0u { result.direct += value; } else { result.indirect += value; }
    }
    if depth + 1u >= cfg.counts.w { result.truncated = select(0u, 1u, max3(beta) > 0.0); break; }
    if depth >= 2u {
      let survival = clamp(max3(beta), 0.05, 0.95); if rnd(rng) >= survival { break; } beta /= survival;
    }
    hit = next; wo = -sampled.wi;
  }
  if !finite(result.direct) || !finite(result.indirect) || !finite(beta) { result.invalid = 4u; }
  return result;
}
fn shadingNormal(face: Face, uv: vec2f) -> vec3f {
  var xy = vec2f(0.0); let bevel = cfg.quality.z;
  if bevel > 0.0 {
    for (var a = 0u; a < 2u; a++) {
      for (var side = 0u; side < 2u; side++) {
        let distance = select(uv[a], 1.0 - uv[a], side == 1u);
        if distance < bevel {
          let w = 1.0 - distance / bevel; xy[a] += face.bevel[a * 2u + side] * w * w * (3.0 - 2.0 * w);
        }
      }
    }
  }
  return safeNormalize(face.u.xyz * xy.x + face.v.xyz * xy.y + face.n.xyz);
}

var<workgroup> directBatch: array<vec3f, 64>;
var<workgroup> indirectBatch: array<vec3f, 64>;
var<workgroup> meanBatch: array<vec4f, 64>;
var<workgroup> m2Batch: array<vec3f, 64>;
var<workgroup> flagsBatch: array<vec2u, 64>;

// One workgroup per active texel, 64 independent paths in parallel.
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  if group.x >= cfg.dispatchInfo.x { return; }
  let id = activeTexels[group.x]; let globalId = cfg.dispatchInfo.y + id; let r = cfg.counts.z;
  let faceId = globalId / (r * r); let local = globalId % (r * r); let face = faces[faceId];
  let old = states[id]; let sampleIndex = old.status.x + lane;
  var path = Path(vec3f(0.0), vec3f(0.0), 0u, 0u); var count = 0.0;
  if old.status.y == 0u && sampleIndex < cfg.samples.y {
    let seed = face.voxel.w + (local % r) * 193u + (local / r) * 769u;
    var shifts = rngSeed(seed); let shiftU = rnd(&shifts); let shiftV = rnd(&shifts);
    let uv = (vec2f(f32(local % r), f32(local / r)) + fract(vec2f(radical(sampleIndex + 1u, 2u), radical(sampleIndex + 1u, 3u)) + vec2f(shiftU, shiftV))) / f32(r);
    let position = face.p.xyz + face.u.xyz * uv.x + face.v.xyz * uv.y;
    var rng = rngSeed(((sampleIndex + 1u) * 0x9e3779b1u) ^ seed);
    path = samplePath(Hit(position, face.n.xyz, faceId, 0.0, 1u), shadingNormal(face, uv), &rng); count = 1.0;
  }
  directBatch[lane] = path.direct; indirectBatch[lane] = path.indirect;
  meanBatch[lane] = vec4f(path.direct + path.indirect, count); m2Batch[lane] = vec3f(0.0);
  flagsBatch[lane] = vec2u(path.truncated, path.invalid);
  workgroupBarrier();
  for (var stride = 32u; stride > 0u; stride /= 2u) {
    if lane < stride {
      let a = meanBatch[lane]; let b = meanBatch[lane + stride]; let n = max(1.0, a.w + b.w); let delta = b.xyz - a.xyz;
      meanBatch[lane] = vec4f(a.xyz + delta * (b.w / n), a.w + b.w);
      m2Batch[lane] += m2Batch[lane + stride] + delta * delta * (a.w * b.w / n);
      directBatch[lane] += directBatch[lane + stride]; indirectBatch[lane] += indirectBatch[lane + stride];
      flagsBatch[lane] = vec2u(flagsBatch[lane].x + flagsBatch[lane + stride].x, select(flagsBatch[lane + stride].y, flagsBatch[lane].y, flagsBatch[lane].y != 0u));
    }
    workgroupBarrier();
  }
  if lane == 0u && meanBatch[0].w > 0.0 {
    let batch = meanBatch[0]; let na = f32(old.status.x); let n = na + batch.w; let delta = batch.xyz - old.mean.xyz;
    var state = old;
    state.direct = vec4f(old.direct.xyz + (directBatch[0] / batch.w - old.direct.xyz) * (batch.w / n), 0.0);
    state.indirect = vec4f(old.indirect.xyz + (indirectBatch[0] / batch.w - old.indirect.xyz) * (batch.w / n), 0.0);
    state.mean = vec4f(old.mean.xyz + delta * (batch.w / n), 0.0);
    state.m2 = vec4f(old.m2.xyz + m2Batch[0] + delta * delta * (na * batch.w / n), 0.0);
    state.status.x = u32(n); state.status.z += flagsBatch[0].x; if state.status.w == 0u { state.status.w = flagsBatch[0].y; }
    if state.status.x >= cfg.samples.x && n > 1.0 {
      let stderr = sqrt(max(vec3f(0.0), state.m2.xyz) / ((n - 1.0) * n));
      if all(2.576 * stderr <= vec3f(cfg.quality.x) + cfg.quality.y * abs(state.mean.xyz)) { state.status.y = 1u; }
    }
    if state.status.y == 0u && state.status.x >= cfg.samples.y { state.status.y = 2u; }
    states[id] = state;
  }
}
`;
