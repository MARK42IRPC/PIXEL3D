import * as THREE from 'three';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { MaterialDef } from '../../core/materials';
import { meshWorld } from '../../core/mesher';
import type { VoxelWorld } from '../../core/voxelWorld';
import type { Box3 } from '../geometry';
import { cameraFor, type CameraOptions, type CameraSpec } from '../views';

export type StudioPreset = 'studio' | 'sunset' | 'night' | 'room' | 'none';
export type StudioMode = 'pbr' | 'clay' | 'albedo';

export interface StudioOptions {
  background: string;
  exposure: number;
  environment: number;
  sun: { intensity: number; color: string; azimuth: number; elevation: number } | null;
  ambient: number;
  showGround: boolean;
  toneMapping: 'aces' | 'linear' | 'neutral';
}

/** Fitted cameras are shared by authored project renders and stock GLB readback. */
export function makeCamera(spec: CameraSpec, aspect: number): THREE.Camera {
  const { orthoHeight: h, near, far } = spec;
  const camera = spec.ortho
    ? new THREE.OrthographicCamera(-h * aspect, h * aspect, h, -h, near, far)
    : new THREE.PerspectiveCamera(spec.fov, aspect, near, far);
  camera.position.set(...spec.position);
  camera.up.set(...spec.up);
  camera.lookAt(new THREE.Vector3(...spec.target));
  return camera;
}

