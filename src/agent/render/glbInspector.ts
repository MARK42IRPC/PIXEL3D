import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { cameraFor, type CameraOptions } from '../views';
import type { Box3 } from '../geometry';
import { makeCamera } from './studio';

/** Read the exported file through the stock loader, without the voxel shader. */
class GlbInspector {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private model: THREE.Group | null = null;
  private bounds: Box3 | null = null;
  private environment: THREE.WebGLRenderTarget | null = null;
  private readonly mask = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, side: THREE.DoubleSide });

  async load(url: string, width: number, height: number) {
    const gltf = await new GLTFLoader().loadAsync(url);
    const box = new THREE.Box3().setFromObject(gltf.scene, true);
    if (box.isEmpty()) throw new Error('GLB 没有有效包围盒');
    const size = box.getSize(new THREE.Vector3());
    this.bounds = { min: box.min.toArray(), max: box.max.toArray().map((max) => max - 1) as Box3['max'] };
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer = renderer;
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;

    const scene = new THREE.Scene();
    this.scene = scene;
    this.model = gltf.scene;
    scene.background = new THREE.Color('#141b1f');
    const pmrem = new THREE.PMREMGenerator(renderer);
    try {
      const hdr = await new EXRLoader().loadAsync('/hdri/studio.exr');
      try {
        hdr.mapping = THREE.EquirectangularReflectionMapping;
        this.environment = pmrem.fromEquirectangular(hdr);
      } finally {
        hdr.dispose();
      }
    } catch {
      const room = new RoomEnvironment();
      this.environment = pmrem.fromScene(room, 0.04);
      room.dispose();
    } finally {
      pmrem.dispose();
    }
    scene.environment = this.environment.texture;
    scene.environmentIntensity = 0.6;
    const sun = new THREE.DirectionalLight('#fff0d2', 3.4);
    const center = box.getCenter(new THREE.Vector3());
    sun.position.copy(center).add(new THREE.Vector3(-0.18, 0.73, 0.66).multiplyScalar(Math.max(1, size.length())));
    sun.target.position.copy(center);
    scene.add(sun, sun.target, new THREE.HemisphereLight('#cfe3ff', '#3a2f22', 0.12), gltf.scene);

    let meshes = 0, triangles = 0;
    const positions = new Set<THREE.BufferAttribute | THREE.InterleavedBufferAttribute>();
    const materials = new Map<string, ReturnType<typeof materialInfo>>();
    gltf.scene.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      const geometry = mesh.geometry as THREE.BufferGeometry;
      const position = geometry.attributes.position;
      if (!position) return;
      meshes++;
      triangles += (geometry.index?.count ?? position.count) / 3;
      positions.add(position);
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!materials.has(material.uuid)) materials.set(material.uuid, materialInfo(material as THREE.MeshStandardMaterial, geometry));
      }
    });
    const gl = renderer.getContext();
    document.body.replaceChildren(renderer.domElement);
    return {
      meshes, triangles, vertices: [...positions].reduce((sum, attr) => sum + attr.count, 0), size: size.toArray(),
      materials: [...materials.values()], images: gltf.parser.json.images?.length ?? 0,
      extensions: gltf.parser.json.extensionsUsed ?? [], glError: gl.getError(),
    };
  }

  render(view: string, options: CameraOptions = {}) {
    if (!this.renderer || !this.scene || !this.bounds) throw new Error('先载入 GLB 再渲染');
    const { renderer, scene } = this;
    const { width, height } = renderer.domElement;
    const aspect = width / height;
    const camera = makeCamera(cameraFor(this.bounds, view, { ...options, aspect }), aspect);
    const gl = renderer.getContext();
    const silhouette = new Uint8Array(width * height * 4);
    const background = scene.background;
    scene.background = new THREE.Color(0);
    scene.overrideMaterial = this.mask;
    try {
      renderer.render(scene, camera);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, silhouette);
    } finally {
      scene.overrideMaterial = null;
      scene.background = background;
    }
    renderer.render(scene, camera);
    const pixels = new Uint8Array(silhouette.length);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const error = gl.getError();
    if (error || gl.isContextLost()) throw new Error(`WebGL 回读失败（${error}）`);
    let visible = 0, colored = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (silhouette[i] < 128) continue;
      visible++;
      const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
      const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
      if (max > 48 && max - min > 16) colored++;
    }
    return { view, pixels: width * height, colored, coverage: visible / (width * height), glError: error };
  }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    this.model?.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      geometries.add(mesh.geometry);
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(material);
    });
    for (const material of materials) {
      for (const prop of Object.values(material)) if (prop instanceof THREE.Texture) textures.add(prop);
      material.dispose();
    }
    for (const texture of textures) {
      texture.dispose();
      if (texture.image instanceof ImageBitmap) texture.image.close();
    }
    for (const geometry of geometries) geometry.dispose();
    this.environment?.dispose();
    this.mask.dispose();
    this.renderer?.dispose();
    this.renderer = null;
    this.scene = null;
    this.model = null;
    this.bounds = null;
    this.environment = null;
  }
}

function materialInfo(material: THREE.MeshStandardMaterial, geometry: THREE.BufferGeometry) {
  return {
    name: material.name || '未命名', type: material.type,
    baseColor: Boolean(material.map), emissive: Boolean(material.emissiveMap), normal: Boolean(material.normalMap),
    metallicRoughness: Boolean(material.metalnessMap && material.roughnessMap),
    tangents: Boolean(geometry.attributes.tangent), uvs: Boolean(geometry.attributes.uv), opaque: !material.transparent,
    diffuseTransmissionData: Boolean(material.userData.gltfExtensions?.KHR_materials_diffuse_transmission),
  };
}

export function mountGlbInspector(): void {
  const inspector = new GlbInspector();
  Object.assign(window, { glbInspector: {
    load: (url: string, width: number, height: number) => inspector.load(url, width, height),
    render: (view: string, options?: CameraOptions) => inspector.render(view, options),
    dispose: () => inspector.dispose(),
  } });
}
