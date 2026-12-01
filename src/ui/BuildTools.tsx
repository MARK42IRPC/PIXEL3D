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

/** Convenience sizes offered per shape; sphere and cube stop sooner. */
const PRESETS: Record<BrushShape, number[]> = {
  single: [],
  line: [2, 4, 8, 16, 32],
  plane: [2, 4, 8, 16, 32],
  sphere: [3, 5, 8, 12, 16],
  cube: [2, 3, 4, 8, 16],
};

const SHAPE_HINTS: Record<BrushShape, string> = {
  single: '单块放置',
  line: '沿一个轴延伸',
  plane: '沿两个轴铺开',
  sphere: '实心球体',
  cube: '实心立方体',
};

const AXIS_HINTS: Record<number, string> = {
  [0]: 'X 轴方向',
  [1]: 'Y 轴方向',
  [2]: 'Z 轴方向',
};

/** "跟随法线 +Y" / "锁定 -X" — the readout has to show the sign too. */
function directionText(locked: boolean, axis: BrushAxis, sign: BrushSign): string {
  const label = signedAxisLabel(axis, sign);
  return (locked ? '锁定 ' : '法线 ') + label;
}

/** Compact HUD strip showing the active build-tool state. */
export function ToolReadout() {
  const state = useEditor();
  const brush = state.brush;
  const directional = brush.shape === 'line' || brush.shape === 'plane';
  const axisText = directionText(brush.axis !== null, state.brushAxis, state.brushSign);
  return (
    <div className="tool-readout">
      <span className="tool-chip">
        <kbd>B</kbd>
        {BRUSH_SHAPE_LABELS[brush.shape]}
      </span>
      <span className={'tool-chip' + (directional ? '' : ' tool-chip-muted')}>
        <kbd>R</kbd>
        {axisText}
      </span>
      {brush.shape === 'single' ? null : (
        <span className="tool-chip">
          <kbd>C</kbd>
          {BRUSH_ANCHOR_LABELS[brush.anchor]}
        </span>
      )}
      <span className="tool-chip">
        <kbd>L</kbd>
        {brush.shape === 'single' ? '尺寸 1' : '尺寸 ' + brush.size}
      </span>
      <span className="tool-chip tool-chip-count">
        <strong>{state.brushCells.toLocaleString()}</strong> 格
      </span>
    </div>
  );
}