/** Owns the scene used by the headless project preview. */
export class StudioRenderer {
  readonly scene = new THREE.Scene();
  readonly renderer: THREE.WebGLRenderer;
  private readonly pmrem: THREE.PMREMGenerator;
  private environmentTarget: THREE.WebGLRenderTarget | null = null;
  private readonly pbr = makePbrMaterial();
  private readonly clay = new THREE.MeshStandardMaterial({ color: '#cfc8ba', roughness: 0.82, vertexColors: true });
  private readonly albedo = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  private readonly silhouette = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  private readonly sun: THREE.DirectionalLight | null;
  private readonly shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.35 }));
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material> | null = null;

  constructor(width: number, height: number, private readonly options: StudioOptions) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = options.toneMapping === 'neutral' ? THREE.NeutralToneMapping
      : options.toneMapping === 'linear' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = options.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.background = new THREE.Color(options.background);
    this.scene.environmentIntensity = options.environment;
    this.scene.add(new THREE.HemisphereLight('#cfe3ff', '#3a2f22', options.ambient));
    this.sun = options.sun ? new THREE.DirectionalLight(options.sun.color, options.sun.intensity) : null;
    if (this.sun) {
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(2048, 2048);
      this.sun.shadow.bias = -0.0006;
      this.sun.shadow.normalBias = 0.03;
      this.scene.add(this.sun, this.sun.target);
    }
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.receiveShadow = true;
    this.shadow.visible = options.showGround && Boolean(this.sun);
    this.scene.add(this.shadow);
  }

  /** The room provides deterministic offline fill when no bundled HDRI is available. */
  async setEnvironment(preset: StudioPreset): Promise<StudioPreset> {
    this.environmentTarget?.dispose();
    this.environmentTarget = null;
    this.scene.environment = null;
    if (preset === 'none') return preset;
    if (preset !== 'room') {
      try {
        const texture = await new EXRLoader().loadAsync(`/hdri/${preset}.exr`);
        try {
          texture.mapping = THREE.EquirectangularReflectionMapping;
          this.environmentTarget = this.pmrem.fromEquirectangular(texture);
        } finally {
          texture.dispose();
        }
        this.scene.environment = this.environmentTarget.texture;
        return preset;
      } catch {
        preset = 'room';
      }
    }
    this.setRoomEnvironment();
    return preset;
  }

  setRoomEnvironment(): void {
    this.environmentTarget?.dispose();
    const room = new RoomEnvironment();
    this.environmentTarget = this.pmrem.fromScene(room, 0.04);
    room.dispose();
    this.scene.environment = this.environmentTarget.texture;
  }

  setWorld(world: VoxelWorld, materialDefs: MaterialDef[], bounds: Box3, mode: StudioMode) {
    const surface = meshWorld(world, { materials: materialDefs, ao: true });
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
    }
    const geometry = new THREE.BufferGeometry();
    const { positions, normals, indices, albedos, colors, metalness, roughness, emissive } = surface;
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    if (mode === 'pbr') {
      const shaded = new Float32Array(albedos.length);
      for (let i = 0; i < shaded.length; i++) shaded[i] = albedos[i] * colors[i];
      geometry.setAttribute('color', new THREE.BufferAttribute(shaded, 3));
      geometry.setAttribute('voxelMetalness', new THREE.BufferAttribute(metalness, 1));
      geometry.setAttribute('voxelRoughness', new THREE.BufferAttribute(roughness, 1));
      geometry.setAttribute('voxelEmission', new THREE.BufferAttribute(emissive, 3));
    } else {
      geometry.setAttribute('color', new THREE.BufferAttribute(mode === 'albedo' ? albedos : colors, 3));
    }
    this.mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry, mode === 'pbr' ? this.pbr : mode === 'clay' ? this.clay : this.albedo);
    this.mesh.castShadow = mode !== 'albedo';
    this.mesh.receiveShadow = mode !== 'albedo';
    this.scene.add(this.mesh);

    const center = new THREE.Vector3(...bounds.min).add(new THREE.Vector3(...bounds.max)).addScalar(1).multiplyScalar(0.5);
    const radius = new THREE.Vector3(...bounds.max).sub(new THREE.Vector3(...bounds.min)).addScalar(1).length() / 2;
    this.shadow.position.set(center.x, bounds.min[1] - 0.03, center.z);
    this.shadow.scale.setScalar(Math.max(radius * 7, 8));
    this.shadow.visible = this.options.showGround && Boolean(this.sun) && mode !== 'albedo';
    if (this.sun && this.options.sun) {
      const azimuth = THREE.MathUtils.degToRad(this.options.sun.azimuth);
      const elevation = THREE.MathUtils.degToRad(this.options.sun.elevation);
      const distance = radius * 4;
      this.sun.position.copy(center).add(new THREE.Vector3(
        Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.sin(azimuth) * Math.cos(elevation),
      ).multiplyScalar(distance));
      this.sun.target.position.copy(center);
      const camera = this.sun.shadow.camera;
      camera.left = camera.bottom = -radius * 1.4;
      camera.right = camera.top = radius * 1.4;
      camera.near = Math.max(0.01, distance - 2 * radius);
      camera.far = distance + 2 * radius;
      camera.updateProjectionMatrix();
    }
    return { quads: surface.quadCount, triangles: indices.length / 3 };
  }

  /** Renders an actual silhouette so black materials or ground shadows cannot fool coverage. */
  capture(view: string, bounds: Box3, options: CameraOptions): HTMLCanvasElement {
    const { width, height } = this.renderer.domElement;
    const aspect = width / height;
    const camera = makeCamera(cameraFor(bounds, view, { ...options, aspect }), aspect);
    const mask = document.createElement('canvas');
    mask.width = width;
    mask.height = height;
    const context = mask.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('无法创建轮廓画布');
    const background = this.scene.background;
    const shadow = this.shadow.visible;
    this.scene.overrideMaterial = this.silhouette;
    this.scene.background = new THREE.Color(0);
    this.shadow.visible = false;
    this.renderer.shadowMap.enabled = false;
    try {
      this.renderer.render(this.scene, camera);
      context.drawImage(this.renderer.domElement, 0, 0);
    } finally {
      this.scene.overrideMaterial = null;
      this.scene.background = background;
      this.shadow.visible = shadow;
      this.renderer.shadowMap.enabled = true;
    }
    this.renderer.render(this.scene, camera);
    this.checkDrawing();
    return mask;
  }

  renderImage(view: string, bounds: Box3, options: CameraOptions = {}): HTMLCanvasElement {
    const canvas = this.renderer.domElement;
    const aspect = canvas.width / canvas.height;
    this.renderer.render(this.scene, makeCamera(cameraFor(bounds, view, { ...options, aspect }), aspect));
    this.checkDrawing();
    return canvas;
  }

  private checkDrawing(): void {
    const gl = this.renderer.getContext();
    const error = gl.getError();
    if (gl.isContextLost() || error) throw new Error(`WebGL 绘制失败（${error}）`);
  }

  dispose(): void {
    this.mesh?.geometry.dispose();
    this.pbr.dispose();
    this.clay.dispose();
    this.albedo.dispose();
    this.silhouette.dispose();
    this.shadow.geometry.dispose();
    this.shadow.material.dispose();
    this.sun?.shadow.dispose();
    this.environmentTarget?.dispose();
    this.pmrem.dispose();
    this.renderer.dispose();
  }
}

/** Base color and AO are linear vertex colors, as in the shared mesher. */
function makePbrMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true });
  const varyings = 'varying vec2 voxelFactors;\nvarying vec3 voxelRadiance;';
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${varyings}\nattribute float voxelMetalness;\nattribute float voxelRoughness;\nattribute vec3 voxelEmission;`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvoxelFactors = vec2(voxelMetalness, voxelRoughness);\nvoxelRadiance = voxelEmission;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${varyings}`)
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = voxelFactors.x;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = voxelFactors.y;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = voxelRadiance;');
  };
  return material;
}
