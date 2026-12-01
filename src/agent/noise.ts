/**
 * Deterministic noise for the agent recipes.
 *
 * Recipes must be reproducible from (seed, parameters) alone so an agent can
 * rebuild a scene after changing one parameter: none of this touches Math.random
 * and every function is stable across runs and platforms.
 */

const TWO32 = 4294967296;

/** 32-bit integer hash; the same mixing family the material variation uses. */
export function hashInt(value: number, seed = 0): number {
  let hash = (Math.imul(value | 0, 2246822519) ^ Math.imul(seed | 0, 3266489917)) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 15), 1274126177) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177) >>> 0;
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** Lattice hash in [0, 1) for a 3D integer cell. */
export function latticeHash(x: number, y: number, z: number, seed: number): number {
  let hash = (
    Math.imul(x | 0, 73856093)
    ^ Math.imul(y | 0, 19349663)
    ^ Math.imul(z | 0, 83492791)
    ^ Math.imul(seed | 0, 2654435761)
  ) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b) >>> 0;
  return ((hash ^ (hash >>> 16)) >>> 0) / TWO32;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Smooth value noise in [0, 1]. */
export function valueNoise2(x: number, z: number, seed = 0): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smoothstep(x - x0);
  const tz = smoothstep(z - z0);
  const a = latticeHash(x0, 0, z0, seed);
  const b = latticeHash(x0 + 1, 0, z0, seed);
  const c = latticeHash(x0, 0, z0 + 1, seed);
  const d = latticeHash(x0 + 1, 0, z0 + 1, seed);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
}

/** Smooth value noise in [0, 1]. */
export function valueNoise3(x: number, y: number, z: number, seed = 0): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const tx = smoothstep(x - x0);
  const ty = smoothstep(y - y0);
  const tz = smoothstep(z - z0);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const z1 = z0 + 1;
  const c000 = latticeHash(x0, y0, z0, seed);
  const c100 = latticeHash(x1, y0, z0, seed);
  const c010 = latticeHash(x0, y1, z0, seed);
  const c110 = latticeHash(x1, y1, z0, seed);
  const c001 = latticeHash(x0, y0, z1, seed);
  const c101 = latticeHash(x1, y0, z1, seed);
  const c011 = latticeHash(x0, y1, z1, seed);
  const c111 = latticeHash(x1, y1, z1, seed);
  const zLow = lerp(lerp(c000, c100, tx), lerp(c010, c110, tx), ty);
  const zHigh = lerp(lerp(c001, c101, tx), lerp(c011, c111, tx), ty);
  return lerp(zLow, zHigh, tz);
}

/** Fractal sum, returned in [0, 1]. */
export function fbm2(
  x: number,
  z: number,
  seed = 0,
  octaves = 4,
  persistence = 0.5,
): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave++) {
    sum += valueNoise2(x * frequency, z * frequency, seed + octave * 1013) * amplitude;
    norm += amplitude;
    amplitude *= persistence;
    frequency *= 2;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Fractal sum, returned in [0, 1]. */
export function fbm3(
  x: number,
  y: number,
  z: number,
  seed = 0,
  octaves = 3,
  persistence = 0.5,
): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave++) {
    sum += valueNoise3(
      x * frequency,
      y * frequency,
      z * frequency,
      seed + octave * 7919,
    ) * amplitude;
    norm += amplitude;
    amplitude *= persistence;
    frequency *= 2;
  }
  return norm > 0 ? sum / norm : 0;
}

export type Rng = () => number;

/** Mulberry32: small, fast, good enough for scene decisions. */
export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / TWO32;
  };
}

/** Stable string -> uint32, so per-recipe streams do not depend on each other. */
export function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
