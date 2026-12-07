import { useEffect, useId, useRef, useState } from 'react';
import type { EmptyMarker } from '../core/markers';
import type { ProjectSettings } from '../core/serialize';
import { editor } from '../editor/Editor';
import { HDRI_OPTIONS, type HdriPreset } from '../render/environment';
import { BuildTools } from './BuildTools';
import { ExportPage } from './ExportDialog';
import { HelpPage } from './HelpOverlay';
import { MaterialsPage } from './MaterialLibrary';
import { MirrorPreview } from './MirrorPreview';
import { useEditor } from './useEditor';
import './editorMenu.css';

export type MenuPage = 'materials' | 'tools' | 'render' | 'export' | 'help';

const PAGES: ReadonlyArray<{ id: MenuPage; label: string; tag: string }> = [
  { id: 'materials', label: '材质', tag: 'MATERIALS' },
  { id: 'tools', label: '工具', tag: 'TOOLS' },
  { id: 'render', label: '渲染', tag: 'RENDER' },
  { id: 'export', label: '导出', tag: 'EXPORT' },
  { id: 'help', label: '帮助', tag: 'HELP' },
];

const AXES = ['x', 'y', 'z'] as const;
const DIAGONALS = [
  ['xyPositive', '+XY 45°'], ['xyNegative', '−XY 45°'],
  ['yzPositive', '+YZ 45°'], ['yzNegative', '−YZ 45°'],
  ['zxPositive', '+ZX 45°'], ['zxNegative', '−ZX 45°'],
] as const;
const RENDER_SCALES = [0.25, 0.35, 0.5, 0.75, 1];
const SAMPLE_LIMITS = [1, 4, 8, 16, 32, 64, 96];

// Keep the selected values when the menu closes, for the lifetime of this editor session.
let raytraceOptions = { scale: 0.5, samples: 16 };

export function EditorMenu({ page, onPageChange, onClose, onEditMarker }: {
  page: MenuPage;
  onPageChange(page: MenuPage): void;
  onClose(): void;
  onEditMarker?(marker: EmptyMarker): void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [visitedExport, setVisitedExport] = useState(page === 'export');

  useEffect(() => {
    if (page === 'export') setVisitedExport(true);
  }, [page]);

  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return (
    <div className="panel-backdrop editor-menu-backdrop" onMouseDown={onClose}>
      <div ref={panelRef} className="panel editor-menu" role="dialog" aria-modal="true" aria-labelledby={titleId}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const focusable = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]',
          ) ?? []).filter((element) => element.getClientRects().length > 0 && element.tabIndex >= 0);
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first && last) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last && first) {
            event.preventDefault();
            first.focus();
          }
        }}>
        <header className="editor-menu-header">
          <div className="editor-menu-brand">
            <span className="editor-menu-brand-mark" aria-hidden="true">P3</span>
            <div>
              <h2 id={titleId}>编辑菜单</h2>
              <span className="mono">PIXEL3D EDITOR</span>
            </div>
          </div>
          <button ref={closeRef} type="button" className="icon-button" aria-label="关闭编辑菜单" title="关闭编辑菜单" onClick={onClose}>✕</button>
        </header>
        <div className="editor-menu-main">
          <nav className="editor-menu-nav" aria-label="编辑菜单页">
            {PAGES.map(({ id, label, tag }, index) => (
              <button key={id} type="button" aria-current={page === id ? 'page' : undefined}
                onClick={() => onPageChange(id)}>
                <span className="menu-nav-index mono" aria-hidden="true">0{index + 1}</span>
                <span>{label}</span>
                <small className="mono" aria-hidden="true">{tag}</small>
              </button>
            ))}
          </nav>
          {page === 'materials' && <div className="editor-menu-page editor-materials-page"><MaterialsPage /></div>}
          {page === 'tools' && (
            <div className="editor-menu-page menu-tools-page">
              <BuildTools onEditMarker={onEditMarker} />
              <ToolPreferences />
            </div>
          )}
          {page === 'render' && <div className="editor-menu-page"><RenderPage /></div>}
          {(page === 'export' || visitedExport) && (
            <div className="editor-menu-page menu-export-page" hidden={page !== 'export'}><ExportPage /></div>
          )}
          {page === 'help' && <div className="editor-menu-page menu-help-page"><HelpPage /></div>}
        </div>
      </div>
    </div>
  );
}

export function SettingsMenu({ onClose }: { onClose(): void }) {
  const [page, setPage] = useState<MenuPage>('render');
  return <EditorMenu page={page} onPageChange={setPage} onClose={onClose} />;
}

