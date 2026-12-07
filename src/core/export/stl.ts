import type { ProjectData } from '../serialize';
import { meshWorld } from '../mesher';
import { getExportOrigin } from '../markers';
import { assertMarkerExportIsland } from './splitIslands';

export interface StlOptions {
  mmPerVoxel?: number;
  center?: boolean;
}

export interface StlStats {
  triangles: number;
  sizeMm: [number, number, number];
}

/**
 * Binary STL in millimetres. Converts Y-up voxel space to Z-up print space,
 * uses the custom origin if set, otherwise centres X/Y and rests on Z=0.
 * Only exposed faces are written.
 */
export function exportStl(project: ProjectData, options: StlOptions = {}): { buffer: ArrayBuffer; stats: StlStats } {
  assertMarkerExportIsland(project);
  const scale = options.mmPerVoxel ?? project.settings.voxelSizeMm;
  if (!(scale > 0)) throw new Error('毫米每体素必须大于 0');
  const mesh = meshWorld(project.world, { local: false, ao: false });
  if (mesh.indices.length === 0) {
    throw new Error('场景里还没有体素，无法导出 STL');
  }
  const triangleCount = mesh.indices.length / 3;
  const bounds = mesh.indices.length
    ? boundsOfPositions(mesh.positions)
    : { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] };

  // Print space is Z-up: out(x, y, z) = (x, -z, y).
  const [originX, originY, originZ] = project.markers?.origin
    ? getExportOrigin(project.markers, project.settings.originMode)
    : [
      options.center === false ? 0 : (bounds.min[0] + bounds.max[0] + 1) / 2,
      bounds.min[1],
      options.center === false ? 0 : (bounds.min[2] + bounds.max[2] + 1) / 2,
    ];
  const centerX = originX * scale;
  const centerDepth = originZ * scale;
  const baseHeight = originY * scale;

  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  const header = new TextEncoder().encode('PIXEL3D binary STL');
  new Uint8Array(buffer, 0, header.byteLength).set(header);
  view.setUint32(80, triangleCount, true);

  let offset = 84;
  const p = new Float32Array(9);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = mesh.indices[i + corner] * 3;
      p[corner * 3] = mesh.positions[vertex] * scale - centerX;
      p[corner * 3 + 1] = centerDepth - mesh.positions[vertex + 2] * scale;
      p[corner * 3 + 2] = mesh.positions[vertex + 1] * scale - baseHeight;
    }
    const normal = faceNormal(p);
    view.setFloat32(offset, normal[0], true);
    view.setFloat32(offset + 4, normal[1], true);
    view.setFloat32(offset + 8, normal[2], true);
    for (let k = 0; k < 9; k++) view.setFloat32(offset + 12 + k * 4, p[k], true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return {
    buffer,
    stats: {
      triangles: triangleCount,
      sizeMm: [
        (bounds.max[0] - bounds.min[0]) * scale,
        (bounds.max[1] - bounds.min[1]) * scale,
        (bounds.max[2] - bounds.min[2]) * scale,
      ],
    },
  };
}

function faceNormal(p: Float32Array): [number, number, number] {
  const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2];
  const vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz) || 1;
  nx /= length; ny /= length; nz /= length;
  return [nx, ny, nz];
}

function boundsOfPositions(positions: Float32Array) {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return { min, max };
}
