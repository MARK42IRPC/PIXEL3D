import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Verification viewer: the stock loader, no extension shim and no tone mapper.
export async function inspectAndRender(url, view = 'front', mode = 'baked', distance = 1) {
  const gltf = await new GLTFLoader().loadAsync(url);
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#11151a');
  scene.add(gltf.scene);
  const box = new THREE.Box3().setFromObject(gltf.scene), center = box.getCenter(new THREE.Vector3());
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(1000, 820); renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.NoToneMapping;
  const camera = new THREE.PerspectiveCamera(42, 1000 / 820, 0.1, 1000);
  const offset = { front: [10, 7, -12], left: [-10, 6, -11], grazing: [12, 2.5, -9], top: [5, 15, -7] }[view];
  camera.position.copy(center).add(new THREE.Vector3(...offset).multiplyScalar(distance)); camera.lookAt(center);
  const materials = [], meshes = [];
  gltf.scene.traverse(node => {
    if (!node.isMesh) return;
    const m = node.material;
    meshes.push({ vertices: node.geometry.attributes.position.count, triangles: node.geometry.index.count / 3,
      tangent: !!node.geometry.attributes.tangent, uv: !!node.geometry.attributes.uv });
    if (!materials.some(x => x.name === m.name)) materials.push({
      name: m.name, type: m.type, map: m.map?.name, emissiveMap: m.emissiveMap?.name,
      roughnessMap: m.roughnessMap?.name, metalnessMap: m.metalnessMap?.name, normalMap: m.normalMap?.name,
      maps: [m.map, m.emissiveMap, m.roughnessMap, m.normalMap].map(t => ({
        name: t?.name, width: t?.image?.width, height: t?.image?.height, colorSpace: t?.colorSpace,
        minFilter: t?.minFilter, magFilter: t?.magFilter, flipY: t?.flipY,
      })),
      opaque: !m.transparent,
      diffuseTransmissionImplemented: 'diffuseTransmission' in m,
      preservedExtensions: m.userData.gltfExtensions ?? {},
    });
    if (mode === 'baseColor') node.material = new THREE.MeshBasicMaterial({ map: m.map });
    if (mode === 'normal') node.material = new THREE.MeshNormalMaterial({ normalMap: m.normalMap });
  });
  if (mode === 'pbr') {
    scene.add(new THREE.HemisphereLight(0xdbeaff, 0x53504a, 2));
    const key = new THREE.DirectionalLight(0xffffff, 3); key.position.set(4, 10, -6); scene.add(key);
  }
  document.body.style.cssText = 'margin:0;background:#11151a;color:#dbe8f1;font:14px system-ui';
  document.body.replaceChildren(renderer.domElement);
  const label = document.createElement('div'); label.style.cssText = 'position:absolute;top:16px;left:20px';
  label.textContent = `RGB Transport Lab | ${mode} | ${view} | ${distance}× distance`; document.body.append(label);
  renderer.render(scene, camera);
  // Read actual rendered pixels; a successful parse alone is insufficient.
  const gl = renderer.getContext(), pixels = new Uint8Array(1000 * 820 * 4);
  gl.readPixels(0, 0, 1000, 820, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let colored = 0, saturated = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = pixels.subarray(i, i + 3);
    if (Math.max(r, g, b) > 45 && Math.max(r, g, b) - Math.min(r, g, b) > 15) colored++;
    if (Math.max(r, g, b) === 255) saturated++;
  }
  const result = { materials, meshes, coloredPixels: colored, saturatedPixels: saturated, glError: gl.getError() };
  // Retain current canvas until the caller takes its screenshot.
  window.disposeBakeView?.();
  window.disposeBakeView = () => { renderer.dispose(); gltf.scene.traverse(n => { n.geometry?.dispose(); }); };
  return result;
}