/** L panel: shape, axis, anchor and size, in one glanceable surface. */
export function BrushSizePanel() {
  const state = useEditor();
  const brush = state.brush;
  const limit = brushSizeLimit(brush.shape);
  const single = brush.shape === 'single';
  const presets = PRESETS[brush.shape];
  const directional = brush.shape === 'line' || brush.shape === 'plane';
  const close = () => editor.setBrushSizePanelOpen(false);

  const axisOptions: Array<{
    axis: BrushAxis | null;
    sign: BrushSign;
    label: string;
    hint: string;
  }> = [
    {
      axis: null,
      sign: 1,
      label: '跟随法线',
      hint: signedAxisLabel(state.brushAxis, state.brushSign),
    },
    ...BRUSH_DIRECTIONS
      .filter((option): option is { axis: BrushAxis; sign: BrushSign } => option.axis !== null)
      .map((option) => ({
        axis: option.axis,
        sign: option.sign,
        label: signedAxisLabel(option.axis, option.sign),
        hint: AXIS_HINTS[option.axis] + (option.sign < 0 ? ' · 反向' : ' · 正向'),
      })),
  ];
  const activeAxis = brush.axis === null ? null : brush.axis;
  const activeSign: BrushSign = brush.axisSign;
  const isActiveDirection = (option: { axis: BrushAxis | null; sign: BrushSign }) =>
    option.axis === activeAxis && (option.axis === null || option.sign === activeSign);

  return (
    <div className="panel-backdrop" onMouseDown={close}>
      <div className="panel brush-panel" onMouseDown={(event) => event.stopPropagation()}>
        <header className="panel-header">
          <div>
            <h2>建造工具 / BRUSH</h2>
            <p className="mono">
              {BRUSH_SHAPE_LABELS[brush.shape]} · {SHAPE_HINTS[brush.shape]}
              {single ? ' · 固定 1 格' : ' · 上限 ' + limit + ' 格'}
            </p>
          </div>
          <div className="panel-header-actions">
            <button type="button" className="icon-button" onClick={close}>
              ✕
            </button>
          </div>
        </header>

        <div className="brush-body">
          <section className="brush-section">
            <div className="brush-section-head">
              <span className="brush-section-title">形状 SHAPE</span>
              <span className="brush-section-note">B 切换</span>
            </div>
            <div className="brush-grid brush-grid-5">
              {BRUSH_SHAPES.map((shape) => (
                <button
                  key={shape}
                  type="button"
                  className={'brush-option' + (brush.shape === shape ? ' is-active' : '')}
                  onClick={() => editor.setBrushShape(shape)}
                >
                  <span className="brush-option-label">{BRUSH_SHAPE_LABELS[shape]}</span>
                  <span className="brush-option-hint">{SHAPE_HINTS[shape]}</span>
                </button>
              ))}
            </div>
          </section>

          {single ? (
            <p className="brush-empty">
              单点模式固定为 1 格。按 B 切换到长条 / 平面 / 球体 / 立方体后即可设置尺寸与锚点。
            </p>
          ) : (
            <>
              <section className="brush-section">
                <div className="brush-section-head">
                  <span className="brush-section-title">方向 AXIS</span>
                  <span className="brush-section-note">
                    R 切换 · {directional ? '延伸方向' : '边 / 面锚点朝向'}
                  </span>
                </div>
                <div className="brush-grid brush-grid-axis">
                  {axisOptions.map((option) => (
                    <button
                      key={option.axis === null ? 'normal' : option.sign + ':' + option.axis}
                      type="button"
                      className={
                        'brush-option' + (isActiveDirection(option) ? ' is-active' : '')
                      }
                      onClick={() => editor.setBrushAxis(option.axis, option.sign)}
                    >
                      <span className="brush-option-label">{option.label}</span>
                      <span className="brush-option-hint">{option.hint}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="brush-section">
                <div className="brush-section-head">
                  <span className="brush-section-title">锚点 ANCHOR</span>
                  <span className="brush-section-note">C 切换</span>
                </div>
                <div className="brush-grid brush-grid-4">
                  {BRUSH_ANCHORS.map((anchor) => (
                    <button
                      key={anchor}
                      type="button"
                      className={'brush-option' + (brush.anchor === anchor ? ' is-active' : '')}
                      onClick={() => editor.setBrushAnchor(anchor)}
                    >
                      <span className="brush-option-label">{BRUSH_ANCHOR_LABELS[anchor]}</span>
                      <span className="brush-option-hint">
                        {anchor === 'center'
                          ? '准星格居中'
                          : anchor === 'corner'
                            ? '准星格为最小角'
                            : anchor === 'edge'
                              ? '准星格在边中点'
                              : '准星格在面中心'}
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="brush-section">
                <div className="brush-section-head">
                  <span className="brush-section-title">尺寸 SIZE</span>
                  <span className="brush-section-note">
                    {directional ? '长度' : '直径 / 边长'} · 1 - {limit}
                  </span>
                </div>
                <div className="brush-size-row">
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => editor.setBrushSize(brush.size - 1)}
                    disabled={brush.size <= 1}
                  >
                    −
                  </button>
                  <input
                    className="brush-slider"
                    type="range"
                    min={1}
                    max={limit}
                    step={1}
                    value={brush.size}
                    onChange={(event) => editor.setBrushSize(Number(event.target.value))}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => editor.setBrushSize(brush.size + 1)}
                    disabled={brush.size >= limit}
                  >
                    +
                  </button>
                  <span className="brush-size-value mono">{brush.size}</span>
                </div>
                <div className="brush-preset-row">
                  {presets.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={'brush-preset' + (brush.size === value ? ' is-active' : '')}
                      onClick={() => editor.setBrushSize(value)}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>

        <footer className="brush-footer">
          <span>
            本次 <strong>{state.brushCells.toLocaleString()}</strong> 格
          </span>
          <span>右键放置 / 左键消除 · Ctrl+Z 撤销 · L 关闭</span>
        </footer>
      </div>
    </div>
  );
}


