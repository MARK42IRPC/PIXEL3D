import {
  BRUSH_ANCHORS,
  BRUSH_DIRECTIONS,
  BRUSH_SHAPES,
  brushDirectionIndex,
  DEFAULT_BRUSH,
  brushCellCount,
  brushCells,
  brushSummary,
  clampBrushSize,
  resolveBrushDirection,
  type BrushAnchor,
  type BrushAxis,
  type BrushShape,
  type BrushSign,
  type BrushState,
} from '../core/brush';
import { HISTORY_LIMIT, History, type VoxelChange } from '../core/history';
import {
  EMISSIVE_INTENSITY_MAX,
  HOTBAR_SIZE,
  clamp01,
  clampNumber,
  cloneMaterial,
  createDefaultHotbar,
  createDefaultMaterials,
  createZeroRandomization,
  sanitizeRandomization,
  type HotbarState,
  type MaterialDef,
  type MaterialRandomization,
} from '../core/materials';
import { emptyProject, parseProject, serializeProject, type ProjectData } from '../core/serialize';
import type { VoxelWorld } from '../core/voxelWorld';
import type { TimelapseFrame } from '../core/timelapse';
import { TimelapseCapture } from '../render/timelapseCapture';
import { buildDemoScene } from './demo';
import { VoxelRenderer, type CameraMode, type VoxelHit, type VoxelRendererOptions } from '../render/VoxelRenderer';
import type { HdriPreset } from '../render/environment';
import { NO_MIRROR, mirrorPositions, type MirrorAxes } from '../core/mirror';
import {
  AUTOSAVE_INTERVAL_MS,
  deleteAutosave,
  readAllAutosaves,
  readAutosave,
  writeAutosave,
  type AutosaveEntry,
} from '../core/autosave';

export type RenderMode = 'raster' | 'raytracing';
export interface EditOptions { capture?: boolean }

export type MaterialPatch = Partial<Omit<MaterialDef, 'id' | 'randomization'>> & {
  randomization?: Partial<MaterialRandomization>;
};

export interface EditorSnapshot {
  ready: boolean;
  locked: boolean;
  inventoryOpen: boolean;
  cameraMode: CameraMode;
  renderMode: RenderMode;
  raytrace: { samples: number; target: number; scale: number; ms: number; message?: string } | null;
  raytraceBackend: 'gpu' | 'cpu' | 'starting' | null;
  soundEnabled: boolean;
  particlesEnabled: boolean;
  editCooldownMs: number;
  hdri: HdriPreset;
  mirror: MirrorAxes;
  projectName: string;
  materials: MaterialDef[];
  hotbar: HotbarState;
  activeMaterial: MaterialDef;
  hovered: VoxelHit | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Build tool state, mirrored into the HUD and the L size panel. */
  brush: BrushState;
  /** Axis the stamp currently uses, already resolved from the aimed normal. */
  brushAxis: BrushAxis;
  /** Growth direction along that axis: +1 towards larger coordinates. */
  brushSign: BrushSign;
  brushLabel: string;
  brushCells: number;
  brushSizeOpen: boolean;
  /** Undo steps currently available, for the readout. */
  historyDepth: number;
  voxelCount: number;
  chunkCount: number;
  materialCounts: Map<number, number>;
  triangles: number;
  fps: number;
  voxelSizeMm: number;
  timelapse: { recording: boolean; next: boolean; count: number };
  /** Local autosave state, shown in the export dialog's restore list. */
  autosave: {
    enabled: boolean;
    intervalMs: number;
    lastSavedAt: number | null;
    entries: AutosaveEntry[];
    error: string | null;
  };
  message: string | null;
}

type Listener = () => void;

