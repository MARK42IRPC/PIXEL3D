import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CHUNK_SIZE, chunkKey } from '../core/constants';
import { meshChunk, type MeshData } from '../core/mesher';
import type { MaterialDef } from '../core/materials';
import type { VoxelWorld } from '../core/voxelWorld';
import { createSkyTexture } from './skyBackground';
import { isTypingTarget } from './input';
import { RaytraceOverlay, type RaytraceStatus } from './raytrace/RaytraceOverlay';
import { ParticleField, SoundKit } from './feedback';
import { pickGroundPlane } from '../core/ground';
import { ActionCooldown } from '../core/cooldown';
import { SceneEnvironment, type HdriPreset } from './environment';
import {
  DEFAULT_BRUSH,
  brushCells,
  resolveBrushDirection,
  type BrushState,
} from '../core/brush';

export type CameraMode = 'fly' | 'orbit';

export interface VoxelHit {
  x: number;
  y: number;
  z: number;
  normal: [number, number, number];
  material: number;
  distance: number;
}

export interface VoxelRendererEvents {
  onLockChange?: (locked: boolean) => void;
  onHover?: (hit: VoxelHit | null) => void;
  onEdit?: (action: 'place' | 'destroy', x: number, y: number, z: number) => void;
  onCommit?: () => void;
  onCycleHotbar?: (delta: number) => void;
  onPick?: (hit: VoxelHit | null) => void;
  onCameraModeChange?: (mode: CameraMode) => void;
  onInfo?: (info: { triangles: number; chunks: number; fps: number }) => void;
  onRaytraceStatus?: (status: RaytraceStatus) => void;
  onNotice?: (message: string) => void;
  onFeedback?: (feedback: { sound: boolean; particles: boolean }) => void;
  /** Cells the current brush would write for an anchor cell, mirroring included. */
  previewCells?: (x: number, y: number, z: number) => Array<[number, number, number]>;
}

export interface VoxelRendererOptions extends VoxelRendererEvents {
  world: VoxelWorld;
  materials: MaterialDef[];
  hotbarMaterial: () => number;
}

interface ChunkView {
  mesh: THREE.Mesh;
  materials: THREE.MeshStandardMaterial[];
}

const REBUILD_BUDGET = 4;
const REACH = 64;
const MAX_PITCH = Math.PI / 2 - 0.01;

