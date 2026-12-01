import * as THREE from 'three';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export type HdriPreset = 'studio' | 'sunset' | 'night' | 'room';

export interface HdriOption {
  id: HdriPreset;
  label: string;
  description: string;
  url?: string;
}

export const HDRI_OPTIONS: HdriOption[] = [
  {
    id: 'studio',
    label: '摄影棚',
    description: 'Blender 自带 · 中性棚拍光',
    url: '/hdri/studio.exr',
  },
  {
    id: 'sunset',
    label: '日落',
    description: 'Blender 自带 · 暖色低角度光',
    url: '/hdri/sunset.exr',
  },
  {
    id: 'night',
    label: '夜景',
    description: 'Blender 自带 · 冷色低照度',
    url: '/hdri/night.exr',
  },
  {
    id: 'room',
    label: '内置',
    description: '程序化 RoomEnvironment 回退',
  },
];

export interface EnvironmentController {
  setPreset(preset: HdriPreset): Promise<void>;
  getPreset(): HdriPreset;
  dispose(): void;
}

/**
 * Owns the scene background and PMREM environment. Blender's bundled world
 * HDRIs are CC0; the procedural room remains the offline-safe fallback.
 */
export class SceneEnvironment implements EnvironmentController {
  private readonly scene: THREE.Scene;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly roomTexture: THREE.Texture;
  private readonly loader = new EXRLoader();
  private readonly cache = new Map<HdriPreset, THREE.Texture>();
  private readonly backgroundCache = new Map<HdriPreset, THREE.Texture>();
  private preset: HdriPreset = 'studio';
  private disposed = false;
  private requestId = 0;
  private fallbackSky: THREE.Texture | null = null;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.roomTexture = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.fallbackSky = createFallbackSky();
    this.applyTexture(this.roomTexture, this.fallbackSky);
  }

  getPreset(): HdriPreset {
    return this.preset;
  }

  async setPreset(preset: HdriPreset): Promise<void> {
    if (this.disposed) return;
    const id = ++this.requestId;
    this.preset = preset;
    if (preset === 'room') {
      this.applyTexture(this.roomTexture, this.fallbackSky);
      return;
    }
    const option = HDRI_OPTIONS.find((item) => item.id === preset);
    if (!option?.url) {
      this.applyTexture(this.roomTexture, this.fallbackSky);
      return;
    }
    const cached = this.cache.get(preset);
    if (cached) {
      this.applyTexture(cached, this.backgroundCache.get(preset) ?? null);
      return;
    }
    try {
      const texture = await this.loader.loadAsync(option.url);
      if (this.disposed || id !== this.requestId) {
        texture.dispose();
        return;
      }
      texture.mapping = THREE.EquirectangularReflectionMapping;
      texture.colorSpace = THREE.LinearSRGBColorSpace;
      const target = this.pmrem.fromEquirectangular(texture);
      const background = texture.clone();
      background.mapping = THREE.EquirectangularReflectionMapping;
      background.needsUpdate = true;
      this.cache.set(preset, target.texture);
      this.backgroundCache.set(preset, background);
      texture.dispose();
      this.applyTexture(target.texture, background);
    } catch (error) {
      if (this.disposed || id !== this.requestId) return;
      console.warn('[PIXEL3D] HDR 加载失败，使用内置环境', error);
      this.preset = 'room';
      this.applyTexture(this.roomTexture, this.fallbackSky);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const texture of this.cache.values()) texture.dispose();
    for (const texture of this.backgroundCache.values()) texture.dispose();
    this.cache.clear();
    this.backgroundCache.clear();
    this.roomTexture.dispose();
    this.fallbackSky?.dispose();
    this.fallbackSky = null;
    this.pmrem.dispose();
  }

  private applyTexture(environment: THREE.Texture, background: THREE.Texture | null): void {
    this.scene.environment = environment;
    this.scene.environmentIntensity = 0.55;
    if (background) {
      this.scene.background = background;
      this.scene.backgroundIntensity = background === this.fallbackSky ? 1 : 0.6;
      this.scene.backgroundBlurriness = 0.06;
    } else {
      this.scene.background = createFallbackSky();
      this.scene.backgroundIntensity = 1;
      this.scene.backgroundBlurriness = 0;
    }
  }
}

function createFallbackSky(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (context) {
    const gradient = context.createLinearGradient(0, 0, 0, 256);
    gradient.addColorStop(0, '#1b232c');
    gradient.addColorStop(0.55, '#12171c');
    gradient.addColorStop(1, '#0b0d10');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 4, 256);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}