export class Editor {
  private renderer: VoxelRenderer | null = null;
  private project: ProjectData;
  private history = new History();
  private stroke: VoxelChange[] | null = null;
  private lastBefore = new Map<string, number>();
  private listeners = new Set<Listener>();
  private snapshot: EditorSnapshot;
  private messageTimer: number | undefined;
  private currentMessage: string | null = null;
  private fps = 0;
  private triangles = 0;
  private hovered: VoxelHit | null = null;
  private locked = false;
  private inventoryOpen = false;
  private cameraMode: CameraMode = 'fly';
  private renderMode: RenderMode = 'raster';
  private raytrace: { samples: number; target: number; scale: number; ms: number; message?: string } | null = null;
  private raytraceBackend: 'gpu' | 'cpu' | 'starting' | null = null;
  private soundEnabled = true;
  private particlesEnabled = true;
  private editCooldownMs = 140;
  private hdri: HdriPreset = 'studio';
  private mirror: MirrorAxes = { ...NO_MIRROR };
  private brush: BrushState = { ...DEFAULT_BRUSH };
  private brushSizeOpen = false;
  private container: HTMLElement | null = null;
  private dirty = true;
  private raf = 0;
  private autosaveTimer: number | undefined;
  private autosaveEnabled = true;
  private autosaveLastSavedAt: number | null = null;
  private autosaveError: string | null = null;
  /** Autosave entries are cached because reading localStorage on every snapshot is slow. */
  private autosaveEntries: AutosaveEntry[] = [];
  private timelapseCapture: TimelapseCapture | null = null;
  private recordTimelapse = false;
  private captureNext = false;

  constructor() {
    this.project = emptyProject('untitled');
    this.snapshot = this.buildSnapshot();
  }

  get world(): VoxelWorld {
    return this.project.world;
  }

  /** Debug hook used by the browser probes; returns the live renderer. */
  get activeRenderer(): VoxelRenderer | null {
    return this.renderer;
  }

  mount(container: HTMLElement): void {
    if (this.renderer) this.unmount();
    this.container = container;
    const options: VoxelRendererOptions = {
      world: this.project.world,
      materials: this.project.materials,
      hotbarMaterial: () => this.activeMaterial.id,
      onLockChange: (locked) => {
        this.locked = locked;
        if (locked) this.inventoryOpen = false;
        this.schedule();
      },
      onHover: (hit) => {
        this.hovered = hit;
        this.schedule();
      },
      onEdit: (action, x, y, z) => this.applyEdit(action, x, y, z),
      previewCells: (x, y, z) => this.previewCells(x, y, z),
      onCommit: () => this.commitStroke(),
      onCycleHotbar: (delta) => this.cycleHotbar(delta),
      onPick: (hit) => {
        if (!hit) {
          this.flash('准星没有对准方块');
          return;
        }
        this.pickMaterial(hit.material);
      },
      onNotice: (message) => this.flash(message),
      onCameraModeChange: (mode) => {
        this.cameraMode = mode;
        this.schedule();
      },
      onInfo: (info) => {
        this.fps = info.fps;
        this.triangles = info.triangles;
        this.schedule();
      },
      onRaytraceStatus: (status) => {
        this.raytrace = status;
        this.raytraceBackend = status.backend;
        this.schedule();
      },
    };
    this.renderer = new VoxelRenderer(container, options);
    this.renderer.setBrush(this.brush);
    this.renderer.setEditCooldown(this.editCooldownMs);
    this.renderer.setSoundEnabled(this.soundEnabled);
    this.renderer.setParticlesEnabled(this.particlesEnabled);
    this.renderer.setEnvironment(this.hdri);
    this.refreshScene();
    this.startAutosave();
    this.schedule();
  }

  unmount(): void {
    this.stopAutosave();
    this.timelapseCapture?.dispose();
    this.timelapseCapture = null;
    this.renderer?.dispose();
    this.renderer = null;
    this.container = null;
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): EditorSnapshot => {
    if (this.dirty) {
      this.snapshot = this.buildSnapshot();
      this.dirty = false;
    }
    return this.snapshot;
  };

