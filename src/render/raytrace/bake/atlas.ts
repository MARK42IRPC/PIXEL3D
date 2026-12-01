import type { MeshData } from '../../../core/mesher';
import { resolveMaterialAppearance, type MaterialDef, type ResolvedMaterial } from '../../../core/materials';
import type { Vec3 } from '../core';
import { packAtlas } from './packing';

export interface SurfaceFace {
  id: number; vertex: number; materialId: number; voxel: Vec3;
  p: Vec3; u: Vec3; v: Vec3; normal: Vec3;
  appearance: ResolvedMaterial; ao: number[];
  chart: number; tileX: number; tileY: number;
}
export interface SurfaceChart {
  id: number; faces: number[]; minU: number; minV: number;
  x: number; y: number; width: number; height: number;
}
export interface SurfaceAtlas {
  faces: SurfaceFace[]; charts: SurfaceChart[];
  width: number; height: number; resolution: number; padding: number;
  /** 0 = padding/background, face id + 1 = actual surface. */
  coverage: Int32Array;
}
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vertex = (a: Float32Array, i: number): Vec3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const key = (voxel: Vec3, normal: Vec3): string => `${voxel.join(',')}|${normal.join(',')}`;

/** Coplanar edge-connected faces share a chart, including across material boundaries. */
export function buildSurfaceAtlas(mesh: MeshData, materials: MaterialDef[], resolution: number, padding = 4): SurfaceAtlas {
  const byId = new Map(materials.map(m => [m.id, m]));
  const faces: SurfaceFace[] = [];
  const lookup = new Map<string, number>();
  for (const group of mesh.groups) for (let k = group.start; k < group.start + group.count; k += 6) {
    const base = Math.min(...mesh.indices.subarray(k, k + 6));
    const p = vertex(mesh.positions, base), u = sub(vertex(mesh.positions, base + 1), p);
    const v = sub(vertex(mesh.positions, base + 3), p), normal = vertex(mesh.normals, base);
    const cell = p.map((x, axis) => Math.floor(x + (u[axis] + v[axis] - normal[axis]) * 0.5)) as Vec3;
    const material = byId.get(group.material);
    if (!material) throw new Error(`缺少材质 #${group.material}`);
    const face: SurfaceFace = {
      id: faces.length, vertex: base, materialId: group.material, voxel: cell,
      p, u, v, normal, appearance: resolveMaterialAppearance(material, ...cell),
      ao: [0, 1, 2, 3].map(i => mesh.colors[(base + i) * 3]),
      chart: -1, tileX: 0, tileY: 0,
    };
    lookup.set(key(cell, normal), face.id); faces.push(face);
  }
  const charts: SurfaceChart[] = [];
  for (const start of faces) {
    if (start.chart >= 0) continue;
    const chart: SurfaceChart = { id: charts.length, faces: [], minU: Infinity, minV: Infinity, x: 0, y: 0, width: 0, height: 0 };
    const queue = [start.id]; start.chart = chart.id;
    let maxU = -Infinity, maxV = -Infinity;
    for (let head = 0; head < queue.length; head++) {
      const face = faces[queue[head]]; chart.faces.push(face.id);
      const pu = dot(face.p, start.u), pv = dot(face.p, start.v);
      chart.minU = Math.min(chart.minU, pu); chart.minV = Math.min(chart.minV, pv);
      maxU = Math.max(maxU, pu + 1); maxV = Math.max(maxV, pv + 1);
      for (const axis of [start.u, start.v]) for (const sign of [-1, 1]) {
        const cell = face.voxel.map((value, i) => value + sign * axis[i]) as Vec3;
        const id = lookup.get(key(cell, start.normal));
        if (id !== undefined && faces[id].chart < 0) { faces[id].chart = chart.id; queue.push(id); }
      }
    }
    chart.width = (maxU - chart.minU) * resolution + 2 * padding;
    chart.height = (maxV - chart.minV) * resolution + 2 * padding;
    charts.push(chart);
  }
  // Square-ish packing keeps one texel density on both axes and avoids the
  // tall strip a first-fit row pack leaves behind on wide, shallow scenes.
  const { width, height } = packAtlas(charts, 4096);
  if (width * height > 8_000_000) throw new Error('四图及线性缓存超过 8M 像素内存预算；未降低精度，请拆分模型');
  const coverage = new Int32Array(width * height);
  for (const face of faces) {
    const c = charts[face.chart];
    face.tileX = c.x + padding + (dot(face.p, face.u) - c.minU) * resolution;
    face.tileY = c.y + padding + (dot(face.p, face.v) - c.minV) * resolution;
    for (let corner = 0; corner < 4; corner++) {
      mesh.uvs[(face.vertex + corner) * 2] = (face.tileX + (corner === 1 || corner === 2 ? resolution : 0)) / width;
      mesh.uvs[(face.vertex + corner) * 2 + 1] = (face.tileY + (corner >= 2 ? resolution : 0)) / height;
    }
    for (let y = 0; y < resolution; y++) for (let x = 0; x < resolution; x++) {
      const index = (face.tileY + y) * width + face.tileX + x;
      if (coverage[index]) throw new Error('UV 孤岛覆盖重叠');
      coverage[index] = face.id + 1;
    }
  }
  return { faces, charts, width, height, resolution, padding, coverage };
}

/** Nearest valid surface dilation, constrained to each chart including hole boundaries. */
export function dilateCharts(atlas: SurfaceAtlas, textures: Uint8Array[]): void {
  for (const chart of atlas.charts) {
    const { width: w, height: h } = chart;
    const source = new Int32Array(w * h).fill(-1), distance = new Uint16Array(w * h);
    const queue = new Int32Array(w * h); let tail = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const global = (chart.y + y) * atlas.width + chart.x + x, local = y * w + x;
      if (atlas.coverage[global]) { source[local] = global; queue[tail++] = local; }
    }
    for (let head = 0; head < tail; head++) {
      const i = queue[head]; if (distance[i] >= atlas.padding) continue;
      const x = i % w, y = Math.floor(i / w);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const next = ny * w + nx; if (source[next] >= 0) continue;
        source[next] = source[i]; distance[next] = distance[i] + 1; queue[tail++] = next;
        const dest = ((chart.y + ny) * atlas.width + chart.x + nx) * 4, src = source[i] * 4;
        for (const texture of textures) texture.set(texture.subarray(src, src + 4), dest);
      }
    }
  }
}
