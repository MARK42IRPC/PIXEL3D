@echo off
cd /d "%~dp0"
call npx vitest run tests/packing.test.ts tests/bakePipeline.test.ts tests/bakedExport.test.ts tests/export.test.ts
