import { describe, expect, it } from 'vitest';
import { buildPrintReport } from '../src/core/export/printReport';
import { emptyProject } from '../src/core/serialize';

describe('buildPrintReport', () => {
  it('reports one closed shell for a solid block', () => {
    const project = emptyProject();
    for (let x = 0; x < 3; x++) {
      for (let y = 0; y < 2; y++) {
        for (let z = 0; z < 3; z++) project.world.set(x, y, z, 1);
      }
    }
    const report = buildPrintReport(project, 1);
    expect(report.shells).toBe(1);
    expect(report.nonManifoldEdges).toBe(0);
    expect(report.issues).toHaveLength(0);
    expect(report.sizeMm).toEqual([3, 2, 3]);
  });

  it('flags edge-only voxel contact as non-manifold', () => {
    const project = emptyProject();
    // Two solid 2x2x2 cubes touching only along one vertical edge.
    for (let x = 0; x < 2; x++) {
      for (let z = 0; z < 2; z++) {
        for (let y = 0; y < 2; y++) {
          project.world.set(x, y, z, 1);
          project.world.set(x + 2, y, z + 2, 1);
        }
      }
    }
    const report = buildPrintReport(project, 1);
    expect(report.nonManifoldEdges).toBeGreaterThan(0);
    expect(report.issues.some((issue) => issue.kind === 'nonManifold')).toBe(true);
  });

  it('reports disconnected shells and thin walls', () => {
    const project = emptyProject();
    project.world.set(0, 0, 0, 1);
    project.world.set(10, 0, 0, 1);
    const report = buildPrintReport(project, 0.4);
    expect(report.shells).toBe(2);
    expect(report.issues.map((issue) => issue.kind)).toContain('disconnected');
    expect(report.issues.map((issue) => issue.kind)).toContain('thinWall');
  });
});
