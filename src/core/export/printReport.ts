import { meshWorld } from '../mesher';
import type { ProjectData } from '../serialize';

export interface PrintIssue {
  kind: 'nonManifold' | 'disconnected' | 'thinWall' | 'tooLarge';
  message: string;
}

export interface PrintReport {
  triangles: number;
  vertices: number;
  shells: number;
  nonManifoldEdges: number;
  sizeMm: [number, number, number];
  minWallMm: number;
  issues: PrintIssue[];
}

/**
 * Cheap, geometry-accurate checks on the exposed surface. Voxels that only
 * touch along an edge (four faces sharing one edge) cannot be represented by a
 * manifold surface, so they are reported rather than silently patched.
 */
export function buildPrintReport(project: ProjectData, mmPerVoxel: number): PrintReport {
  const mesh = meshWorld(project.world, { local: false, ao: false });
  const vertexMap = new Map<string, number>();
  const parent: number[] = [];
  const edges = new Map<string, number>();
  const triangles = mesh.indices.length / 3;

  const find = (node: number): number => {
    let root = node;
    while (parent[root] !== root) root = parent[root];
    while (parent[node] !== root) {
      const next = parent[node];
      parent[node] = root;
      node = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const vertexId = (index: number): number => {
    const x = Math.round(mesh.positions[index * 3] * 1000);
    const y = Math.round(mesh.positions[index * 3 + 1] * 1000);
    const z = Math.round(mesh.positions[index * 3 + 2] * 1000);
    const key = `${x},${y},${z}`;
    let id = vertexMap.get(key);
    if (id === undefined) {
      id = parent.length;
      parent.push(id);
      vertexMap.set(key, id);
    }
    return id;
  };

  const triangleVertices: Array<[number, number, number]> = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = vertexId(mesh.indices[i]);
    const b = vertexId(mesh.indices[i + 1]);
    const c = vertexId(mesh.indices[i + 2]);
    triangleVertices.push([a, b, c]);
    union(a, b);
    union(b, c);
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const key = from < to ? `${from}_${to}` : `${to}_${from}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }

  const roots = new Set<number>();
  for (const [a] of triangleVertices) roots.add(find(a));
  const shells = roots.size;

  let nonManifoldEdges = 0;
  for (const count of edges.values()) if (count !== 2) nonManifoldEdges += 1;

  const bounds = project.world.bounds();
  const sizeMm: [number, number, number] = bounds
    ? [
        (bounds.max[0] - bounds.min[0] + 1) * mmPerVoxel,
        (bounds.max[1] - bounds.min[1] + 1) * mmPerVoxel,
        (bounds.max[2] - bounds.min[2] + 1) * mmPerVoxel,
      ]
    : [0, 0, 0];

  const issues: PrintIssue[] = [];
  if (nonManifoldEdges > 0) {
    issues.push({
      kind: 'nonManifold',
      message: `${nonManifoldEdges} 条非流形边：有方块只沿棱/角接触，切片器可能拒绝或需要修复`,
    });
  }
  if (shells > 1) {
    issues.push({ kind: 'disconnected', message: `${shells} 个独立壳体：检查是否有漂浮碎块` });
  }
  if (mmPerVoxel < 0.8) {
    issues.push({ kind: 'thinWall', message: `壁厚 ${mmPerVoxel.toFixed(2)} mm 低于常见喷嘴直径` });
  }

  return {
    triangles,
    vertices: vertexMap.size,
    shells,
    nonManifoldEdges,
    sizeMm,
    minWallMm: mmPerVoxel,
    issues,
  };
}
