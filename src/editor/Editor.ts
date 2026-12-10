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
  EMPTY_MARKERS,
  MARKER_TOOLS,
  getMirrorCenter,
  getMirrorForward,
  isMirrorFacing,
  isMarkerAnchor,
  isMarkerCell,
  isMarkerRotation,
  markerCellKey,
  nextEmptyMarkerName,
  normalizeEmptyMarkerName,
  sameMarkerCell,
  snapMarkerForward,
  type MarkerCell,
  type MarkerTool,
  type MirrorFacing,
  type SceneMarkers,
} from '../core/markers';
import { DEFAULT_PREVIEW_SETTINGS, type PreviewSettings } from '../core/placementPreview';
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
import { emptyProject, parseProject, serializeProject, type ProjectData, type ProjectSettings } from '../core/serialize';
import type { VoxelWorld } from '../core/voxelWorld';
import type { TimelapseFrame } from '../core/timelapse';
import { TimelapseCapture } from '../render/timelapseCapture';
import { buildDemoScene } from './demo';
import { VoxelRenderer, type CameraMode, type VoxelHit, type VoxelRendererOptions } from '../render/VoxelRenderer';
import type { HdriPreset } from '../render/environment';
import { NO_MIRROR, createMirrorPositionMapper, mirrorAxesInWorld, type MirrorAxes, type MirrorPositionMapper } from '../core/mirror';
import { DEFAULT_RANDOM_PLACEMENT, isRandomPlacementActive, normalizeRandomPlacement, placementKey, randomPlacementMoves, type RandomPlacementSettings } from '../core/randomPlacement';
import {
  CURVE_MAX_ASPECT,
  CURVE_MAX_POINTS,
  CURVE_MIN_ASPECT,
  CURVE_MODES,
  CURVE_RADIUS_INTERPOLATIONS,
  CURVE_SECTIONS,
  clampCurveRadius,
  isCurvePoint,
  rasterizeCurve,
  sameCurvePoint,
  type CurveMode,
  type CurvePoint,
  type CurveProfile,
  type CurveRadiusInterpolation,
  type CurveRaster,
  type CurveSection,
} from '../core/curve';
import { rasterizeTriangle, TRIANGLE_MAX_THICKNESS } from '../core/triangle';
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

interface CurveToolProfile {
  variableRadius: boolean;
  endRadius: number;
  interpolation: CurveRadiusInterpolation;
  section: CurveSection;
  aspect: number;
}

