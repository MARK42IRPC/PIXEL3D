import { useState } from 'react';
import { useEditor } from './useEditor';
import { editor } from '../editor/Editor';
import {
  BRUSH_ANCHORS,
  BRUSH_ANCHOR_LABELS,
  BRUSH_DIRECTIONS,
  BRUSH_SHAPES,
  BRUSH_SHAPE_LABELS,
  brushSizeLimit,
  signedAxisLabel,
  type BrushAxis,
  type BrushShape,
  type BrushSign,
} from '../core/brush';
import {
  CURVE_MAX_ASPECT, CURVE_MAX_POINTS, CURVE_MAX_RADIUS, CURVE_MIN_ASPECT,
  CURVE_MODES, CURVE_RADIUS_INTERPOLATIONS, CURVE_SECTIONS,
  type CurveMode, type CurveRadiusInterpolation, type CurveSection,
} from '../core/curve';
import { TRIANGLE_MAX_THICKNESS } from '../core/triangle';
import { MAX_KERNEL_RADIUS, MAX_OFFSET_DISTANCE, OFFSET_DIRECTIONS, type RandomPlacementSettings } from '../core/randomPlacement';
import { MARKER_TOOLS, normalizeEmptyMarkerName, type EmptyMarker, type MarkerCell, type MarkerTool } from '../core/markers';
export const MARKER_TOOL_LABELS: Record<MarkerTool, string> = {
  empty: '空对象',
  origin: '原点方块',
  mirror: '镜像原点',
};

const PRESETS: Record<BrushShape, number[]> = {
  single: [],
  line: [2, 4, 8, 16, 32],
  plane: [2, 4, 8, 16, 32],
  sphere: [3, 5, 8, 12, 16],
  cube: [2, 3, 4, 8, 16],
};

const CURVE_LABELS: Record<CurveMode, string> = {
  linear: '折线',
  bezier: '贝塞尔',
  'catmull-rom': 'Catmull–Rom',
};

const CURVE_SECTION_LABELS: Record<CurveSection, string> = {
  circle: '圆形', square: '方形', rectangle: '矩形', ellipse: '椭圆',
};

const CURVE_INTERPOLATION_LABELS: Record<CurveRadiusInterpolation, string> = {
  linear: '线性', 'ease-in': '缓入', 'ease-out': '缓出', smoothstep: '平滑过渡',
};

const DIAGRAMS: Record<BrushShape | 'curve' | 'triangle' | CurveMode | MarkerTool, string> = {
  empty: 'M20 5 32 16 20 27 8 16 20 5Zm0 0v22M8 16h24m0 0 5-4m-5 4 5 4',
  origin: 'M20 6 29 11v10l-9 5-9-5V11l9-5Zm-9 5 9 5 9-5m-9 5v10m0-20V2m9 19 7 4m-25-4-7 4',
  mirror: 'M20 3v26M15 7 5 16l10 9V7Zm10 0 10 9-10 9V7Z',
  single: 'M20 9 26 12.5v7L20 23l-6-3.5v-7L20 9Zm-6 3.5 6 3.5 6-3.5M20 16v7',
  line: 'M5 19 29 5l6 3.5v7L11 29l-6-3.5V19Zm0 0 6 3.5L35 8.5M11 22.5V29m6-10v7m6-10.5v7m6-10.5v7',
  plane: 'm3 16 17-10 17 10-17 10L3 16Zm6-3.5 17 10m-11-13L32 19.5M9 19.5l17-10m-11 13 17-10',
  sphere: 'M20 4a12 12 0 1 1 0 24 12 12 0 0 1 0-24Zm0 0c8 0 8 24 0 24s-8-24 0-24ZM8 16h24',
  cube: 'M20 3 33 10.5v12L20 30 7 22.5v-12L20 3ZM7 10.5 20 18l13-7.5M20 18v12M13.5 6.75l13 7.5v12m0-19.5-13 7.5v12M7 16.5l13 7.5 13-7.5',
  curve: 'M4 24C13 24 13 7 23 7s8 13 13 13M4 22v4m32-8v4',
  triangle: 'M7 24 19 5l14 19H7Zm7-1 5-8 6 8M19 3v4M5 24h4m22 0h4',
  linear: 'M4 24 15 9l12 12 9-8M4 22v4m32-15v4',
  bezier: 'M4 24C13 7 27 7 36 24m-32 0 11-15m10 0 11 15',
  'catmull-rom': 'M4 24Q9 24 14 10t11 5 11 8M4 22v4m32-5v4',
};

