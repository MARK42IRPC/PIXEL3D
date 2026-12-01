// Historical audit results are preserved in docs/09-bake-audit-and-refactor.md.
// Verify the corrected pipeline, never the removed analytic shortcut.
import { spawnSync } from 'node:child_process';
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run',
  'tests/bakePipeline.test.ts', 'tests/bakeTransport.test.ts', 'tests/bakeBsdf.test.ts',
  'tests/bakedExport.test.ts', 'tests/bakeClient.test.ts', 'tests/bakeGpuPacking.test.ts',
  'tests/bakeBackend.test.ts', 'tests/textureEncoding.test.ts'], { stdio: 'inherit' });
process.exitCode = result.status ?? 1;