function defaultCurveToolProfile(): CurveToolProfile {
  return { variableRadius: false, endRadius: 0, interpolation: 'linear', section: 'circle', aspect: 1 };
}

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
  settings: ProjectSettings;
  markers: SceneMarkers;
  markerTool: MarkerTool | null;
  markerHotbar: boolean;
  materials: MaterialDef[];
  hotbar: HotbarState;
  activeMaterial: MaterialDef;
  hovered: VoxelHit | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Build tool state, mirrored into the HUD and the L size panel. */
  brush: BrushState;
  preview: PreviewSettings;
  randomPlacement: RandomPlacementSettings;
  /** Axis the stamp currently uses, already resolved from the aimed normal. */
  brushAxis: BrushAxis;
  /** Growth direction along that axis: +1 towards larger coordinates. */
  brushSign: BrushSign;
  brushLabel: string;
  brushCells: number;
  brushSizeOpen: boolean;
  curve: { enabled: boolean; mode: CurveMode; radius: number; closed: boolean; points: readonly CurvePoint[] } & CurveToolProfile;
  triangle: { enabled: boolean; thickness: number; points: readonly CurvePoint[] };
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
  private preview: PreviewSettings = { ...DEFAULT_PREVIEW_SETTINGS };
  private randomPlacement: RandomPlacementSettings = { ...DEFAULT_RANDOM_PLACEMENT };
  private placementSeed = Math.floor(Math.random() * 0x100000000);
  private brushSizeOpen = false;
  private markerTool: MarkerTool | null = null;
  private markerSlot = 0;
  private markerCells = new Set<string>();
  private triangleEnabled = false;
  private triangleThickness = 1;
  private trianglePoints: readonly CurvePoint[] = [];
  private triangleCache: {
    anchor: CurvePoint | null;
    points: readonly CurvePoint[];
    raster: ReturnType<typeof rasterizeTriangle> | null;
    cells: CurvePoint[];
  } | null = null;
  private curveEnabled = false;
  private curveMode: CurveMode = 'linear';
  private curveRadius = 0;
  private curveClosed = false;
  private curveProfile = defaultCurveToolProfile();
  private curvePoints: readonly CurvePoint[] = [];
  private curveCache: {
    anchor: CurvePoint | null;
    points: readonly CurvePoint[];
    raster: CurveRaster;
    cells: CurvePoint[];
  } | null = null;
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
      onEdit: (action, x, y, z, normal) => this.handleRendererEdit(action, x, y, z, normal),
      onMarkerEdit: (action, cell, forward) => action === 'destroy'
        ? this.destroyMarker(cell)
        : this.placeMarker(...cell, forward),
      previewCells: (x, y, z, normal) => this.previewCells(x, y, z, normal),
      isCurvePlacement: () => this.isCurvePlacement(),
      curvePreview: (anchor: CurvePoint | null) => this.curvePreview(anchor),
      isTrianglePlacement: () => this.isTrianglePlacement(),
      trianglePreview: (anchor) => this.getTrianglePreview(anchor),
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
    this.renderer.setMarkerTool(this.markerTool);
    this.renderer.setPreviewSettings(this.preview);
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
      settings: this.project.settings,
      markers: this.project.markers ?? EMPTY_MARKERS,
      markerTool: this.markerTool,
      markerHotbar: this.markerTool !== null,
      materials: this.project.materials,
      hotbar: this.project.hotbar,
      activeMaterial: active,
      hovered: this.hovered,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      brush: { ...this.brush },
      preview: this.preview,
      randomPlacement: this.randomPlacement,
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
      curve: { enabled: this.isCurvePlacement(), mode: this.curveMode, radius: this.curveRadius, closed: this.curveClosed, points: this.curvePoints, ...this.curveProfile },
      triangle: { enabled: this.isTrianglePlacement(), thickness: this.triangleThickness, points: this.trianglePoints },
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
  applyEdit(action: 'place' | 'destroy', x: number, y: number, z: number, normal?: CurvePoint): void {
    const changed = this.applyEditCells(action, action === 'place' ? this.previewCells(x, y, z, normal) : this.stampCells(x, y, z, normal));
    if (changed && action === 'place') this.placementSeed++;
  }

  private handleRendererEdit(action: 'place' | 'destroy', x: number, y: number, z: number, normal?: CurvePoint): void {
    if (this.isTrianglePlacement()) {
      if (action === 'place') this.appendTrianglePoint([x, y, z]);
      else this.applyEditCells(action, [[x, y, z]]);
    } else if (!this.isCurvePlacement()) {
      this.applyEdit(action, x, y, z, normal);
    } else if (action === 'place') {
      this.appendCurvePoint([x, y, z]);
    } else {
      this.applyEditCells(action, [[x, y, z]]);
    }
  }

  private applyEditCells(action: 'place' | 'destroy', cells: readonly CurvePoint[]): boolean {
    const material = action === 'place' ? this.activeMaterial.id : 0;
    let changed = false;
    for (const [tx, ty, tz] of cells) {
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
    if (changed) {
      if (this.curveEnabled || this.triangleEnabled) this.updatePointPlacement();
      else this.schedule();
    }
    return changed;
  }

  setMarkerTool(tool: MarkerTool | null): void {
    if (tool === this.markerTool) return;
    this.commitStroke();
    this.markerTool = tool;
    if (tool) this.markerSlot = MARKER_TOOLS.indexOf(tool);
    this.renderer?.setMarkerTool(tool);
    this.schedule();
  }

  toggleMarkerHotbar(): void {
    this.setMarkerTool(this.markerTool ? null : MARKER_TOOLS[this.markerSlot]);
  }

  selectMarkerSlot(index: number): void {
    const tool = MARKER_TOOLS[index];
    if (tool) this.setMarkerTool(tool);
  }

  placeMarker(x: number, y: number, z: number, forward: readonly number[] = [0, 0, 1]): boolean {
    const cell: MarkerCell = [x, y, z];
    if (!this.markerTool || !isMarkerCell(cell) || this.markerCells.has(markerCellKey(...cell))) return false;
    const markers = this.project.markers ?? EMPTY_MARKERS;
    if (this.markerTool === 'origin') return this.commitMarkers({ ...markers, origin: cell });
    if (this.markerTool === 'mirror') {
      return this.commitMarkers({ ...markers, mirrorOrigin: cell, mirrorForward: snapMarkerForward(forward) });
    }
    const name = nextEmptyMarkerName(new Set(markers.empties.map((marker) => marker.name)));
    return this.commitMarkers({
      ...markers,
      empties: [...markers.empties, { name, cell, forward: snapMarkerForward(forward) }],
    });
  }

  destroyMarker(cell: MarkerCell): boolean {
    const markers = this.project.markers ?? EMPTY_MARKERS;
    if (!this.markerCells.has(markerCellKey(...cell))) return false;
    if (sameMarkerCell(markers.origin, cell)) return this.commitMarkers({ ...markers, origin: null });
    if (sameMarkerCell(markers.mirrorOrigin, cell)) {
      const { mirrorForward: _forward, ...remaining } = markers;
      return this.commitMarkers({ ...remaining, mirrorOrigin: null });
    }
    return this.commitMarkers({ ...markers, empties: markers.empties.filter((marker) => !sameMarkerCell(marker.cell, cell)) });
  }

  renameEmptyMarker(cell: MarkerCell, name: string): boolean {
    return this.updateEmptyMarker(cell, { name });
  }

  updateEmptyMarker(cell: MarkerCell, patch: { name?: string; rotation?: MarkerCell; anchor?: MarkerCell }): boolean {
    const markers = this.project.markers ?? EMPTY_MARKERS;
    const index = markers.empties.findIndex((marker) => sameMarkerCell(marker.cell, cell));
    if (index < 0) return false;
    const marker = markers.empties[index];
    const name = patch.name === undefined ? marker.name : normalizeEmptyMarkerName(patch.name);
    if (!name || markers.empties.some((other, i) => i !== index && other.name === name)) return false;

    const rotation = patch.rotation;
    if (rotation !== undefined && !isMarkerRotation(rotation)) return false;
    const rotationChanged = rotation !== undefined && !sameMarkerCell(marker.rotation ?? [0, 0, 0], rotation);
    const anchor = patch.anchor;
    if (anchor !== undefined && !isMarkerAnchor(anchor)) return false;
    const anchorChanged = anchor !== undefined && !sameMarkerCell(marker.anchor ?? [0, 0, 0], anchor);
    if (name === marker.name && !rotationChanged && !anchorChanged) return false;

    const empties = [...markers.empties];
    empties[index] = { ...marker, name,
      ...(rotationChanged ? { rotation: [...rotation] } : {}),
      ...(anchorChanged ? { anchor: [...anchor] } : {}),
    };
    return this.commitMarkers({ ...markers, empties });
  }

  private commitMarkers(after: SceneMarkers): boolean {
    this.commitStroke();
    this.history.pushMarkers(this.project.markers ?? EMPTY_MARKERS, after);
    this.setSceneMarkers(after);
    this.refreshMarkers();
    return true;
  }

  private refreshMarkers(): void {
    this.curveCache = null;
    this.triangleCache = null;
    this.renderer?.setMarkers(this.project.markers ?? EMPTY_MARKERS, this.project.settings);
    this.renderer?.updateGhost();
    this.schedule();
  }

  private setSceneMarkers(markers: SceneMarkers): void {
    this.project.markers = markers.origin || markers.mirrorOrigin || markers.empties.length ? markers : undefined;
    this.markerCells = new Set(markers.empties.map((marker) => markerCellKey(...marker.cell)));
    if (markers.origin) this.markerCells.add(markerCellKey(...markers.origin));
    if (markers.mirrorOrigin) this.markerCells.add(markerCellKey(...markers.mirrorOrigin));
  }

  private isFreeCell(x: number, y: number, z: number): boolean {
    return this.project.world.get(x, y, z) === 0;
  }

  isCurvePlacement(): boolean {
    return this.curveEnabled && !this.markerTool;
  }

  getCurvePoints(): readonly CurvePoint[] {
    return this.curvePoints.map((point) => [...point]);
  }

  setCurvePlacement(enabled: boolean): void {
    if (enabled && this.markerTool) this.setMarkerTool(null);
    if (enabled && this.triangleEnabled) this.setTrianglePlacement(false);
    if (enabled === this.curveEnabled) return;
    this.commitStroke();
    this.curveEnabled = enabled;
    this.curvePoints = [];
    this.updatePointPlacement();
  }

  setCurveMode(mode: CurveMode): void {
    if (mode === this.curveMode || !CURVE_MODES.includes(mode)) return;
    this.curveMode = mode;
    this.updatePointPlacement();
  }

  setCurveRadius(radius: number): void {
    const next = clampCurveRadius(radius);
    if (next === this.curveRadius) return;
    this.curveRadius = next;
    this.updatePointPlacement();
  }

  setCurveClosed(closed: boolean): void {
    if (closed === this.curveClosed) return;
    this.curveClosed = closed;
    if (closed) this.curveProfile.variableRadius = false;
    this.updatePointPlacement();
  }

  setCurveVariableRadius(enabled: boolean): void {
    if (enabled === this.curveProfile.variableRadius) return;
    this.curveProfile.variableRadius = enabled;
    if (enabled) this.curveClosed = false;
    this.updatePointPlacement();
  }

  setCurveEndRadius(radius: number): void {
    const next = clampCurveRadius(radius);
    if (next === this.curveProfile.endRadius) return;
    this.curveProfile.endRadius = next;
    this.updatePointPlacement();
  }

  setCurveRadiusInterpolation(interpolation: CurveRadiusInterpolation): void {
    if (interpolation === this.curveProfile.interpolation || !CURVE_RADIUS_INTERPOLATIONS.includes(interpolation)) return;
    this.curveProfile.interpolation = interpolation;
    this.updatePointPlacement();
  }

  setCurveSection(section: CurveSection): void {
    if (section === this.curveProfile.section || !CURVE_SECTIONS.includes(section)) return;
    this.curveProfile.section = section;
    this.updatePointPlacement();
  }

  setCurveAspect(aspect: number): void {
    if (!Number.isFinite(aspect)) return;
    const next = Math.min(CURVE_MAX_ASPECT, Math.max(CURVE_MIN_ASPECT, aspect));
    if (next === this.curveProfile.aspect) return;
    this.curveProfile.aspect = next;
    this.updatePointPlacement();
  }

  appendCurvePoint(point: CurvePoint): boolean {
    if (!this.isCurvePlacement() || !isCurvePoint(point) || sameCurvePoint(this.curvePoints.at(-1), point)) return false;
    if (this.curvePoints.length === CURVE_MAX_POINTS) {
      this.flash(`控制点数量已达上限 ${CURVE_MAX_POINTS}`);
      return false;
    }
    this.curvePoints = [...this.curvePoints, [...point]];
    this.updatePointPlacement();
    return true;
  }

  removeLastCurvePoint(): boolean {
    if (!this.isCurvePlacement() || !this.curvePoints.length) return false;
    this.curvePoints = this.curvePoints.slice(0, -1);
    this.updatePointPlacement();
    return true;
  }

  cancelCurvePlacement(): void {
    if (!this.curvePoints.length) return;
    this.curvePoints = [];
    this.updatePointPlacement();
  }

  confirmCurvePlacement(options?: EditOptions): number {
    return this.commitCurve('place', options);
  }

  confirmCurveRemoval(options?: EditOptions): number {
    return this.commitCurve('destroy', options);
  }

  private commitCurve(action: 'place' | 'destroy', options?: EditOptions): number {
    if (!this.isCurvePlacement() || !this.curvePoints.length) return 0;
    const { raster, cells } = this.getCurveRaster(null);
    if (raster.limited) {
      this.flash('曲线范围过大，请缩小半径或移除控制点');
      return 0;
    }
    this.commitStroke(options);
    const placing = action === 'place';
    const after = placing ? this.activeMaterial.id : 0;
    const changes: VoxelChange[] = [];
    for (const [x, y, z] of placing ? cells : raster.cells) {
      const before = this.project.world.get(x, y, z);
      if (placing ? !this.isFreeCell(x, y, z) : before === 0) continue;
      this.project.world.set(x, y, z, after);
      this.renderer?.markDirty(x, y, z);
      changes.push({ x, y, z, before, after });
    }
    this.history.push(changes);
    if (placing && changes.length) this.placementSeed++;
    this.cancelCurvePlacement();
    if (changes.length) this.captureTimelapse(placing ? '手动 · 放置曲线' : '手动 · 消除曲线', changes, options);
    return changes.length;
  }

  private curvePreview(anchor: CurvePoint | null): { cells: CurvePoint[]; points: readonly CurvePoint[] } {
    return this.getCurveRaster(anchor);
  }

  private getCurveRaster(anchor: CurvePoint | null): NonNullable<Editor['curveCache']> {
    if (anchor && (!isCurvePoint(anchor) || this.curvePoints.length === CURVE_MAX_POINTS || sameCurvePoint(this.curvePoints.at(-1), anchor))) {
      anchor = null;
    }
    if (this.curveCache && sameCurvePoint(this.curveCache.anchor ?? undefined, anchor ?? undefined)) return this.curveCache;
    const points = anchor ? [...this.curvePoints, anchor] : this.curvePoints;
    const { variableRadius, endRadius, interpolation, section, aspect } = this.curveProfile;
    const profile: CurveProfile | undefined = variableRadius || section !== 'circle' ? {
      section,
      ...(variableRadius && { endRadius, interpolation }),
      ...((section === 'rectangle' || section === 'ellipse') && { aspect }),
    } : undefined;
    const raster = rasterizeCurve(points, this.curveMode, this.curveRadius, this.mirrorPositionMapper(), undefined, this.curveClosed, profile);
    const cells = this.placementCells(raster.cells);
    return this.curveCache = { anchor, points, raster, cells };
  }

  isTrianglePlacement(): boolean {
    return this.triangleEnabled && !this.markerTool;
  }

  setTrianglePlacement(enabled: boolean): void {
    if (enabled && this.markerTool) this.setMarkerTool(null);
    if (enabled && this.curveEnabled) this.setCurvePlacement(false);
    if (enabled === this.triangleEnabled) return;
    this.commitStroke();
    this.triangleEnabled = enabled;
    this.trianglePoints = [];
    this.updatePointPlacement();
  }

  setTriangleThickness(thickness: number): void {
    const next = Number.isFinite(thickness) ? Math.max(1, Math.min(TRIANGLE_MAX_THICKNESS, Math.round(thickness))) : 1;
    if (next === this.triangleThickness) return;
    this.triangleThickness = next;
    this.updatePointPlacement();
  }

  appendTrianglePoint(point: CurvePoint, options?: EditOptions): boolean {
    if (!this.isTrianglePlacement() || !isCurvePoint(point) || this.trianglePoints.some((p) => sameCurvePoint(p, point))) return false;
    if (this.trianglePoints.length < 2) {
      this.trianglePoints = [...this.trianglePoints, [...point]];
      this.updatePointPlacement();
      return true;
    }

    const { raster, cells } = this.getTrianglePreview(point);
    if (!raster || raster.degenerate) {
      this.flash('三角面的三个点不能共线，请另选第三点');
      return false;
    }
    if (raster.limited) {
      this.flash('三角面范围过大，请减小厚度或调整顶点');
      return false;
    }

    this.commitStroke(options);
    const after = this.activeMaterial.id;
    const changes: VoxelChange[] = [];
    for (const [x, y, z] of cells) {
      if (!this.isFreeCell(x, y, z)) continue;
      this.project.world.set(x, y, z, after);
      this.renderer?.markDirty(x, y, z);
      changes.push({ x, y, z, before: 0, after });
    }
    if (changes.length) {
      this.history.push(changes);
      this.placementSeed++;
    }
    this.cancelTrianglePlacement();
    if (changes.length) this.captureTimelapse('手动 · 放置三角面', changes, options);
    return true;
  }

  removeLastTrianglePoint(): boolean {
    if (!this.isTrianglePlacement() || !this.trianglePoints.length) return false;
    this.trianglePoints = this.trianglePoints.slice(0, -1);
    this.updatePointPlacement();
    return true;
  }

  cancelTrianglePlacement(): void {
    if (!this.trianglePoints.length) return;
    this.trianglePoints = [];
    this.updatePointPlacement();
  }

  private getTrianglePreview(anchor: CurvePoint | null): NonNullable<Editor['triangleCache']> {
    if (anchor && (!isCurvePoint(anchor) || this.trianglePoints.some((p) => sameCurvePoint(p, anchor ?? undefined)))) anchor = null;
    if (this.triangleCache && sameCurvePoint(this.triangleCache.anchor ?? undefined, anchor ?? undefined)) return this.triangleCache;
    const points = anchor ? [...this.trianglePoints, [...anchor] as CurvePoint] : this.trianglePoints;
    const raster = points.length === 3 ? rasterizeTriangle(points, this.triangleThickness, this.mirrorPositionMapper()) : null;
    const cells = raster && !raster.degenerate && !raster.limited ? this.placementCells(raster.cells) : [];
    return this.triangleCache = { anchor, points, raster, cells };
  }

  private updatePointPlacement(): void {
    this.curveCache = null;
    this.triangleCache = null;
    this.renderer?.updateGhost();
    this.schedule();
  }

  /**
   * Cells the current brush covers for a given anchor cell, already mirrored.
   * The renderer previews exactly this set so the ghost never disagrees with
   * what a click actually builds.
   */
  private stampCells(x: number, y: number, z: number, normal?: CurvePoint): CurvePoint[] {
    const { axis, sign } = this.currentBrushDirection(normal);
    const cells = brushCells(
      this.brush.shape,
      this.brush.anchor,
      this.brush.size,
      axis,
      [x, y, z],
      sign,
    );
    const mirrorCopies = this.mirrorPositionMapper();
    if (!mirrorCopies) return cells;
    const out: CurvePoint[] = [];
    const seen = new Set<string>();
    for (const [cx, cy, cz] of cells) {
      for (const [mx, my, mz] of mirrorCopies(cx, cy, cz)) {
        const key = `${mx},${my},${mz}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([mx, my, mz]);
      }
    }
    return out;
  }

  /** Cells the current brush would write for the aimed cell, for the preview. */
  previewCells(x: number, y: number, z: number, normal?: CurvePoint): CurvePoint[] {
    return this.placementCells(this.stampCells(x, y, z, normal));
  }

  private placementCells(cells: readonly CurvePoint[]): CurvePoint[] {
    const free = cells.filter(([x, y, z]) => this.isFreeCell(x, y, z));
    if (!isRandomPlacementActive(this.randomPlacement)) return free;
    const copies = this.mirrorPositionMapper();
    const moves = randomPlacementMoves(free, this.randomPlacement, this.placementSeed, (point) =>
      this.isFreeCell(...point) && !this.markerCells.has(markerCellKey(...point)), copies);
    if (!copies) return free.map((cell): CurvePoint => {
      const target = moves.get(placementKey(cell));
      return target ? [...target] : cell;
    });

    const result: CurvePoint[] = [];
    const seen = new Set<string>();
    for (const cell of free) {
      if (seen.has(placementKey(cell))) continue;
      for (const copy of copies(...cell)) seen.add(placementKey(copy));
      const target = moves.get(placementKey(cell));
      if (target) result.push(...copies(...target));
      else result.push(...copies(...cell).filter(([x, y, z]) => this.isFreeCell(x, y, z)));
    }
    return result;
  }

  setRandomPlacement(patch: Partial<RandomPlacementSettings>): void {
    this.randomPlacement = normalizeRandomPlacement({ ...this.randomPlacement, ...patch });
    this.curveCache = null;
    this.triangleCache = null;
    this.renderer?.setBrush(this.brush);
    this.schedule();
  }

  setPreviewSettings(patch: Partial<PreviewSettings>): void {
    this.preview = { ...this.preview, ...patch };
    this.renderer?.setPreviewSettings(this.preview);
    this.schedule();
  }

  private currentBrushDirection(normal = this.hovered?.normal ?? [0, 1, 0]): { axis: BrushAxis; sign: BrushSign } {
    return resolveBrushDirection(this.brush, normal);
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
    this.commitStroke(options);
    const changes = this.history.nextUndoChanges;
    if (!this.history.undo(this.project.world, (markers) => this.setSceneMarkers(markers))) return;
    if (changes) this.refreshScene();
    else this.refreshMarkers();
    this.flash('已撤销');
    if (changes) this.captureTimelapse('手动 · 撤销', changes, options);
  }

  redo(options?: EditOptions): void {
    this.commitStroke(options);
    const changes = this.history.nextRedoChanges;
    if (!this.history.redo(this.project.world, (markers) => this.setSceneMarkers(markers))) return;
    if (changes) this.refreshScene();
    else this.refreshMarkers();
    this.flash('已重做');
    if (changes) this.captureTimelapse('手动 · 重做', changes, options);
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
    this.curveCache = null;
    this.triangleCache = null;
    this.renderer?.setWorld(this.project.world);
    this.renderer?.setMaterials(this.project.materials);
    this.renderer?.setMarkers(this.project.markers ?? EMPTY_MARKERS, this.project.settings);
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
    if (this.markerTool) {
      const count = MARKER_TOOLS.length;
      this.selectMarkerSlot(((this.markerSlot + delta) % count + count) % count);
      return;
    }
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
    this.setMirrorAxis(axis, !this.mirror[axis]);
  }

  setMirrorAxis(axis: keyof MirrorAxes, enabled: boolean): void {
    if (!!this.mirror[axis] === enabled) return;
    this.setMirrorAxes({ ...this.mirror, [axis]: enabled });
  }

  /** Replaces the mirror generator selection with one preview update. */
  setMirrorAxes(axes: MirrorAxes): void {
    this.mirror = { ...axes };
    this.updatePointPlacement();
    if (!this.curveEnabled) this.renderer?.setBrush(this.brush);
  }

  setMirrorFacing(facing: MirrorFacing): void {
    this.setProjectSettings({ mirrorFacing: facing });
  }

  /** Returns the original world cell and all of its unique mirror copies. */
  mirrorCopies(x: number, y: number, z: number): MarkerCell[] {
    return this.mirrorPositionMapper()?.(x, y, z) ?? [[x, y, z]];
  }

  private mirrorPositionMapper(): MirrorPositionMapper | undefined {
    const { markers, settings } = this.project;
    const worldAxes = mirrorAxesInWorld(this.mirror, getMirrorForward(markers, settings.mirrorFacing));
    return createMirrorPositionMapper(worldAxes, getMirrorCenter(markers, settings.symmetryMode));
  }

  setProjectSettings(patch: Partial<ProjectSettings>): void {
    const previous = this.project.settings;
    const next = { ...previous, ...patch };
    if (next.connectivity !== 'edges' && next.connectivity !== 'floating') next.connectivity = 'faces';
    if (next.symmetryMode !== 'even') next.symmetryMode = 'odd';
    if (next.originMode !== 'even') next.originMode = 'odd';
    if (!isMirrorFacing(next.mirrorFacing)) delete next.mirrorFacing;
    next.voxelSizeMm = clampNumber(next.voxelSizeMm, 0.1, 100);
    this.project.settings = next;
    if (previous.symmetryMode !== next.symmetryMode || previous.originMode !== next.originMode
      || previous.mirrorFacing !== next.mirrorFacing) {
      this.refreshMarkers();
    } else this.schedule();
  }

  setVoxelSizeMm(value: number): void {
    this.setProjectSettings({ voxelSizeMm: value });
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
    this.refreshScene();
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
    this.refreshScene();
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
    this.refreshScene();
    this.flash(`已打开 ${parsed.name}`);
    this.schedule();
  }

  private resetProjectHistory(): void {
    this.history = new History(HISTORY_LIMIT);
    this.stroke = null;
    this.lastBefore.clear();
    this.setSceneMarkers(this.project.markers ?? EMPTY_MARKERS);
    this.markerTool = null;
    this.markerSlot = 0;
    this.curveEnabled = false;
    this.curveMode = 'linear';
    this.curveRadius = 0;
    this.curveClosed = false;
    this.curveProfile = defaultCurveToolProfile();
    this.curvePoints = [];
    this.triangleEnabled = false;
    this.triangleThickness = 1;
    this.trianglePoints = [];
    this.curveCache = null;
    this.triangleCache = null;
    this.renderer?.setMarkerTool(null);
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
    if (this.project.world.voxelCount === 0 && this.markerCells.size === 0) return null;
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
      this.refreshScene();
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