  private schedule(): void {
    this.dirty = true;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      for (const listener of this.listeners) listener();
    });
  }

  private buildSnapshot(): EditorSnapshot {
    const active = this.project.materials.find(
      (material) => material.id === this.project.hotbar.slots[this.project.hotbar.active],
    ) ?? this.project.materials[0];
    return {
      ready: this.renderer !== null,
      locked: this.locked,
      inventoryOpen: this.inventoryOpen,
      cameraMode: this.cameraMode,
      renderMode: this.renderMode,
      raytrace: this.raytrace,
      raytraceBackend: this.raytraceBackend,
      soundEnabled: this.soundEnabled,
      particlesEnabled: this.particlesEnabled,
      editCooldownMs: this.editCooldownMs,
      hdri: this.hdri,
      mirror: { ...this.mirror },
      projectName: this.project.name,
      materials: this.project.materials,
      hotbar: this.project.hotbar,
      activeMaterial: active,
      hovered: this.hovered,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      brush: { ...this.brush },
      brushAxis: this.currentBrushDirection().axis,
      brushSign: this.currentBrushDirection().sign,
      brushLabel: brushSummary(
        this.brush,
        this.currentBrushDirection().axis,
        this.currentBrushDirection().sign,
      ),
      brushCells: brushCellCount(
        this.brush.shape,
        this.brush.size,
        this.currentBrushDirection().axis,
      ),
      brushSizeOpen: this.brushSizeOpen,
      historyDepth: this.history.depth,
      voxelCount: this.project.world.voxelCount,
      chunkCount: this.project.world.chunks.size,
      materialCounts: new Map(this.project.world.materialCounts),
      triangles: this.triangles,
      fps: this.fps,
      voxelSizeMm: this.project.settings.voxelSizeMm,
      timelapse: {
        recording: this.recordTimelapse, next: this.captureNext, count: this.project.timelapse?.length ?? 0,
      },
      autosave: {
        enabled: this.autosaveEnabled,
        intervalMs: AUTOSAVE_INTERVAL_MS,
        lastSavedAt: this.autosaveLastSavedAt,
        entries: this.autosaveEntries,
        error: this.autosaveError,
      },
      message: this.currentMessage,
    };
  }

  /**
   * Applies one brush stamp at an anchor cell. Public so the renderer callback
   * and any scripting hook share exactly one implementation.
   */
  applyEdit(action: 'place' | 'destroy', x: number, y: number, z: number): void {
    const material = action === 'place' ? this.activeMaterial.id : 0;
    let changed = false;
    for (const [tx, ty, tz] of this.stampCells(x, y, z)) {
      const before = this.project.world.get(tx, ty, tz);
      if (before === material) continue;
      if (action === 'place' && before !== 0) continue;
      if (action === 'destroy' && before === 0) continue;
      if (!this.stroke) {
        this.stroke = [];
        this.lastBefore.clear();
      }
      const key = `${tx},${ty},${tz}`;
      if (!this.lastBefore.has(key)) this.lastBefore.set(key, before);
      this.project.world.set(tx, ty, tz, material);
      this.renderer?.markDirty(tx, ty, tz);
      changed = true;
    }
    if (changed) this.schedule();
  }

  /**
   * Cells the current brush covers for a given anchor cell, already mirrored.
   * The renderer previews exactly this set so the ghost never disagrees with
   * what a click actually builds.
   */
  private stampCells(x: number, y: number, z: number): Array<[number, number, number]> {
    const { axis, sign } = this.currentBrushDirection();
    const cells = brushCells(
      this.brush.shape,
      this.brush.anchor,
      this.brush.size,
      axis,
      [x, y, z],
      sign,
    );
    if (!this.mirror.x && !this.mirror.y && !this.mirror.z) return cells;
    const out: Array<[number, number, number]> = [];
    const seen = new Set<string>();
    for (const [cx, cy, cz] of cells) {
      for (const [mx, my, mz] of mirrorPositions(cx, cy, cz, this.mirror)) {
        const key = `${mx},${my},${mz}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([mx, my, mz]);
      }
    }
    return out;
  }

  /** Cells the current brush would write for the aimed cell, for the preview. */
  previewCells(x: number, y: number, z: number): Array<[number, number, number]> {
    return this.stampCells(x, y, z);
  }

  private currentBrushDirection(): { axis: BrushAxis; sign: BrushSign } {
    return resolveBrushDirection(this.brush, this.hovered?.normal ?? [0, 1, 0]);
  }

  get brushState(): BrushState {
    return this.brush;
  }

  /** B: cycle single -> line -> plane -> sphere -> cube -> single. */
  cycleBrushShape(): void {
    const index = BRUSH_SHAPES.indexOf(this.brush.shape);
    const shape: BrushShape = BRUSH_SHAPES[(index + 1) % BRUSH_SHAPES.length];
    this.setBrushShape(shape);
  }

  setBrushShape(shape: BrushShape): void {
    if (!BRUSH_SHAPES.includes(shape)) return;
    this.brush.shape = shape;
    // The size is clamped per shape, so moving to a smaller stamp keeps the
    // number honest instead of storing an unreachable value.
    this.brush.size = clampBrushSize(shape, this.brush.size);
    this.renderer?.setBrush(this.brush);
    this.renderer?.updateGhost();
    this.flash(this.brushLabelText());
    this.schedule();
  }

  /** R: follow the aimed normal, then every signed axis in turn. */
  cycleBrushAxis(): void {
    const index = brushDirectionIndex(this.brush.axis, this.brush.axisSign);
    const next = BRUSH_DIRECTIONS[(index + 1) % BRUSH_DIRECTIONS.length];
    this.applyBrushDirection(next.axis, next.sign);
  }

  /** Explicit direction pick from the tool panel; null follows the aimed normal. */
  setBrushAxis(axis: BrushAxis | null, sign: BrushSign = 1): void {
    if (axis !== null && axis !== 0 && axis !== 1 && axis !== 2) return;
    this.applyBrushDirection(axis, sign);
  }

  private applyBrushDirection(axis: BrushAxis | null, sign: BrushSign): void {
    this.brush.axis = axis;
    this.brush.axisSign = sign === -1 ? -1 : 1;
    this.renderer?.setBrush(this.brush);
    this.renderer?.updateGhost();
    this.flash(this.brushLabelText());
    this.schedule();
  }

  /** C: center -> corner -> edge -> face -> center. */
  cycleBrushAnchor(): void {
    const index = BRUSH_ANCHORS.indexOf(this.brush.anchor);
    const anchor: BrushAnchor = BRUSH_ANCHORS[(index + 1) % BRUSH_ANCHORS.length];
    this.setBrushAnchor(anchor);
  }

  setBrushAnchor(anchor: BrushAnchor): void {
    if (!BRUSH_ANCHORS.includes(anchor)) return;
    this.brush.anchor = anchor;
    this.renderer?.setBrush(this.brush);
    this.renderer?.updateGhost();
    this.flash(this.brushLabelText());
    this.schedule();
  }

  setBrushSize(size: number): void {
    this.brush.size = clampBrushSize(this.brush.shape, size);
    this.renderer?.setBrush(this.brush);
    this.renderer?.updateGhost();
    this.schedule();
  }

  toggleBrushSizePanel(): void {
    this.brushSizeOpen = !this.brushSizeOpen;
    this.schedule();
  }

  setBrushSizePanelOpen(open: boolean): void {
    if (this.brushSizeOpen === open) return;
    this.brushSizeOpen = open;
    this.schedule();
  }

  private brushLabelText(): string {
    const { axis, sign } = this.currentBrushDirection();
    return brushSummary(this.brush, axis, sign);
  }

  /** Closes the current stroke so it becomes one undo step. */
  commitStroke(options?: EditOptions): void {
    if (!this.stroke) return;
    const changes: VoxelChange[] = [];
    for (const [key, before] of this.lastBefore) {
      const [x, y, z] = key.split(',').map(Number);
      const after = this.project.world.get(x, y, z);
      if (after !== before) changes.push({ x, y, z, before, after });
    }
    this.history.push(changes);
    this.stroke = null;
    this.lastBefore.clear();
    if (changes.length && this.shouldCapture(options)) {
      const placed = changes.reduce((count, { before }) => count + Number(before === 0), 0);
      const removed = changes.length - placed;
      const shape = this.brushLabelText();
      const action = placed && removed ? `放置 ${placed} / 移除 ${removed}` : placed ? '放置' : '移除';
      this.captureTimelapse(`手动 · ${action}（${shape}）`, changes, options);
    }
    this.schedule();
  }

  undo(options?: EditOptions): void {
    const changes = this.history.nextUndoChanges;
    if (!this.history.undo(this.project.world)) return;
    this.refreshScene();
    this.flash('已撤销');
    this.captureTimelapse('手动 · 撤销', changes, options);
  }

  redo(options?: EditOptions): void {
    const changes = this.history.nextRedoChanges;
    if (!this.history.redo(this.project.world)) return;
    this.refreshScene();
    this.flash('已重做');
    this.captureTimelapse('手动 · 重做', changes, options);
  }

  toggleTimelapseRecording(): void {
    this.recordTimelapse = !this.recordTimelapse;
    this.schedule();
  }

  toggleNextTimelapseFrame(): void {
    this.captureNext = !this.captureNext;
    this.schedule();
  }

  get timelapseFrames(): readonly TimelapseFrame[] {
    return this.project.timelapse ?? [];
  }

  private shouldCapture(options?: EditOptions): boolean {
    return options?.capture ?? (this.recordTimelapse || this.captureNext);
  }

  private captureTimelapse(label: string, changes?: readonly VoxelChange[], options?: EditOptions): void {
    if (!this.shouldCapture(options)) return;
    const first = changes?.[0];
    const count = changes?.length ?? 0;
    const cells = first ? ` · ${count.toLocaleString()} 格 · (${first.x}, ${first.y}, ${first.z})${count > 1 ? ' 等' : ''}` : '';
    try {
      this.timelapseCapture ??= new TimelapseCapture();
      const frames = this.project.timelapse ??= [];
      frames.push(this.timelapseCapture.capture(this.project.world, this.project.materials, label + cells, frames.length));
      this.captureNext = false;
    } catch (error) {
      this.timelapseCapture?.dispose();
      this.timelapseCapture = null;
      this.flash(`延时摄影抓帧失败：${error instanceof Error ? error.message : String(error)}`);
    }
    this.schedule();
  }

  private refreshScene(): void {
    this.renderer?.setWorld(this.project.world);
    this.renderer?.setMaterials(this.project.materials);
    this.renderer?.refreshAll();
    this.schedule();
  }

  get activeMaterial(): MaterialDef {
    const id = this.project.hotbar.slots[this.project.hotbar.active];
    return this.project.materials.find((material) => material.id === id) ?? this.project.materials[0];
  }

  selectSlot(index: number): void {
    if (index < 0 || index >= HOTBAR_SIZE) return;
    this.project.hotbar.active = index;
    this.renderer?.updateGhost();
    this.schedule();
  }

  cycleHotbar(delta: number): void {
    const active = (this.project.hotbar.active + delta + HOTBAR_SIZE) % HOTBAR_SIZE;
    this.selectSlot(active);
  }

  bindSlot(slot: number, materialId: number): void {
    if (slot < 0 || slot >= HOTBAR_SIZE) return;
    if (!this.project.materials.some((material) => material.id === materialId)) return;
    this.project.hotbar.slots[slot] = materialId;
    this.project.hotbar.active = slot;
    this.renderer?.updateGhost();
    this.schedule();
  }

  pickMaterial(materialId: number): void {
    if (materialId <= 0) {
      this.flash('基准平面没有材质');
      return;
    }
    this.bindSlot(this.project.hotbar.active, materialId);
    const name = this.project.materials.find((material) => material.id === materialId)?.name;
    this.flash(`已拾取 ${name ?? `#${materialId}`}`);
  }

  setInventoryOpen(open: boolean): void {
    if (open && this.locked) document.exitPointerLock();
    this.inventoryOpen = open;
    this.schedule();
  }

  toggleInventory(): void {
    this.setInventoryOpen(!this.inventoryOpen);
  }

  get inventoryVisible(): boolean {
    return this.inventoryOpen;
  }

  updateMaterial(id: number, patch: MaterialPatch, options?: EditOptions): void {
    const material = this.project.materials.find((item) => item.id === id);
    if (!material) return;
    const usage = this.project.world.materialCounts.get(id) ?? 0;
    const before = usage && this.shouldCapture(options) ? JSON.stringify(material) : undefined;
    if (patch.name !== undefined) material.name = String(patch.name).slice(0, 64);
    if (patch.baseColor !== undefined) material.baseColor = normalizeColor(patch.baseColor);
    if (patch.metallic !== undefined) material.metallic = clamp01(patch.metallic);
    if (patch.roughness !== undefined) material.roughness = clamp01(patch.roughness);
    if (patch.emissive !== undefined) material.emissive = normalizeColor(patch.emissive);
    if (patch.emissiveIntensity !== undefined) {
      material.emissiveIntensity = clampNumber(
        patch.emissiveIntensity,
        0,
        EMISSIVE_INTENSITY_MAX,
      );
    }
    if (patch.subsurface !== undefined) {
      material.subsurface = clampNumber(patch.subsurface, 0, 1);
    }
    if (patch.randomization !== undefined) {
      material.randomization = sanitizeRandomization({
        ...material.randomization,
        ...patch.randomization,
      });
    }
    this.renderer?.setMaterials(this.project.materials);
    this.renderer?.refreshAll();
    if (before !== undefined && before !== JSON.stringify(material)) {
      this.captureTimelapse(`手动 · 修改材质「${material.name}」 · ${usage.toLocaleString()} 格`, undefined, options);
    }
    this.schedule();
  }

  copyMaterial(sourceId: number): number {
    const source = this.project.materials.find((material) => material.id === sourceId);
    if (!source) return 0;
    if (this.project.materials.length >= 255) {
      this.flash('材质数量已达上限 255');
      return 0;
    }
    let id = 1;
    while (this.project.materials.some((material) => material.id === id)) id += 1;
    const copy: MaterialDef = {
      ...cloneMaterial(source),
      id,
      name: `${source.name} 副本`,
    };
    this.project.materials.push(copy);
    this.schedule();
    this.flash(`已复制为 ${copy.name}`);
    return id;
  }

  addMaterial(): number {
    if (this.project.materials.length >= 255) {
      this.flash('材质数量已达上限 255');
      return 0;
    }
    let id = 1;
    while (this.project.materials.some((material) => material.id === id)) id += 1;
    const material: MaterialDef = {
      id,
      name: `材质 ${id}`,
      baseColor: '#9aa4b2',
      metallic: 0,
      roughness: 0.6,
      emissive: '#000000',
      emissiveIntensity: 0,
      subsurface: 0,
      randomization: createZeroRandomization(),
    };
    this.project.materials.push(material);
    this.schedule();
    return id;
  }

  deleteMaterial(id: number): boolean {
    if (this.project.materials.length <= 1) return false;
    if ((this.project.world.materialCounts.get(id) ?? 0) > 0) {
      this.flash('该材质仍被体素使用，无法删除');
      return false;
    }
    const index = this.project.materials.findIndex((material) => material.id === id);
    if (index < 0) return false;
    this.project.materials.splice(index, 1);
    const fallback = this.project.materials[0].id;
    this.project.hotbar.slots = this.project.hotbar.slots.map((slot) =>
      slot === id ? fallback : slot,
    );
    this.schedule();
    return true;
  }

  setCameraMode(mode: CameraMode): void {
    this.renderer?.setCameraMode(mode);
    this.cameraMode = mode;
    this.schedule();
  }

  setPointerLocked(locked: boolean): void {
    this.locked = locked;
    if (!locked) this.renderer?.releaseLock();
    this.schedule();
  }

  setControlsEnabled(enabled: boolean): void {
    this.renderer?.setControlsEnabled(enabled);
  }

  releasePointerLock(): void {
    this.renderer?.releaseLock();
  }

  pickCenter(): VoxelHit | null {
    return this.renderer?.pickCenter() ?? null;
  }

  setRenderMode(mode: RenderMode): void {
    this.renderMode = mode;
    if (mode === 'raytracing') this.raytrace = null;
    this.renderer?.setRenderMode(mode);
    if (mode === 'raytracing') this.flash('光追预览：操作与光栅一致，静止后累积');
    this.schedule();
  }

  toggleSound(): void {
    this.soundEnabled = !this.soundEnabled;
    this.renderer?.setSoundEnabled(this.soundEnabled);
    this.flash(this.soundEnabled ? '音效已开启' : '音效已关闭');
    this.schedule();
  }

  toggleParticles(): void {
    this.particlesEnabled = !this.particlesEnabled;
    this.renderer?.setParticlesEnabled(this.particlesEnabled);
    this.flash(this.particlesEnabled ? '粒子已开启' : '粒子已关闭');
    this.schedule();
  }

  setEditCooldown(ms: number): void {
    this.editCooldownMs = clampNumber(ms, 0, 1000);
    this.renderer?.setEditCooldown(this.editCooldownMs);
    this.schedule();
  }

  setHdri(preset: HdriPreset): void {
    this.hdri = preset;
    this.renderer?.setEnvironment(preset);
    this.schedule();
  }

  toggleMirrorAxis(axis: keyof MirrorAxes): void {
    this.mirror = { ...this.mirror, [axis]: !this.mirror[axis] };
    this.schedule();
  }

  setMirrorAxis(axis: keyof MirrorAxes, enabled: boolean): void {
    this.mirror = { ...this.mirror, [axis]: enabled };
    this.schedule();
  }

  setVoxelSizeMm(value: number): void {
    this.project.settings.voxelSizeMm = clampNumber(value, 0.1, 100);
    this.schedule();
  }

  renameProject(name: string): void {
    this.project.name = name.slice(0, 80) || 'untitled';
    this.schedule();
  }

  newProject(): void {
    const created = emptyProject('untitled');
    this.project = created;
    this.resetProjectHistory();
    this.hovered = null;
    this.locked = false;
    this.raytrace = null;
    this.raytraceBackend = null;
    this.renderer?.setWorld(created.world);
    this.renderer?.setMaterials(created.materials);
    this.renderer?.refreshAll();
    this.flash('已新建工程');
    this.schedule();
  }

  loadDemo(): void {
    const created = emptyProject('demo');
    buildDemoScene(created.world);
    this.project = created;
    this.project.name = 'demo';
    this.resetProjectHistory();
    this.raytrace = null;
    this.raytraceBackend = null;
    this.renderer?.setWorld(created.world);
    this.renderer?.setMaterials(created.materials);
    this.renderer?.refreshAll();
    this.flash('已载入演示场景');
    this.schedule();
  }

  saveProject(): string {
    return JSON.stringify(serializeProject(this.project), null, 2);
  }

  loadProjectText(text: string): void {
    const parsed = parseProject(JSON.parse(text));
    this.project = parsed;
    this.resetProjectHistory();
    this.hovered = null;
    this.renderer?.setWorld(parsed.world);
    this.renderer?.setMaterials(parsed.materials);
    this.renderer?.refreshAll();
    this.flash(`已打开 ${parsed.name}`);
    this.schedule();
  }

  private resetProjectHistory(): void {
    this.history = new History(HISTORY_LIMIT);
    this.stroke = null;
    this.lastBefore.clear();
    this.captureNext = false;
    this.recordTimelapse = false;
  }

  // ---- autosave -------------------------------------------------------

  /** Restarts the 5-minute snapshot loop. Safe to call repeatedly. */
  startAutosave(): void {
    this.stopAutosave();
    this.refreshAutosaveList();
    if (!this.autosaveEnabled) {
      this.schedule();
      return;
    }
    this.autosaveTimer = window.setInterval(() => {
      this.runAutosave();
      this.schedule();
    }, AUTOSAVE_INTERVAL_MS);
    this.schedule();
  }

  stopAutosave(): void {
    if (this.autosaveTimer !== undefined) {
      window.clearInterval(this.autosaveTimer);
      this.autosaveTimer = undefined;
    }
  }

  setAutosaveEnabled(enabled: boolean): void {
    this.autosaveEnabled = enabled;
    if (enabled) this.startAutosave();
    else this.stopAutosave();
    this.flash(enabled ? '已开启定时自动保存' : '已关闭定时自动保存');
    this.schedule();
  }

  toggleAutosave(): void {
    this.setAutosaveEnabled(!this.autosaveEnabled);
  }

  /** Writes one snapshot now. Returns the entry, or null when storage refused. */
  runAutosave(): AutosaveEntry | null {
    if (!this.autosaveEnabled) return null;
    if (this.project.world.voxelCount === 0) return null;
    const storage = autosaveStorage();
    if (!storage) {
      this.autosaveError = '当前环境不支持本地存储，自动保存不可用';
      return null;
    }
    const entry = writeAutosave(storage, this.project);
    if (!entry) {
      this.autosaveError = '本地存储空间不足，自动保存失败';
      return null;
    }
    this.autosaveError = null;
    this.autosaveLastSavedAt = entry.savedAt;
    this.refreshAutosaveList();
    return entry;
  }

  /** Manual "save now" from the UI; always reports through a toast. */
  saveSnapshotNow(): void {
    const entry = this.runAutosave();
    this.flash(entry ? '已保存场景快照' : '快照保存失败');
    this.schedule();
  }

  refreshAutosaveList(): void {
    const storage = autosaveStorage();
    this.autosaveEntries = storage ? readAllAutosaves(storage) : [];
    // The restore list is plain React state, so a refresh from the UI (or from
    // another tab's write) has to push a new snapshot to redraw.
    this.schedule();
  }

  restoreAutosave(id: string): boolean {
    const storage = autosaveStorage();
    if (!storage) {
      this.flash('当前环境不支持本地存储');
      return false;
    }
    try {
      const parsed = readAutosave(storage, id);
      this.project = parsed;
      this.resetProjectHistory();
      this.hovered = null;
      this.renderer?.setWorld(parsed.world);
      this.renderer?.setMaterials(parsed.materials);
      this.renderer?.refreshAll();
      this.flash(`已恢复到 ${parsed.name} 的快照`);
      this.schedule();
      return true;
    } catch (error) {
      this.flash(`恢复失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  removeAutosave(id: string): void {
    const storage = autosaveStorage();
    if (!storage) return;
    const entry = this.autosaveEntries.find((item) => item.id === id);
    if (entry) deleteAutosave(storage, entry);
    this.refreshAutosaveList();
    this.schedule();
  }

  flash(message: string): void {
    this.currentMessage = message;
    this.schedule();
    window.clearTimeout(this.messageTimer);
    this.messageTimer = window.setTimeout(() => {
      this.currentMessage = null;
      this.schedule();
    }, 2400);
  }

}

/**
 * localStorage is only touched through this helper so a locked-down browser
 * (private mode, disabled storage) degrades to "autosave unavailable" instead
 * of throwing on the first tick.
 */
function autosaveStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export const editor = new Editor();

/** Accepts #rgb / #rrggbb and returns the canonical sRGB form the file format stores. */
function normalizeColor(value: string): string {
  const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value.trim());
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  const full = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  return full ? `#${full[1]}`.toLowerCase() : '#000000';
}