export class VoxelRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly orbit: OrbitControls;
  readonly canvas: HTMLCanvasElement;
  readonly raytrace: RaytraceOverlay;
  readonly sceneHost: HTMLElement;

  private container: HTMLElement;
  private world: VoxelWorld;
  private materials: MaterialDef[];
  private hotbarMaterial: () => number;
  private events: VoxelRendererEvents;
  private chunkViews = new Map<string, ChunkView>();
  private dirty = new Set<string>();
  private materialCache = new Map<number, THREE.MeshStandardMaterial>();
  private highlight: THREE.LineSegments;
  private ghost: THREE.Mesh;
  private ghostMaterial: THREE.MeshBasicMaterial;
  private previewGroup: THREE.Group;
  private previewMaterial: THREE.MeshBasicMaterial;
  private previewGeometry: THREE.BoxGeometry;
  private previewKey = '';
  private brush: BrushState = { ...DEFAULT_BRUSH };
  private sun: THREE.DirectionalLight;
  private resizeObserver: ResizeObserver;
  private mode: CameraMode = 'fly';
  private raf = 0;
  private last = 0;
  private dragging: 'place' | 'destroy' | null = null;
  private lastEditKey = '';
  private hovered: VoxelHit | null = null;
  private keys = new Set<string>();
  private velocity = new THREE.Vector3();
  private verticalVelocity = 0;
  private yaw = 0;
  private pitch = 0;
  private disposed = false;
  private frameCount = 0;
  private fpsTime = 0;
  private unbindInput: () => void = () => {};
  private renderMode: 'raster' | 'raytracing' = 'raster';
  private orbitDragging = false;
  private particles = new ParticleField();
  private sounds = new SoundKit();
  private editCooldown = new ActionCooldown(140);
  private strokeCooldown = new ActionCooldown(140);
  private soundEnabled = true;
  private particlesEnabled = true;
  private controlsEnabled = true;
  private appliedEdits = 0;
  private environment: SceneEnvironment;
  private raytraceSceneDirty = false;
  private raytraceRefreshAt = 0;

  constructor(container: HTMLElement, options: VoxelRendererOptions) {
    this.container = container;
    this.sceneHost = container;
    this.world = options.world;
    this.materials = options.materials;
    this.hotbarMaterial = options.hotbarMaterial;
    this.events = options;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'voxel-canvas';
    this.canvas.tabIndex = 0;
    container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    this.scene.background = createSkyTexture();
    this.scene.fog = new THREE.Fog('#11161b', 95, 260);

    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 1200);
    this.camera.position.set(18, 14, 22);
    this.camera.lookAt(new THREE.Vector3(0, 2.5, 0));
    const initialEuler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.yaw = initialEuler.y;
    this.pitch = initialEuler.x;

    this.orbit = new OrbitControls(this.camera, this.canvas);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.target.set(0, 3, 0);
    this.orbit.enabled = false;

    this.environment = new SceneEnvironment(this.scene, this.renderer);

    this.sun = new THREE.DirectionalLight('#ffe9c9', 4.2);
    this.sun.position.set(34, 52, 18);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 240;
    this.sun.shadow.camera.left = -95;
    this.sun.shadow.camera.right = 95;
    this.sun.shadow.camera.top = 95;
    this.sun.shadow.camera.bottom = -95;
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun);
    this.scene.add(new THREE.HemisphereLight('#9fc4ff', '#3b2c1c', 0.42));

    // A cool rim light separates the far edge of the model from the background.
    const rim = new THREE.DirectionalLight('#8fb4ff', 1.1);
    rim.position.set(-32, 18, -30);
    this.scene.add(rim);

    // Keep the build plane wire-only. A filled plane at y=0 z-fights with the
    // top faces of voxels in the y=-1 layer and causes visible shimmering.
    const grid = new THREE.GridHelper(240, 240, '#252a30', '#171b1f');
    grid.position.y = 0.002;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.28;
    this.scene.add(grid);

    this.highlight = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
      new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.72 }),
    );
    this.highlight.visible = false;
    this.scene.add(this.highlight);

    this.ghostMaterial = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    this.ghost = new THREE.Mesh(new THREE.BoxGeometry(1.006, 1.006, 1.006), this.ghostMaterial);
    this.ghost.visible = false;
    this.scene.add(this.ghost);

    // Multi-cell stamps pool their preview boxes in one group, so a 32³ brush
    // does not allocate a mesh per cell every time the crosshair moves.
    this.previewMaterial = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    this.previewGeometry = new THREE.BoxGeometry(1.002, 1.002, 1.002);
    this.previewGroup = new THREE.Group();
    this.previewGroup.visible = false;
    this.scene.add(this.previewGroup);
    this.particles.group.renderOrder = 2;
    this.scene.add(this.particles.group);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.raytrace = new RaytraceOverlay(container, {
      camera: this.camera,
      world: this.world,
      materials: this.materials,
      width: Math.max(1, container.clientWidth),
      height: Math.max(1, container.clientHeight),
    });
    this.raytrace.setStatusListener((status) => {
      this.events.onRaytraceStatus?.(status);
    });
    this.raytrace.setActive(false);
    this.bindInput();
    this.refreshAll();
    void this.environment.setPreset('studio');
    this.animate(0);
  }

  get cameraMode(): CameraMode {
    return this.mode;
  }

  get pointerLocked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  requestLock(): void {
    if (this.mode !== 'fly' || this.pointerLocked) return;
    this.sounds.unlock();
    void this.canvas.requestPointerLock();
  }

  releaseLock(): void {
    if (this.pointerLocked) document.exitPointerLock();
  }

  setWorld(world: VoxelWorld): void {
    this.world = world;
    this.raytrace.setScene(world, this.materials);
    this.raytraceSceneDirty = false;
    this.refreshAll();
  }

  setMaterials(materials: MaterialDef[]): void {
    this.materials = materials;
    this.raytrace.setMaterials(materials);
    this.raytraceSceneDirty = false;
    for (const [id, cached] of this.materialCache) {
      const source = materials.find((material) => material.id === id);
      if (source) applyMaterial(cached, source);
    }
    this.updateGhost();
  }

  setCameraMode(mode: CameraMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (mode === 'fly') {
      this.orbit.enabled = false;
      const direction = new THREE.Vector3();
      this.camera.getWorldDirection(direction);
      this.orbit.target.copy(this.camera.position).addScaledVector(direction, 12);
      const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
      this.yaw = euler.y;
      this.pitch = euler.x;
      this.canvas.focus();
    } else {
      if (this.pointerLocked) document.exitPointerLock();
      this.setHovered(null);
      this.orbit.enabled = true;
      this.orbit.target.copy(this.camera.position).add(
        new THREE.Vector3(0, 0, -12).applyQuaternion(this.camera.quaternion),
      );
      this.orbit.update();
    }
    this.events.onCameraModeChange?.(mode);
  }

  setRenderMode(mode: 'raster' | 'raytracing'): void {
    if (mode === 'raytracing') {
      // The preview is a snapshot of the world. Rebuild it on entry so edits
      // made in raster mode appear instead of the previous/empty scene.
      this.raytrace.setScene(this.world, this.materials);
    }
    this.renderMode = mode;
    this.raytraceSceneDirty = false;
    this.setHovered(null);
    this.raytrace.setActive(mode === 'raytracing');
  }

  setEnvironment(preset: HdriPreset): void {
    void this.environment.setPreset(preset);
  }

  get renderModeValue(): 'raster' | 'raytracing' {
    return this.renderMode;
  }


  focus(point: [number, number, number], distance = 34): void {
    this.camera.position.set(point[0] + distance * 0.7, point[1] + distance * 0.55, point[2] + distance);
    this.camera.lookAt(new THREE.Vector3(...point));
    this.orbit.target.set(...point);
    if (this.mode === 'orbit') {
      this.orbit.update();
    } else {
      const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
      this.yaw = euler.y;
      this.pitch = euler.x;
    }
  }

  pickCenter(): VoxelHit | null {
    return this.pick();
  }

  refreshAll(): void {
    for (const view of this.chunkViews.values()) {
      this.scene.remove(view.mesh);
      view.mesh.geometry.dispose();
      for (const material of view.materials) material.dispose();
    }
    this.chunkViews.clear();
    this.dirty.clear();
    for (const chunk of this.world.chunks.values()) {
      this.dirty.add(chunkKey(chunk.cx, chunk.cy, chunk.cz));
    }
    this.lastEditKey = '';
    this.raytrace.setScene(this.world, this.materials);
    this.raytraceSceneDirty = false;
    this.flushDirty(true);
    this.updateGhost();
  }

  markDirty(x: number, y: number, z: number): void {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    this.dirty.add(chunkKey(cx, cy, cz));
    const lx = ((x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const ly = ((y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const lz = ((z % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    if (lx === 0) this.dirty.add(chunkKey(cx - 1, cy, cz));
    if (lx === CHUNK_SIZE - 1) this.dirty.add(chunkKey(cx + 1, cy, cz));
    if (ly === 0) this.dirty.add(chunkKey(cx, cy - 1, cz));
    if (ly === CHUNK_SIZE - 1) this.dirty.add(chunkKey(cx, cy + 1, cz));
    if (lz === 0) this.dirty.add(chunkKey(cx, cy, cz - 1));
    if (lz === CHUNK_SIZE - 1) this.dirty.add(chunkKey(cx, cy, cz + 1));
    if (this.renderMode === 'raytracing') this.raytraceSceneDirty = true;
  }

  updateGhost(): void {
    if (!this.hovered || this.mode !== 'fly') {
      this.ghost.visible = false;
      this.previewGroup.visible = false;
      this.previewKey = '';
      return;
    }
    const source = this.materials.find((material) => material.id === this.hotbarMaterial());
    const color = source?.baseColor ?? '#ffffff';
    this.ghostMaterial.color.setStyle(color, THREE.SRGBColorSpace);
    this.previewMaterial.color.setStyle(color, THREE.SRGBColorSpace);
    const [nx, ny, nz] = this.hovered.normal;

    if (this.brush.shape === 'single' || !this.events.previewCells) {
      this.previewGroup.visible = false;
      this.previewKey = '';
      this.ghost.position.set(
        this.hovered.x + 0.5 + nx,
        this.hovered.y + 0.5 + ny,
        this.hovered.z + 0.5 + nz,
      );
      this.ghost.visible = true;
      return;
    }

    // Multi-cell stamp, anchored where a right click would write.
    this.ghost.visible = false;
    const ax = this.hovered.x + nx;
    const ay = this.hovered.y + ny;
    const az = this.hovered.z + nz;
    const { axis, sign } = resolveBrushDirection(this.brush, this.hovered.normal);
    const cells = this.events.previewCells(ax, ay, az);
    const key = this.brush.shape + '|' + this.brush.anchor + '|' + this.brush.size + '|'
      + axis + '|' + sign + '|' + ax + ',' + ay + ',' + az + '|' + cells.length;
    if (key === this.previewKey) return;
    this.previewKey = key;
    this.rebuildPreview(cells);
  }

  /** Rebuilds the stamp preview, sharing one geometry across every box. */
  private rebuildPreview(cells: Array<[number, number, number]>): void {
    this.previewGroup.clear();
    // Very large stamps thin out the preview so the ghost stays cheap; the
    // actual build still covers every cell.
    const cap = 4096;
    const step = cells.length > cap ? Math.ceil(cells.length / cap) : 1;
    for (let index = 0; index < cells.length; index += step) {
      const [x, y, z] = cells[index];
      const mesh = new THREE.Mesh(this.previewGeometry, this.previewMaterial);
      mesh.position.set(x + 0.5, y + 0.5, z + 0.5);
      this.previewGroup.add(mesh);
    }
    this.previewGroup.visible = this.previewGroup.children.length > 0;
  }

  setBrush(brush: BrushState): void {
    this.brush = { ...brush };
    this.previewKey = '';
    this.updateGhost();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.unbindInput();
    this.raytrace.dispose();
    this.particles.dispose();
    this.sounds.dispose();
    this.orbit.dispose();
    this.environment.dispose();
    for (const view of this.chunkViews.values()) {
      this.scene.remove(view.mesh);
      view.mesh.geometry.dispose();
    }
    this.previewGeometry.dispose();
    this.previewMaterial.dispose();
    this.previewGroup.clear();
    for (const material of this.materialCache.values()) material.dispose();
    this.materialCache.clear();
    if (this.scene.background instanceof THREE.Texture) this.scene.background.dispose();
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
        object.geometry.dispose();
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
        else object.material.dispose();
      }
    });
    this.renderer.dispose();
    this.canvas.remove();
  }

  private flushDirty(all = false): void {
    let budget = all ? Infinity : REBUILD_BUDGET;
    for (const key of Array.from(this.dirty)) {
      if (budget <= 0) break;
      this.dirty.delete(key);
      this.rebuildChunk(key);
      budget -= 1;
    }
    if (all) this.dirty.clear();
  }

  private rebuildChunk(key: string): void {
    const [cx, cy, cz] = key.split(',').map(Number);
    const existing = this.chunkViews.get(key);
    const chunk = this.world.getChunk(cx, cy, cz);
    if (!chunk) {
      this.removeChunkView(key);
      return;
    }
    const data = meshChunk(this.world, cx, cy, cz, { materials: this.materials });
    if (data.groups.length === 0) {
      this.removeChunkView(key);
      return;
    }
    const geometry = buildGeometry(data);
    const materials = data.groups.map((group) => this.materialFor(group.material));
    if (existing) {
      existing.mesh.geometry.dispose();
      existing.mesh.geometry = geometry;
      existing.mesh.material = materials;
      existing.materials = materials;
      return;
    }
    const mesh = new THREE.Mesh(geometry, materials);
    mesh.position.set(cx * CHUNK_SIZE, cy * CHUNK_SIZE, cz * CHUNK_SIZE);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.scene.add(mesh);
    this.chunkViews.set(key, { mesh, materials });
  }

  private removeChunkView(key: string): void {
    const existing = this.chunkViews.get(key);
    if (!existing) return;
    this.scene.remove(existing.mesh);
    existing.mesh.geometry.dispose();
    this.chunkViews.delete(key);
  }

  private materialFor(id: number): THREE.MeshStandardMaterial {
    const cached = this.materialCache.get(id);
    const source = this.materials.find((material) => material.id === id);
    if (cached) {
      if (source) applyMaterial(cached, source);
      return cached;
    }
    const material = new THREE.MeshStandardMaterial({ vertexColors: true });
    applyVoxelShader(material);
    if (source) applyMaterial(material, source);
    this.materialCache.set(id, material);
    return material;
  }

  private resize(): void {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.raytrace?.setSize(width, height);
  }

  private animate = (time: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.animate);
    const delta = this.last ? Math.min((time - this.last) / 1000, 0.1) : 0;
    this.last = time;

    if (this.mode === 'fly') this.updateFly(delta);
    else this.orbit.update();

    if (this.renderMode === 'raytracing') {
      if (this.raytraceSceneDirty && time - this.raytraceRefreshAt >= 120) {
        this.raytraceSceneDirty = false;
        this.raytraceRefreshAt = time;
        this.raytrace.setScene(this.world, this.materials);
      }
      this.raytrace.notifyCameraChanged();
    }

    this.flushDirty();
    this.particles.update(delta);
    this.renderer.render(this.scene, this.camera);

    this.frameCount += 1;
    this.fpsTime += delta;
    if (this.fpsTime >= 0.5) {
      this.events.onInfo?.({
        triangles: this.renderer.info.render.triangles,
        chunks: this.chunkViews.size,
        fps: Math.round(this.frameCount / this.fpsTime),
      });
      this.frameCount = 0;
      this.fpsTime = 0;
    }
  };

  private updateFly(delta: number): void {
    const dt = Math.min(delta, 0.1);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
    forward.normalize();
    const right = new THREE.Vector3(1, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
    const target = new THREE.Vector3();
    if (this.keys.has('KeyW')) target.add(forward);
    if (this.keys.has('KeyS')) target.sub(forward);
    if (this.keys.has('KeyD')) target.add(right);
    if (this.keys.has('KeyA')) target.sub(right);
    if (target.lengthSq() > 0) target.normalize();
    let vertical = 0;
    if (this.keys.has('Space')) vertical += 1;
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) vertical -= 1;
    const boost = this.keys.has('ControlLeft') || this.keys.has('ControlRight') ? 3.5 : 1;
    const desired = target.multiplyScalar(9 * boost);
    const smoothing = 1 - Math.exp(-12 * dt);
    this.velocity.lerp(desired, smoothing);
    this.verticalVelocity += (vertical * 9 * boost - this.verticalVelocity) * smoothing;
    this.camera.position.addScaledVector(this.velocity, dt);
    this.camera.position.y += this.verticalVelocity * dt;
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
  }

  private setHovered(hit: VoxelHit | null): void {
    const previous = this.hovered;
    this.hovered = hit;
    if (!hit) {
      this.highlight.visible = false;
      this.ghost.visible = false;
      if (previous) this.events.onHover?.(null);
      return;
    }
    this.highlight.visible = hit.material > 0;
    this.highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    this.updateGhost();
    if (
      !previous ||
      previous.x !== hit.x ||
      previous.y !== hit.y ||
      previous.z !== hit.z ||
      previous.normal.join() !== hit.normal.join()
    ) {
      this.events.onHover?.(hit);
    }
  }

  private pick(): VoxelHit | null {
    const origin = this.camera.position;
    const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const ox = origin.x, oy = origin.y, oz = origin.z;
    const dx = direction.x, dy = direction.y, dz = direction.z;
    let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX === 0 ? Infinity : Math.abs(1 / dx);
    const tDeltaY = stepY === 0 ? Infinity : Math.abs(1 / dy);
    const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(1 / dz);
    let tMaxX = stepX === 0 ? Infinity : ((stepX > 0 ? x + 1 : x) - ox) / dx;
    let tMaxY = stepY === 0 ? Infinity : ((stepY > 0 ? y + 1 : y) - oy) / dy;
    let tMaxZ = stepZ === 0 ? Infinity : ((stepZ > 0 ? z + 1 : z) - oz) / dz;
    let normal: [number, number, number] = [0, 0, 0];
    let distance = 0;
    while (distance <= REACH) {
      const material = this.world.get(x, y, z);
      if (material !== 0) return { x, y, z, normal, material, distance };
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX; distance = tMaxX; tMaxX += tDeltaX; normal = [-stepX, 0, 0];
      } else if (tMaxY < tMaxZ) {
        y += stepY; distance = tMaxY; tMaxY += tDeltaY; normal = [0, -stepY, 0];
      } else {
        z += stepZ; distance = tMaxZ; tMaxZ += tDeltaZ; normal = [0, 0, -stepZ];
      }
    }
    return this.pickGround();
  }

  private pickGround(): VoxelHit | null {
    const origin = this.camera.position;
    const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const hit = pickGroundPlane(
      [origin.x, origin.y, origin.z],
      [direction.x, direction.y, direction.z],
      REACH,
    );
    if (!hit) return null;
    return {
      x: hit.x,
      y: hit.y,
      z: hit.z,
      normal: [0, 1, 0],
      material: 0,
      distance: hit.distance,
    };
  }

  private applyEdit(action: 'place' | 'destroy'): void {
    if (!this.strokeCooldown.tryConsume(action)) return;
    const hit = this.pick();
    if (!hit) return;
    if (action === 'destroy' && hit.material === 0) return;
    let x = hit.x, y = hit.y, z = hit.z;
    if (action === 'place') {
      const [nx, ny, nz] = hit.normal;
      x += nx; y += ny; z += nz;
      // A stamp may still have free cells to fill when its anchor is occupied,
      // so only a single-cell brush is blocked outright.
      if (this.brush.shape === 'single' && this.world.get(x, y, z) !== 0) return;
    }
    const key = `${action}:${x},${y},${z}`;
    if (key === this.lastEditKey) return;
    this.lastEditKey = key;
    this.events.onEdit?.(action, x, y, z);
    this.appliedEdits += 1;
    this.emitEditFeedback(action, x, y, z, hit.material);
    this.setHovered(this.pick());
  }

  private emitEditFeedback(action: 'place' | 'destroy', x: number, y: number, z: number, hitMaterial: number): void {
    const source = this.materials.find((material) => material.id === hitMaterial)
      ?? this.materials.find((material) => material.id === this.hotbarMaterial());
    const color = new THREE.Color();
    color.setStyle(source?.baseColor ?? '#ffffff', THREE.SRGBColorSpace);

    if (this.soundEnabled) this.sounds.play(action);
    if (this.particlesEnabled) {
      this.particles.burst([x + 0.5, y + 0.5, z + 0.5], color, action === 'destroy' ? 26 : 14);
    }
  }

  setEditCooldown(ms: number): void {
    this.editCooldown.setDuration(ms);
    this.strokeCooldown.setDuration(ms);
  }

  get editCooldownMs(): number {
    return this.editCooldown.duration;
  }

  get editCount(): number {
    return this.appliedEdits;
  }

  setSoundEnabled(enabled: boolean): void {
    this.soundEnabled = enabled;
    this.sounds.setEnabled(enabled);
  }

  setParticlesEnabled(enabled: boolean): void {
    this.particlesEnabled = enabled;
    if (!enabled) this.particles.clear();
  }

  setControlsEnabled(enabled: boolean): void {
    if (this.controlsEnabled === enabled) return;
    this.controlsEnabled = enabled;
    if (!enabled) {
      if (this.pointerLocked) document.exitPointerLock();
      this.keys.clear();
      this.velocity.set(0, 0, 0);
      this.verticalVelocity = 0;
      this.dragging = null;
      this.setHovered(null);
    }
  }

  private bindInput(): void {
    const canvas = this.canvas;
    let pressButton = -1;
    let pressX = 0;
    let pressY = 0;
    let pressMoved = 0;

    const onMouseDown = (event: MouseEvent) => {
      if (!this.controlsEnabled) return;
      if (this.mode !== 'fly') return;
      if (!this.pointerLocked) {
        if (event.button === 0) {
          this.requestLock();
          event.preventDefault();
        }
        return;
      }
      event.preventDefault();
      pressButton = event.button;
      pressX = event.clientX;
      pressY = event.clientY;
      pressMoved = 0;

      if (event.button === 0) {
        if (!this.editCooldown.tryConsume('destroy')) return;
        this.dragging = 'destroy';
        this.lastEditKey = '';
        this.applyEdit('destroy');
      } else if (event.button === 2) {
        if (!this.editCooldown.tryConsume('place')) return;
        this.dragging = 'place';
        this.lastEditKey = '';
        this.applyEdit('place');
      }
    };
    const onMouseUp = (event: MouseEvent) => {
      if (!this.controlsEnabled) {
        pressButton = -1;
        return;
      }
      if (this.mode !== 'fly') {
        pressButton = -1;
        return;
      }
      if (pressButton === -1) return;
      const button = pressButton;
      const moved = pressMoved;
      pressButton = -1;

      if (button === 1 && moved < 4) {
        this.events.onPick?.(this.pick());
        return;
      }
      if (this.dragging) {
        this.dragging = null;
        this.lastEditKey = '';
        this.events.onCommit?.();
      }
    };
    const onMouseMove = (event: MouseEvent) => {
      if (!this.controlsEnabled) return;
      if (this.mode !== 'fly') return;
      if (pressButton !== -1) {
        pressMoved += Math.abs(event.movementX) + Math.abs(event.movementY);
      }
      if (this.pointerLocked) {
        this.yaw -= event.movementX * 0.0022;
        this.pitch -= event.movementY * 0.0022;
        this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch));
      }
      if (this.dragging) this.applyEdit(this.dragging);
      this.setHovered(this.pick());
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!this.controlsEnabled) return;
      if (isTypingTarget(event.target)) return;
      if (this.mode !== 'fly') return;
      this.keys.add(event.code);
      if (event.code === 'AltLeft' || event.code === 'AltRight') {
        // Browsers reserve Esc for exiting pointer lock; Alt is our own escape
        // hatch so the toolbar stays reachable while flying.
        if (this.pointerLocked) {
          document.exitPointerLock();
          event.preventDefault();
        }
      }
      if (event.code === 'Space' && this.pointerLocked) event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent) => this.keys.delete(event.code);
    const onBlur = () => this.keys.clear();
    const onWheel = (event: WheelEvent) => {
      if (this.mode !== 'fly' || !this.pointerLocked) return;
      event.preventDefault();
      this.events.onCycleHotbar?.(event.deltaY > 0 ? 1 : -1);
    };
    const onLockChange = () => {
      this.keys.clear();
      this.velocity.set(0, 0, 0);
      if (!this.pointerLocked) {
        this.dragging = null;
        this.setHovered(null);
      }
      this.events.onLockChange?.(this.pointerLocked);
    };
    const onContextMenu = (event: Event) => event.preventDefault();
    const onAuxClick = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };

    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('pointerlockchange', onLockChange);
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('auxclick', onAuxClick);

    this.unbindInput = () => {
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      canvas.removeEventListener('wheel', onWheel);
      document.removeEventListener('pointerlockchange', onLockChange);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('auxclick', onAuxClick);
    };
  }
}

