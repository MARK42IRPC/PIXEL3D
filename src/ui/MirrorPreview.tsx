import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { editor } from '../editor/Editor';
import { getMirrorCenter, getMirrorForward, markerRotation, type MarkerCell } from '../core/markers';
import type { EditorSnapshot } from '../editor/Editor';

const SAMPLE: MarkerCell = [2, 6, 3];

function createScene(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0x11191d);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 2000);
  camera.position.set(15, 11, 18);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  const box = new THREE.BoxGeometry(0.91, 0.91, 0.91);
  const outline = new THREE.EdgesGeometry(box);
  const edge = new THREE.LineBasicMaterial({ color: 0xe3f6ff, opacity: 0.45, transparent: true });
  const original = new THREE.MeshStandardMaterial({ color: 0xffab63, roughness: 0.65 });
  const reflected = new THREE.MeshStandardMaterial({ color: 0x45d7c7, roughness: 0.65 });
  const objects = new THREE.Group();
  const axes = new THREE.AxesHelper(2.2);
  const light = new THREE.DirectionalLight(0xfff3df, 2.5);
  light.position.set(5, 9, 6);
  scene.add(objects, axes, light, new THREE.HemisphereLight(0xd9ebff, 0x496476, 1.45));
  let radius = 1;
  const draw = () => renderer.render(scene, camera);
  const frame = (direction: THREE.Vector3) => {
    const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
    const halfAngle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
    const distance = radius * 1.14 / Math.sin(halfAngle);
    camera.position.copy(controls.target).addScaledVector(direction, distance);
    camera.near = Math.max(0.001, distance / 400);
    camera.far = distance + radius * 10;
    controls.minDistance = radius * 1.05;
    controls.maxDistance = distance * 3;
    camera.updateProjectionMatrix();
    controls.update();
    draw();
  };
  const cameraDirection = () => camera.position.clone().sub(controls.target).normalize();
  const resize = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    frame(cameraDirection());
  };
  controls.addEventListener('change', draw);
  canvas.addEventListener('webglcontextrestored', draw);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  return {
    update(cells: MarkerCell[], center: MarkerCell, forward: MarkerCell) {
      const direction = cameraDirection();
      objects.clear();
      // Subtract the true mirror center before rendering to retain GPU precision far from the origin.
      cells.forEach(([x, y, z], index) => {
        const mesh = new THREE.Mesh(box, index === 0 ? original : reflected);
        mesh.position.set(x + 0.5 - center[0], y + 0.5 - center[1], z + 0.5 - center[2]);
        mesh.add(new THREE.LineSegments(outline, edge));
        objects.add(mesh);
      });
      axes.quaternion.set(...markerRotation(forward));
      const bounds = new THREE.Box3().setFromObject(objects).expandByPoint(new THREE.Vector3());
      bounds.expandByPoint(new THREE.Vector3(2.2, 2.2, 2.2));
      bounds.expandByPoint(new THREE.Vector3(-2.2, -2.2, -2.2));
      bounds.getCenter(controls.target);
      radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
      frame(direction);
    },
    dispose() {
      observer.disconnect();
      canvas.removeEventListener('webglcontextrestored', draw);
      controls.dispose();
      box.dispose();
      outline.dispose();
      edge.dispose();
      original.dispose();
      reflected.dispose();
      axes.dispose();
      renderer.dispose();
    },
  };
}

export function MirrorPreview({ mirror, markers, settings }: Pick<EditorSnapshot, 'mirror' | 'markers' | 'settings'>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ReturnType<typeof createScene> | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [copies, setCopies] = useState(0);

  useEffect(() => {
    if (!canvas.current) return;
    try {
      const preview = createScene(canvas.current);
      view.current = preview;
      return () => {
        view.current = null;
        preview.dispose();
      };
    } catch {
      setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    const cells = editor.mirrorCopies(...SAMPLE);
    setCopies(cells.length - 1);
    view.current?.update(cells, getMirrorCenter(markers, settings.symmetryMode), getMirrorForward(markers, settings.mirrorFacing));
  }, [mirror, markers, settings]);

  return (
    <figure className="mirror-preview" aria-label="镜像放置三维预览">
      <figcaption><span>镜像预览 <code>(2, 6, 3)</code></span><output>副本 {copies}</output></figcaption>
      {unavailable ? <p className="mirror-preview-unavailable">此设备无法显示三维预览</p> : (
        <canvas ref={canvas} aria-label="镜像方块，可拖动旋转" />
      )}
      <div className="mirror-preview-legend"><span>原始方块</span><span>镜像副本</span></div>
    </figure>
  );
}
