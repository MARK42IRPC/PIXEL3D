import { editor } from '../editor/Editor';
import { useEditor } from './useEditor';

interface TopBarProps {
  onExport(): void;
  onMenu(): void;
}

export function TopBar({ onExport, onMenu }: TopBarProps) {
  const state = useEditor();

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">▚</span>
        <span className="brand-name">PIXEL3D</span>
        <span className="brand-version">v0.1</span>
      </div>

      <input
        className="project-name"
        value={state.projectName}
        spellCheck={false}
        aria-label="工程名称"
        onChange={(event) => editor.renameProject(event.target.value)}
      />

      <div className="stats mono">
        <span>{state.voxelCount.toLocaleString()} 体素</span>
        <span>{state.chunkCount} chunk</span>
        <span>{state.triangles.toLocaleString()} 三角面</span>
        {state.renderMode === 'raytracing' ? (
          <span className="accent">
            {state.raytraceBackend === 'gpu' ? 'GPU · ' : state.raytraceBackend === 'cpu' ? 'CPU · ' : ''}
            {state.raytrace?.message
              ? state.raytrace.message
              : state.raytrace
                ? `${state.raytrace.samples}/${state.raytrace.target} spp`
                : '准备中'}
          </span>
        ) : (
          <span className={state.fps < 40 ? 'warn' : undefined}>{state.fps} fps</span>
        )}
      </div>

      <div className="topbar-actions">
        <button type="button" className={`settings-toggle${state.timelapse.recording ? ' active' : ''}`}
          aria-label="连续抓帧" aria-pressed={state.timelapse.recording}
          title="延时摄影 · 每次完成建模操作时抓帧" onClick={() => editor.toggleTimelapseRecording()}>
          录帧{state.timelapse.count > 0 ? ` · ${state.timelapse.count}` : ''}
        </button>
        <button type="button" className={`settings-toggle${state.timelapse.next ? ' active' : ''}`}
          aria-label="仅抓下一帧" aria-pressed={state.timelapse.next}
          title="延时摄影 · 仅在下一次有效建模操作后抓帧" onClick={() => editor.toggleNextTimelapseFrame()}>
          下一帧
        </button>
        <button
          type="button"
          className="menu-button"
          onClick={onMenu}
          title="菜单与设置 (Esc)"
        >
          菜单
        </button>
        <button type="button" className="ghost-button" onClick={onExport}>
          导出
        </button>
      </div>
    </header>
  );
}
