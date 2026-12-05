import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { MaterialDef } from '../core/materials';
import { meshChunk } from '../core/mesher';
import { VoxelWorld } from '../core/voxelWorld';
import { SceneEnvironment, type HdriPreset } from '../render/environment';
import { applyMaterial, applyVoxelShader, buildGeometry } from '../render/VoxelRenderer';

const WIDTH = 160;
const HEIGHT = 154;
const SIZE = 4;

function createPreview(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(WIDTH, HEIGHT, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;

  const scene = new THREE.Scene();
  const environment = new SceneEnvironment(scene, renderer);
  const halfHeight = 3.3;
  const halfWidth = halfHeight * WIDTH / HEIGHT;
  const camera = new THREE.OrthographicCamera(-halfWidth, halfWidth, halfHeight, -halfHeight, 0.1, 40);
  camera.position.set(9, 9, 9);
  camera.lookAt(SIZE / 2, SIZE / 2, SIZE / 2);

  const sun = new THREE.DirectionalLight('#ffe9c9', 4.2);
  sun.position.set(34, 52, 18);
  const rim = new THREE.DirectionalLight('#8fb4ff', 1.1);
  rim.position.set(-32, 18, -30);
  scene.add(sun, new THREE.HemisphereLight('#9fc4ff', '#3b2c1c', 0.42), rim);

  const surface = new THREE.MeshStandardMaterial({ vertexColors: true });
  applyVoxelShader(surface);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), surface);
  scene.add(mesh);
  let disposed = false;
  const render = () => {
    if (disposed) return;
    // Keep the HUD transparent while using the same HDR reflections as the viewport.
    scene.background = null;
    renderer.render(scene, camera);
  };
  canvas.addEventListener('webglcontextrestored', render);

  return {
    setMaterial(material: MaterialDef) {
      const world = new VoxelWorld();
      for (let x = 0; x < SIZE; x++) for (let y = 0; y < SIZE; y++) for (let z = 0; z < SIZE; z++) {
        world.set(x, y, z, material.id);
      }
      mesh.geometry.dispose();
      mesh.geometry = buildGeometry(meshChunk(world, 0, 0, 0, { materials: [material] }));
      applyMaterial(surface, material);
      render();
    },
    setEnvironment(preset: HdriPreset) {
      void environment.setPreset(preset).then(render);
    },
    dispose() {
      disposed = true;
      canvas.removeEventListener('webglcontextrestored', render);
      mesh.geometry.dispose();
      surface.dispose();
      environment.dispose();
      renderer.dispose();
    },
  };
}

export function MaterialPreview({ material, hdri, hidden }: { material: MaterialDef; hdri: HdriPreset; hidden: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<ReturnType<typeof createPreview> | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    try {
      const preview = createPreview(ref.current);
      previewRef.current = preview;
      return () => {
        previewRef.current = null;
        preview.dispose();
      };
    } catch (error) {
      console.warn('[PIXEL3D] 材质预览不可用', error);
      setUnavailable(true);
    }
  }, []);
  useEffect(() => { previewRef.current?.setMaterial(material); }, [material]);
  useEffect(() => { previewRef.current?.setEnvironment(hdri); }, [hdri]);

  return (
    <aside className="material-hud-preview" style={hidden ? { display: 'none' } : undefined}
      aria-label={`${material.name}的正交材质预览`}>
      {!unavailable && <canvas ref={ref} width={WIDTH} height={HEIGHT} aria-hidden="true" />}
      <div><span>{material.name}</span><code>{unavailable ? '预览不可用' : '4 × 4 × 4'}</code></div>
    </aside>
  );
}
