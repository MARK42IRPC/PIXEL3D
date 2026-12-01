import { editor } from '../editor/Editor';
import { HDRI_OPTIONS, type HdriPreset } from '../render/environment';
import { useEditor } from './useEditor';

const AXES: Array<{ key: 'x' | 'y' | 'z'; label: string }> = [
  { key: 'x', label: 'X' },
  { key: 'y', label: 'Y' },
  { key: 'z', label: 'Z' },
];

export function SettingsMenu({ onClose }: { onClose(): void }) {
  const state = useEditor();
  return (
    <div className="panel-backdrop" onMouseDown={onClose}>
      <div className="panel settings-panel" onMouseDown={(event) => event.stopPropagation()}>
        <header className="panel-header">
          <div>
            <h2>菜单 / SETTINGS</h2>
            <p>渲染、环境、交互与镜像设置集中在这里。Esc 关闭。</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭菜单" onClick={onClose}>✕</button>
        </header>

        <div className="settings-body">
          <section className="settings-section">
            <h3 className="section-title">渲染</h3>
            <div className="settings-row">
              <span>模式</span>
              <div className="settings-segmented" role="group" aria-label="渲染模式">
                <button
                  type="button"
                  className={state.renderMode === 'raster' ? 'active' : undefined}
                  onClick={() => editor.setRenderMode('raster')}
                >
                  光栅
                </button>
                <button
                  type="button"
                  className={state.renderMode === 'raytracing' ? 'active' : undefined}
                  onClick={() => editor.setRenderMode('raytracing')}
                >
                  光追
                </button>
              </div>
            </div>
            <div className="settings-row">
              <span>环境光</span>
              <select
                className="settings-select"
                value={state.hdri}
                onChange={(event) => editor.setHdri(event.target.value as HdriPreset)}
                aria-label="环境光 HDR"
              >
                {HDRI_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            </div>
            <div className="settings-row">
              <span>相机</span>
              <button
                type="button"
                className={`settings-toggle${state.cameraMode === 'orbit' ? ' active' : ''}`}
                aria-pressed={state.cameraMode === 'orbit'}
                onClick={() => editor.setCameraMode(state.cameraMode === 'fly' ? 'orbit' : 'fly')}
              >
                {state.cameraMode === 'fly' ? '第一人称' : '环绕查看'}
              </button>
            </div>
            {state.renderMode === 'raytracing' && (
              <p className="settings-note">
                光追与光栅操作一致：WASD 移动 · 左键摧毁 · 右键放置 · 中键或 F 拾取
              </p>
            )}
          </section>

          <section className="settings-section">
            <h3 className="section-title">镜像编辑</h3>
            <div className="settings-row">
              <span>对称轴</span>
              <div className="settings-checkboxes">
                {AXES.map((axis) => (
                  <label className={`settings-check${state.mirror[axis.key] ? ' active' : ''}`} key={axis.key}>
                    <input
                      type="checkbox"
                      checked={state.mirror[axis.key]}
                      onChange={(event) => editor.setMirrorAxis(axis.key, event.target.checked)}
                      aria-label={`${axis.label} 轴镜像`}
                    />
                    <span>{axis.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <p className="settings-note">以世界原点为对称中心；多轴同时开启会生成所有组合。</p>
          </section>

          <section className="settings-section">
            <h3 className="section-title">交互</h3>
            <div className="settings-row">
              <span>音效</span>
              <button
                type="button"
                className={`settings-toggle${state.soundEnabled ? ' active' : ''}`}
                aria-pressed={state.soundEnabled}
                onClick={() => editor.toggleSound()}
              >
                {state.soundEnabled ? '开启' : '关闭'}
              </button>
            </div>
            <div className="settings-row">
              <span>粒子</span>
              <button
                type="button"
                className={`settings-toggle${state.particlesEnabled ? ' active' : ''}`}
                aria-pressed={state.particlesEnabled}
                onClick={() => editor.toggleParticles()}
              >
                {state.particlesEnabled ? '开启' : '关闭'}
              </button>
            </div>
            <label className="settings-row">
              <span>左右键冷却</span>
              <span className="settings-inline">
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step={10}
                  value={state.editCooldownMs}
                  onChange={(event) => editor.setEditCooldown(Number(event.target.value))}
                />
                <code>ms</code>
              </span>
            </label>
          </section>
        </div>

        <footer className="panel-footer mono">
          <span>HDR 来自 Steam Blender · CC0</span>
          <span className="settings-status">
            {state.renderMode === 'raytracing' && state.raytraceBackend
              ? `${state.raytraceBackend.toUpperCase()} · ${state.raytrace?.samples ?? 0} spp`
              : `${state.fps} fps`}
          </span>
        </footer>
      </div>
    </div>
  );
}