function applyMaterial(target: THREE.MeshStandardMaterial, source: MaterialDef): void {
  // Per-voxel appearance is supplied by geometry attributes. Keeping the
  // material factors neutral prevents base color, AO and emission twice.
  target.color.setRGB(1, 1, 1);
  target.metalness = 1;
  target.roughness = 1;
  target.emissive.setRGB(0, 0, 0);
  target.emissiveIntensity = 0;
  target.name = source.name;
}

/**
 * lights_fragment_begin with a wrapped-diffuse add-on after every direct light.
 * A translucent voxel keeps a soft glow past its terminator instead of going
 * flat black, which is what the CPU tracer's wrapDiffuse() does too.
 */
const SUBSURFACE_LIGHTING_CHUNK = (() => {
  const RE_DIRECT = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, '
    + 'geometryClearcoatNormal, material, reflectedLight );';
  const WRAP = [
    'if ( vVoxelSubsurface > 0.0 ) {',
    '  float voxelNdotL = dot( geometryNormal, directLight.direction );',
    '  float voxelWrap = ( voxelNdotL + vVoxelSubsurface ) / ( 1.0 + vVoxelSubsurface ) * 0.7',
    '    + max( voxelNdotL, 0.0 ) * 0.3;',
    '  float voxelExtra = max( voxelWrap - max( voxelNdotL, 0.0 ), 0.0 );',
    '  reflectedLight.directDiffuse += directLight.color * BRDF_Lambert( material.diffuseColor )',
    '    * voxelExtra * vVoxelSubsurface;',
    '}',
  ].join( '\n' );
  return THREE.ShaderChunk.lights_fragment_begin
    .split(RE_DIRECT)
    .join(RE_DIRECT + '\n' + WRAP + '\n');
})();

