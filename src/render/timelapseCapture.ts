import { StudioRenderer } from '../agent/render/studio';
import type { Box3 } from '../agent/geometry';
import type { MaterialDef } from '../core/materials';
import { TIMELAPSE_HEIGHT, TIMELAPSE_WIDTH, type TimelapseFrame } from '../core/timelapse';
import type { VoxelWorld } from '../core/voxelWorld';

const FOOTER_HEIGHT = 38;
const EMPTY_BOUNDS: Box3 = { min: [-1, -1, -1], max: [1, 1, 1] };

/** The browser editor and the headless command use the same PNG renderer. */
export class TimelapseCapture {
  private readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D;
  private readonly studio: StudioRenderer;

  constructor() {
    this.canvas.width = TIMELAPSE_WIDTH;
    this.canvas.height = TIMELAPSE_HEIGHT;
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('无法创建延时摄影画布');
    this.context = context;
    this.studio = new StudioRenderer(TIMELAPSE_WIDTH, TIMELAPSE_HEIGHT - FOOTER_HEIGHT, {
      background: '#17232d', exposure: 1.17, environment: 0.95, ambient: 0.42,
      sun: { color: '#fff2dc', intensity: 3.0, azimuth: 70, elevation: 52 },
      showGround: false, toneMapping: 'aces',
    });
    try {
      this.studio.setRoomEnvironment();
    } catch (error) {
      this.studio.dispose();
      throw error;
    }
  }

  capture(world: VoxelWorld, materials: MaterialDef[], caption: string, index: number, focus?: Box3): TimelapseFrame {
    const bounds = world.bounds() ?? focus ?? EMPTY_BOUNDS;
    this.studio.setWorld(world, materials, bounds, 'pbr');
    const image = this.studio.renderImage('isometric', bounds, { focus });
    const { context } = this;
    context.drawImage(image, 0, 0);
    context.fillStyle = '#0d161f';
    context.fillRect(0, image.height, TIMELAPSE_WIDTH, FOOTER_HEIGHT);
    context.fillStyle = '#3c6c77';
    context.fillRect(0, image.height, TIMELAPSE_WIDTH, 1);
    context.font = '16px "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';
    context.textBaseline = 'middle';
    context.fillStyle = '#b5d7dd';
    const line = caption.replace(/\s+/g, ' ').trim().slice(0, 280);
    context.fillText(`${String(index + 1).padStart(3, '0')}  ·  ${line}`, 20, image.height + FOOTER_HEIGHT / 2, TIMELAPSE_WIDTH - 40);
    return { caption: line, png: this.canvas.toDataURL('image/png') };
  }

  dispose(): void {
    this.studio.dispose();
    this.studio.renderer.forceContextLoss();
  }
}