function RenderPage() {
  const state = useEditor();
  const [quality, setQuality] = useState(raytraceOptions);
  const updateQuality = (options: Partial<typeof raytraceOptions>) => {
    raytraceOptions = { ...raytraceOptions, ...options };
    setQuality(raytraceOptions);
    editor.activeRenderer?.setRaytraceOptions(options);
  };

  return (
    <div className="menu-settings">
      <h2 className="menu-page-heading">渲染与环境</h2>
      <div className="menu-settings-grid">
        <section className="settings-section">
          <h3 className="section-title">视口</h3>
          <div className="settings-row">
            <span>渲染模式</span>
            <div className="settings-segmented" role="group" aria-label="渲染模式">
              <button type="button" aria-pressed={state.renderMode === 'raster'}
                onClick={() => editor.setRenderMode('raster')}>光栅</button>
              <button type="button" aria-pressed={state.renderMode === 'raytracing'}
                onClick={() => editor.setRenderMode('raytracing')}>光追</button>
            </div>
          </div>
          <div className="settings-row">
            <span>相机</span>
            <div className="settings-segmented" role="group" aria-label="相机模式">
              <button type="button" aria-pressed={state.cameraMode === 'fly'}
                onClick={() => editor.setCameraMode('fly')}>第一人称</button>
              <button type="button" aria-pressed={state.cameraMode === 'orbit'}
                onClick={() => editor.setCameraMode('orbit')}>环绕</button>
            </div>
          </div>
          <label className="settings-row">
            <span>环境光 HDR</span>
            <select className="settings-select" value={state.hdri}
              onChange={(event) => editor.setHdri(event.target.value as HdriPreset)}>
              {HDRI_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
        </section>
        <section className="settings-section">
          <h3 className="section-title">光追预览</h3>
          <label className="settings-row">
            <span>分辨率比例</span>
            <select className="settings-select" value={quality.scale}
              onChange={(event) => updateQuality({ scale: Number(event.target.value) })}>
              {RENDER_SCALES.map((scale) => <option key={scale} value={scale}>{Math.round(scale * 100)}%</option>)}
            </select>
          </label>
          <label className="settings-row">
            <span>采样上限</span>
            <select className="settings-select" value={quality.samples}
              onChange={(event) => updateQuality({ samples: Number(event.target.value) })}>
              {SAMPLE_LIMITS.map((samples) => <option key={samples} value={samples}>{samples} spp</option>)}
            </select>
          </label>
          <div className="settings-row">
            <span>视口状态</span>
            <output className="settings-status mono">
              {state.renderMode === 'raytracing' && state.raytraceBackend
                ? `${state.raytraceBackend.toUpperCase()} · ${state.raytrace?.samples ?? 0} spp`
                : `${state.fps} fps`}
            </output>
          </div>
          {state.renderMode === 'raytracing' && state.raytraceBackend === 'cpu' && (
            <p className="settings-note">CPU 回退预览的分辨率比例最高为 20%。</p>
          )}
        </section>
      </div>
      <p className="settings-note menu-settings-credit">HDR：Steam Blender · CC0</p>
    </div>
  );
}

function SettingsSwitch({ label, checked, onChange }: {
  label: string;
  checked: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <div className="settings-row">
      <span>{label}</span>
      <button type="button" className="settings-toggle" role="switch"
        aria-label={label} aria-checked={checked} onClick={() => onChange(!checked)}>
        <span aria-hidden="true" className="settings-toggle-track" />
        <span aria-hidden="true">{checked ? '开启' : '关闭'}</span>
      </button>
    </div>
  );
}

function ToolPreferences() {
  const state = useEditor();
  const { preview, mirror } = state;
  const octant = mirror.x && mirror.z && mirror.zxPositive && mirror.zxNegative
    && !mirror.y && !mirror.xyPositive && !mirror.xyNegative && !mirror.yzPositive && !mirror.yzNegative;
  return (
    <div className="menu-settings menu-tool-preferences">
      <div className="menu-settings-grid">
        <section className="settings-section">
          <h3 className="section-title">工程规则</h3>
          <label className="settings-row">
            <span>体素连通规则</span>
            <select className="settings-select" value={state.settings.connectivity ?? 'faces'}
              onChange={(event) => editor.setProjectSettings({ connectivity: event.target.value as ProjectSettings['connectivity'] })}>
              <option value="faces">标准六面连通</option>
              <option value="edges">允许棱边相连</option>
              <option value="floating">允许悬空</option>
            </select>
          </label>
          <label className="settings-row">
            <span>导出原点</span>
            <select className="settings-select" value={state.settings.originMode ?? 'odd'}
              onChange={(event) => editor.setProjectSettings({ originMode: event.target.value === 'even' ? 'even' : 'odd' })}>
              <option value="odd">奇数 · 体素中心</option>
              <option value="even">偶数 · 网格角点</option>
            </select>
          </label>
        </section>
        <section className="settings-section">
          <h3 className="section-title">镜像编辑</h3>
          <label className="settings-row">
            <span>对称模式</span>
            <select className="settings-select" value={state.settings.symmetryMode ?? 'odd'}
              onChange={(event) => editor.setProjectSettings({ symmetryMode: event.target.value === 'odd' ? 'odd' : 'even' })}>
              <option value="odd">奇数 · 穿过体素中心</option>
              <option value="even">偶数 · 穿过体素边界</option>
            </select>
          </label>
          <label className="settings-row">
            <span>镜像原点朝向</span>
            <select className="settings-select" value={state.settings.mirrorFacing ?? 'normal'}
              onChange={(event) => editor.setMirrorFacing(event.target.value as NonNullable<typeof state.settings.mirrorFacing>)}>
              <option value="normal">放置时法向</option>
              {['+x', '-x', '+y', '-y', '+z', '-z'].map((facing) => (
                <option key={facing} value={facing}>{facing.toUpperCase()}</option>
              ))}
            </select>
          </label>
          <div className="settings-row">
            <span>对称轴</span>
            <div className="settings-checkboxes">
              {AXES.map((axis) => (
                <label className={`settings-check${state.mirror[axis] ? ' active' : ''}`} key={axis}>
                  <input type="checkbox" checked={state.mirror[axis]}
                    onChange={(event) => editor.setMirrorAxis(axis, event.target.checked)}
                    aria-label={`${axis.toUpperCase()} 轴镜像`} />
                  <span>{axis.toUpperCase()}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="mirror-diagonals">
            <div className="settings-row">
              <span>45° 镜像</span>
              <button type="button" className="small-button" aria-pressed={!!octant} title="使用局部 ZX 平面的八角镜像"
                onClick={() => editor.setMirrorAxes({ x: !octant, y: false, z: !octant, zxPositive: !octant, zxNegative: !octant })}>
                八角模式
              </button>
            </div>
            <div className="settings-checkboxes mirror-diagonal-grid" role="group" aria-label="45 度镜像面">
              {DIAGONALS.map(([key, label]) => (
                <label className={`settings-check${mirror[key] ? ' active' : ''}`} key={key}>
                  <input type="checkbox" checked={!!mirror[key]} onChange={(event) => editor.setMirrorAxis(key, event.target.checked)} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
          <MirrorPreview mirror={mirror} markers={state.markers} settings={state.settings} />
        </section>
        <section className="settings-section">
          <h3 className="section-title">预览</h3>
          <div className="settings-row">
            <span>预览模式</span>
            <div className="settings-segmented" role="group" aria-label="预览模式">
              <button type="button" aria-pressed={preview.mode === 'wireframe'}
                onClick={() => editor.setPreviewSettings({ mode: 'wireframe' })}>线框</button>
              <button type="button" aria-pressed={preview.mode === 'ghost'}
                onClick={() => editor.setPreviewSettings({ mode: 'ghost' })}>幽灵</button>
            </div>
          </div>
          <SettingsSwitch label="内部剔除" checked={preview.cullInternal}
            onChange={(cullInternal) => editor.setPreviewSettings({ cullInternal })} />
          <SettingsSwitch label="背面剔除" checked={preview.cullBackFaces}
            onChange={(cullBackFaces) => editor.setPreviewSettings({ cullBackFaces })} />
        </section>
        <section className="settings-section">
          <h3 className="section-title">交互</h3>
          <SettingsSwitch label="音效" checked={state.soundEnabled} onChange={() => editor.toggleSound()} />
          <SettingsSwitch label="粒子" checked={state.particlesEnabled} onChange={() => editor.toggleParticles()} />
          <label className="settings-row">
            <span>左右键冷却</span>
            <span className="settings-inline">
              <input type="number" min={0} max={1000} step={10} value={state.editCooldownMs}
                onChange={(event) => editor.setEditCooldown(Number(event.target.value))} />
              <code>ms</code>
            </span>
          </label>
        </section>
      </div>
    </div>
  );
}