export function ToolDiagram({ kind }: { kind: keyof typeof DIAGRAMS }) {
  return (
    <svg className={`brush-diagram${kind === 'mirror' ? ' marker-mirror' : ''}`} aria-hidden="true" viewBox="0 0 40 32">
      <path d={DIAGRAMS[kind]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function directionText(locked: boolean, axis: BrushAxis, sign: BrushSign): string {
  return (locked ? '锁定 ' : '法线 ') + signedAxisLabel(axis, sign);
}

export function ToolReadout() {
  const state = useEditor();
  const { brush, curve, triangle, markers, markerTool } = state;
  if (markerTool) {
    return (
      <div className="tool-readout">
        <span className={`tool-chip${markerTool === 'mirror' ? ' marker-mirror' : ''}`}>{MARKER_TOOL_LABELS[markerTool]}</span>
        <span className="tool-chip">{markerTool === 'empty'
          ? <><strong>{markers.empties.length}</strong> 个空对象</>
          : (markerTool === 'mirror' ? markers.mirrorOrigin : markers.origin)?.join(', ') ?? '未放置'}</span>
      </div>
    );
  }
  if (triangle.enabled) {
    return (
      <div className="tool-readout">
        <span className="tool-chip">三角面</span>
        <span className="tool-chip">厚度 {triangle.thickness} 格</span>
        <span className="tool-chip"><strong>{triangle.points.length}</strong> / 3 点</span>
      </div>
    );
  }
  if (curve.enabled) {
    return (
      <div className="tool-readout">
        <span className="tool-chip">曲线 · {CURVE_LABELS[curve.mode]}</span>
        {curve.closed && <span className="tool-chip">自动闭合</span>}
        <span className="tool-chip">半径 {curve.radius}{curve.variableRadius && ` → ${curve.endRadius}`}</span>
        {curve.section !== 'circle' && <span className="tool-chip">{CURVE_SECTION_LABELS[curve.section]}截面</span>}
        <span className="tool-chip"><strong>{curve.points.length}</strong> 点</span>
      </div>
    );
  }

  const single = brush.shape === 'single';
  return (
    <div className="tool-readout">
      <span className="tool-chip"><kbd>B</kbd>{BRUSH_SHAPE_LABELS[brush.shape]}</span>
      {!single && (
        <>
          <span className="tool-chip"><kbd>R</kbd>{directionText(brush.axis !== null, state.brushAxis, state.brushSign)}</span>
          <span className="tool-chip"><kbd>C</kbd>{BRUSH_ANCHOR_LABELS[brush.anchor]}</span>
          <span className="tool-chip"><kbd>L</kbd>尺寸 {brush.size}</span>
        </>
      )}
      <span className="tool-chip tool-chip-count"><strong>{state.brushCells.toLocaleString()}</strong> 格</span>
    </div>
  );
}

export function BrushSizePanel() {
  const close = () => editor.setBrushSizePanelOpen(false);
  return (
    <div className="panel-backdrop" onMouseDown={close}>
      <div className="panel brush-panel" onMouseDown={(event) => event.stopPropagation()}>
        <header className="panel-header">
          <h2>建造工具 / TOOLS</h2>
          <button type="button" className="icon-button" aria-label="关闭建造工具" onClick={close}>✕</button>
        </header>
        <BuildTools />
      </div>
    </div>
  );
}

export function BuildTools({ onEditMarker }: { onEditMarker?(marker: EmptyMarker): void } = {}) {
  const state = useEditor();
  const { brush, curve, triangle, markers, markerTool } = state;
  const limit = brushSizeLimit(brush.shape);
  const single = brush.shape === 'single';
  const directional = brush.shape === 'line' || brush.shape === 'plane';

  return (
    <div className="brush-body">
      <section className="brush-section">
        <div className="brush-section-head">
          <h3 className="brush-section-title">建造工具</h3>
        </div>
        <div className="brush-grid brush-build-grid tool-choices">
          {BRUSH_SHAPES.map((shape) => {
            const active = !markerTool && !curve.enabled && !triangle.enabled && brush.shape === shape;
            return (
              <button key={shape} type="button" className={`brush-option${active ? ' is-active' : ''}`}
                aria-pressed={active} onClick={() => {
                  editor.setMarkerTool(null);
                  if (curve.enabled) editor.setCurvePlacement(false);
                  if (triangle.enabled) editor.setTrianglePlacement(false);
                  editor.setBrushShape(shape);
                }}>
                <ToolDiagram kind={shape} />
                <span className="brush-option-label">{BRUSH_SHAPE_LABELS[shape]}</span>
              </button>
            );
          })}
          <button type="button" className={`brush-option${!markerTool && curve.enabled ? ' is-active' : ''}`}
            aria-pressed={!markerTool && curve.enabled} onClick={() => {
              editor.setMarkerTool(null);
              editor.setCurvePlacement(true);
            }}>
            <ToolDiagram kind="curve" />
            <span className="brush-option-label">曲线</span>
          </button>
          <button type="button" className={`brush-option${triangle.enabled ? ' is-active' : ''}`}
            aria-pressed={triangle.enabled} onClick={() => editor.setTrianglePlacement(true)}>
            <ToolDiagram kind="triangle" />
            <span className="brush-option-label">三角面</span>
          </button>
          {MARKER_TOOLS.map((tool) => (
            <button key={tool} type="button" className={`brush-option${markerTool === tool ? ' is-active' : ''}`}
              aria-pressed={markerTool === tool} onClick={() => {
                editor.setMarkerTool(tool);
              }}>
              <ToolDiagram kind={tool} />
              <span className="brush-option-label">{MARKER_TOOL_LABELS[tool]}</span>
            </button>
          ))}
        </div>
      </section>

      {markerTool ? null : triangle.enabled ? <TriangleParameters triangle={triangle} /> : curve.enabled ? <CurveParameters curve={curve} /> : single ? null : (
        <>
          <section className="brush-section">
            <div className="brush-section-head">
              <h3 className="brush-section-title">方向</h3>
              <span className="brush-section-note">{directional ? '延伸方向' : '锚点朝向'}</span>
            </div>
            <div className="brush-grid brush-grid-axis">
              {BRUSH_DIRECTIONS.map(({ axis, sign }) => {
                const active = axis === brush.axis && (axis === null || sign === brush.axisSign);
                return (
                  <button key={axis === null ? 'normal' : `${axis}:${sign}`} type="button"
                    className={`brush-option${active ? ' is-active' : ''}`} aria-pressed={active}
                    onClick={() => editor.setBrushAxis(axis, sign)}>
                    <span className="brush-option-label">{axis === null ? '跟随法线' : signedAxisLabel(axis, sign)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="brush-section">
            <div className="brush-section-head"><h3 className="brush-section-title">锚点</h3></div>
            <div className="brush-grid brush-grid-4">
              {BRUSH_ANCHORS.map((anchor) => (
                <button key={anchor} type="button" className={`brush-option${brush.anchor === anchor ? ' is-active' : ''}`}
                  aria-pressed={brush.anchor === anchor} onClick={() => editor.setBrushAnchor(anchor)}>
                  <span className="brush-option-label">{BRUSH_ANCHOR_LABELS[anchor]}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="brush-section">
            <div className="brush-section-head">
              <h3 className="brush-section-title">尺寸</h3>
              <span className="brush-section-note">{directional ? '长度' : '直径 / 边长'} · 1–{limit} 格</span>
            </div>
            <NumberSlider label="笔刷尺寸" min={1} max={limit} value={brush.size} onChange={(value) => editor.setBrushSize(value)} />
            <div className="brush-preset-row">
              {PRESETS[brush.shape].map((value) => (
                <button key={value} type="button" className={`brush-preset${brush.size === value ? ' is-active' : ''}`}
                  aria-pressed={brush.size === value} onClick={() => editor.setBrushSize(value)}>{value}</button>
              ))}
            </div>
          </section>
        </>
      )}
      {!markerTool && <RandomPlacementParameters settings={state.randomPlacement} />}
      {!markerTool && !curve.enabled && !triangle.enabled && <footer className="brush-footer">笔刷覆盖 <strong>{state.brushCells.toLocaleString()} 格</strong></footer>}
      {(markerTool || markers.origin || markers.mirrorOrigin || markers.empties.length > 0) && (
        <section className="brush-section">
          <div className="brush-section-head">
            <h3 className="brush-section-title">场景标记</h3>
            <span className="brush-section-note">{markers.empties.length} 个空对象</span>
          </div>
          <div className="marker-origin-row">
            <span>原点方块</span>
            <code className="mono">{markers.origin?.join(', ') ?? '未放置'}</code>
          </div>
          <div className="marker-origin-row">
            <span className="marker-mirror">镜像原点</span>
            <code className="mono">{markers.mirrorOrigin?.join(', ') ?? '未放置'}</code>
          </div>
          {markers.empties.length > 0 && (
            <ul className="marker-list" aria-label="空对象">
              {markers.empties.map((marker) => (
                <li key={marker.cell.join(',')}>
                  <EmptyMarkerName key={marker.name} name={marker.name} cell={marker.cell}
                    onEdit={onEditMarker ? () => onEditMarker(marker) : undefined} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function EmptyMarkerName({ name, cell, onEdit }: { name: string; cell: MarkerCell; onEdit?(): void }) {
  const [draft, setDraft] = useState(name);
  const [rejected, setRejected] = useState(false);
  const coordinates = cell.join(', ');
  const next = normalizeEmptyMarkerName(draft);
  const canRename = next !== '' && next !== name;
  return (
    <form className="marker-name-row" onSubmit={(event) => {
      event.preventDefault();
      if (canRename) setRejected(!editor.renameEmptyMarker(cell, next));
    }}>
      <code className="mono">{coordinates}</code>
      <input type="text" aria-label={`空对象名称 (${coordinates})`} aria-invalid={rejected || undefined}
        value={draft} onChange={(event) => { setDraft(event.target.value); setRejected(false); }} />
      <button type="submit" className="small-button" disabled={!canRename}>改名</button>
      {onEdit && <button type="button" className="small-button" aria-label={`编辑空对象 ${name}`} onClick={onEdit}>编辑</button>}
      {rejected && <span className="marker-name-error" role="status">名称无效或已被使用</span>}
    </form>
  );
}

function TriangleParameters({ triangle }: { triangle: ReturnType<typeof useEditor>['triangle'] }) {
  return (
    <section className="brush-section">
      <div className="brush-section-head">
        <h3 className="brush-section-title">三角面</h3>
        <span className="brush-section-note">{triangle.points.length} / 3 点</span>
      </div>
      <p className="brush-section-note">右键选择三个不共线的点；第三点自动建面。</p>
      <label className="brush-section-note" htmlFor="triangle-thickness">厚度（格）</label>
      <NumberSlider id="triangle-thickness" label="三角面厚度" min={1} max={TRIANGLE_MAX_THICKNESS}
        value={triangle.thickness} onChange={(value) => editor.setTriangleThickness(value)} />
      <div className="curve-actions">
        <button type="button" className="small-button" disabled={!triangle.points.length} onClick={() => editor.removeLastTrianglePoint()}>撤销末点</button>
        <button type="button" className="small-button" disabled={!triangle.points.length} onClick={() => editor.cancelTrianglePlacement()}>清空控制点</button>
      </div>
    </section>
  );
}

function CurveParameters({ curve }: { curve: ReturnType<typeof useEditor>['curve'] }) {
  const radiusLabel = curve.variableRadius ? '起点半径' : '曲线半径';
  const hasAspect = curve.section === 'rectangle' || curve.section === 'ellipse';
  return (
    <>
      <section className="brush-section">
        <div className="brush-section-head"><h3 className="brush-section-title">曲线类型</h3></div>
        <div className="brush-grid brush-curve-grid tool-choices">
          {CURVE_MODES.map((mode) => (
            <button key={mode} type="button" className={`brush-option${curve.mode === mode ? ' is-active' : ''}`}
              aria-pressed={curve.mode === mode} onClick={() => editor.setCurveMode(mode)}>
              <ToolDiagram kind={mode} />
              <span className="brush-option-label">{CURVE_LABELS[mode]}</span>
            </button>
          ))}
        </div>
        <label className="brush-section-title">
          <input type="checkbox" checked={curve.closed} onChange={(event) => editor.setCurveClosed(event.target.checked)}
            aria-describedby="curve-closed-note" />
          自动闭合
        </label>
        <p className="brush-section-note" id="curve-closed-note">至少 3 个控制点时自动连接首尾，无需重选起点。自动闭合与变半径互斥。</p>
      </section>
      <section className="brush-section">
        <div className="brush-section-head">
          <h3 className="brush-section-title">曲线半径</h3>
          <span className="brush-section-note">0–{CURVE_MAX_RADIUS} 格</span>
        </div>
        <label className="brush-section-title">
          <input type="checkbox" checked={curve.variableRadius} onChange={(event) => editor.setCurveVariableRadius(event.target.checked)}
            aria-describedby="curve-closed-note" />
          变半径
        </label>
        <label className="brush-section-note" htmlFor="curve-radius">{radiusLabel}</label>
        <NumberSlider id="curve-radius" label={radiusLabel} min={0} max={CURVE_MAX_RADIUS} value={curve.radius} onChange={(value) => editor.setCurveRadius(value)} />
        {curve.variableRadius && <>
          <label className="brush-section-note" htmlFor="curve-end-radius">终点半径</label>
          <NumberSlider id="curve-end-radius" label="终点半径" min={0} max={CURVE_MAX_RADIUS} value={curve.endRadius}
            onChange={(value) => editor.setCurveEndRadius(value)} />
          <div className="brush-section-head">
            <label className="brush-section-note" htmlFor="curve-interpolation">沿曲线的半径过渡</label>
            <select id="curve-interpolation" className="brush-option" value={curve.interpolation}
              onChange={(event) => editor.setCurveRadiusInterpolation(event.target.value as CurveRadiusInterpolation)}>
              {CURVE_RADIUS_INTERPOLATIONS.map((interpolation) => (
                <option key={interpolation} value={interpolation}>{CURVE_INTERPOLATION_LABELS[interpolation]}</option>
              ))}
            </select>
          </div>
        </>}
      </section>
      <section className="brush-section">
        <div className="brush-section-head">
          <label className="brush-section-title" htmlFor="curve-section">曲线截面</label>
          <select id="curve-section" className="brush-option" value={curve.section}
            onChange={(event) => editor.setCurveSection(event.target.value as CurveSection)}>
            {CURVE_SECTIONS.map((section) => <option key={section} value={section}>{CURVE_SECTION_LABELS[section]}</option>)}
          </select>
        </div>
        {hasAspect && <>
          <label className="brush-section-note" htmlFor="curve-aspect">截面比例（第二轴 / 第一轴）</label>
          <div className="brush-size-row">
            <input id="curve-aspect" className="brush-slider" type="range" min={CURVE_MIN_ASPECT} max={CURVE_MAX_ASPECT}
              step={0.05} value={curve.aspect} onChange={(event) => editor.setCurveAspect(Number(event.target.value))} />
            <output className="brush-size-value mono" htmlFor="curve-aspect">{curve.aspect.toFixed(2)}</output>
          </div>
        </>}
      </section>
      <section className="brush-section">
        <div className="brush-section-head">
          <h3 className="brush-section-title">控制点</h3>
          <output className="brush-section-note">{curve.points.length} / {CURVE_MAX_POINTS}</output>
        </div>
        <div className="curve-actions">
          <button type="button" className="small-button" disabled={!curve.points.length} onClick={() => editor.removeLastCurvePoint()}>撤销末点</button>
          <button type="button" className="small-button" disabled={!curve.points.length} onClick={() => editor.cancelCurvePlacement()}>清空控制点</button>
          <button type="button" className="small-button accent" disabled={!curve.points.length} onClick={() => editor.confirmCurvePlacement()}>放置（Y）</button>
          <button type="button" className="small-button" disabled={!curve.points.length} onClick={() => editor.confirmCurveRemoval()}>消除（N）</button>
        </div>
      </section>
    </>
  );
}

function RandomPlacementParameters({ settings }: { settings: RandomPlacementSettings }) {
  return (
    <section className="brush-section" aria-label="随机化偏移放置">
      <div className="brush-section-head">
        <label className="brush-section-title">
          <input type="checkbox" checked={settings.enabled}
            onChange={(event) => editor.setRandomPlacement({ enabled: event.target.checked })} />
          随机化偏移放置
        </label>
      </div>
      {settings.enabled && <>
        <label className="brush-section-note" htmlFor="random-kernel-radius">随机核半径（格）</label>
        <NumberSlider id="random-kernel-radius" label="随机核半径" min={0} max={MAX_KERNEL_RADIUS}
          value={settings.kernelRadius} onChange={(kernelRadius) => editor.setRandomPlacement({ kernelRadius })} />
        <label className="brush-section-note" htmlFor="random-offset-distance">随机化距离（格）</label>
        <NumberSlider id="random-offset-distance" label="随机化距离" min={0} max={MAX_OFFSET_DISTANCE}
          value={settings.distance} onChange={(distance) => editor.setRandomPlacement({ distance })} />
        <label className="brush-section-note" htmlFor="random-offset-probability">随机概率（%）</label>
        <NumberSlider id="random-offset-probability" label="随机概率" min={0} max={100}
          value={settings.probability} onChange={(probability) => editor.setRandomPlacement({ probability })} />
        <div className="brush-section-head">
          <label className="brush-section-note" htmlFor="random-offset-direction">锁定随机轴</label>
          <select id="random-offset-direction" className="brush-option" value={settings.direction ?? ''} onChange={(event) => {
            const direction = OFFSET_DIRECTIONS.find((value) => value === event.target.value) ?? null;
            editor.setRandomPlacement({ direction });
          }}>
            <option value="">不限方向</option>
            {OFFSET_DIRECTIONS.map((direction) => <option key={direction} value={direction}>{direction.toUpperCase()}</option>)}
          </select>
        </div>
      </>}
    </section>
  );
}

function NumberSlider({ id, label, min, max, value, onChange }: {
  id?: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange(value: number): void;
}) {
  return (
    <div className="brush-size-row">
      <button type="button" className="icon-button" aria-label={`减小${label}`} disabled={value <= min} onClick={() => onChange(value - 1)}>−</button>
      <input id={id} className="brush-slider" aria-label={label} type="range" min={min} max={max} step={1} value={value}
        onChange={(event) => onChange(Number(event.target.value))} />
      <button type="button" className="icon-button" aria-label={`增大${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
      <output className="brush-size-value mono">{value}</output>
    </div>
  );
}