function applyVoxelShader(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aAlbedo;
        attribute float aMetalness;
        attribute float aRoughness;
        attribute vec3 aEmissive;
        attribute float aSubsurface;
        varying vec3 vVoxelAlbedo;
        varying float vVoxelMetalness;
        varying float vVoxelRoughness;
        varying vec3 vVoxelEmissive;
        varying float vVoxelSubsurface;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vVoxelAlbedo = aAlbedo;
        vVoxelMetalness = aMetalness;
        vVoxelRoughness = aRoughness;
        vVoxelEmissive = aEmissive;
        vVoxelSubsurface = aSubsurface;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vVoxelAlbedo;
        varying float vVoxelMetalness;
        varying float vVoxelRoughness;
        varying vec3 vVoxelEmissive;
        varying float vVoxelSubsurface;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb *= vVoxelAlbedo;`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        'float metalnessFactor = vVoxelMetalness;',
      )
      .replace(
        '#include <roughnessmap_fragment>',
        'float roughnessFactor = vVoxelRoughness;',
      )
      .replace(
        '#include <emissivemap_fragment>',
        'totalEmissiveRadiance = vVoxelEmissive;',
      )
      // Subsurface: wrap the diffuse terminator so thin materials keep a soft
      // glow on their shadow side. The wrapped term is additive on top of the
      // regular Lambert response, mirroring wrapDiffuse() on the CPU side.
      .replace(
        '#include <lights_fragment_begin>',
        SUBSURFACE_LIGHTING_CHUNK,
      );
  };
  material.customProgramCacheKey = () => 'pixel3d-voxel-appearance-v2';
}

function buildGeometry(data: MeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geometry.setAttribute('aAlbedo', new THREE.BufferAttribute(data.albedos, 3));
  geometry.setAttribute('aMetalness', new THREE.BufferAttribute(data.metalness, 1));
  geometry.setAttribute('aRoughness', new THREE.BufferAttribute(data.roughness, 1));
  geometry.setAttribute('aEmissive', new THREE.BufferAttribute(data.emissive, 3));
  geometry.setAttribute('aSubsurface', new THREE.BufferAttribute(data.subsurface, 1));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  data.groups.forEach((group, index) => geometry.addGroup(group.start, group.count, index));
  geometry.computeBoundingSphere();
  return geometry;
}




