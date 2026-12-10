import { useEffect, useState } from 'react';
import { editor } from '../editor/Editor';
import { CURVE_MAX_POINTS } from '../core/curve';
import { isTypingTarget } from '../render/input';
import { CanvasStage } from './CanvasStage';
import { TopBar } from './TopBar';
import { Hotbar } from './Hotbar';
import { Toast } from './Toast';
import { EditorMenu, type MenuPage } from './SettingsMenu';
import { useEditor } from './useEditor';
import { MARKER_TOOL_LABELS, ToolReadout } from './BuildTools';
import { MaterialPreview } from './MaterialPreview';
import { EmptyMarkerDialog } from './EmptyMarkerDialog';
import type { EmptyMarker } from '../core/markers';

export function App() {
  const state = useEditor();
  const [menuOpen, setMenuOpen] = useState(false);
  const [page, setPage] = useState<MenuPage>('materials');
  const [editedMarker, setEditedMarker] = useState<EmptyMarker | null>(null);
  const overlayOpen = menuOpen || editedMarker !== null;

  useEffect(() => {
    editor.setControlsEnabled(!overlayOpen);
  }, [overlayOpen]);

  useEffect(() => {
    const openPage = (next: MenuPage) => {
      setPage(next);
      setMenuOpen(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (editedMarker) return;
      if (event.code === 'Escape') {
        if (document.pointerLockElement || event.repeat) return;
        setMenuOpen((open) => !open);
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (event.code === 'KeyE' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        if (!event.repeat) setMenuOpen((open) => !open);
        return;
      }
      if (event.code === 'KeyS' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        openPage('export');
        return;
      }
      if (event.code === 'KeyH' || event.code === 'F1') {
        event.preventDefault();
        if (!event.repeat) openPage('help');
        return;
      }
      if (menuOpen) return;
      if (event.code === 'KeyT' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat) editor.toggleMarkerHotbar();
        return;
      }
      const { curve, triangle, brush, cameraMode, markerTool, markerHotbar, markers, hovered } = editor.getSnapshot();
      if (event.code === 'KeyR' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.repeat) return;
        if (hovered?.marker === 'empty') {
          const marker = markers.empties.find(({ cell }) => cell[0] === hovered.x && cell[1] === hovered.y && cell[2] === hovered.z);
          if (marker) {
            event.preventDefault();
            setEditedMarker(marker);
            return;
          }
        }
        if (!markerTool && !curve.enabled && !triangle.enabled && brush.shape !== 'single') editor.cycleBrushAxis();
        return;
      }
      if (/^Digit[1-9]$/.test(event.code) && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const index = Number(event.code.slice(5)) - 1;
        if (markerHotbar) editor.selectMarkerSlot(index);
        else editor.selectSlot(index);
      } else if (event.code === 'KeyF' && cameraMode === 'fly') {
        const hit = editor.pickCenter();
        if (hit?.material) editor.pickMaterial(hit.material);
        else editor.flash('准星没有对准方块');
      } else if ((event.code === 'KeyY' || event.code === 'KeyN') && curve.enabled && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (!event.repeat && curve.points.length) {
          if (event.code === 'KeyN') editor.confirmCurveRemoval();
          else editor.confirmCurvePlacement();
        }
      } else if (triangle.enabled && event.code === 'Backspace') {
        event.preventDefault();
        if (!event.repeat) editor.removeLastTrianglePoint();
      } else if (curve.enabled && event.code === 'Backspace') {
        event.preventDefault();
        if (!event.repeat) editor.removeLastCurvePoint();
      } else if (!markerTool && !curve.enabled && !triangle.enabled && brush.shape !== 'single' && event.code === 'KeyC' && !event.ctrlKey && !event.metaKey) {
        if (!event.repeat) editor.cycleBrushAnchor();
      } else if (event.code === 'KeyL' && !event.ctrlKey && !event.metaKey) {
        if (!event.repeat) openPage('tools');
      } else if (event.code === 'KeyZ' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (event.shiftKey) editor.redo();
        else editor.undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen, editedMarker]);

  return (
    <div className="app">
      <CanvasStage />
      <TopBar onMenu={() => setMenuOpen((open) => !open)} />
      {state.locked && !overlayOpen && <div className="crosshair" aria-hidden="true"><span /><span /></div>}
      {!overlayOpen && (
        <>
          <div className="bottom-dock">
            {state.hovered && <div className="hover-readout">
              <span className="mono">{state.hovered.x}, {state.hovered.y}, {state.hovered.z}</span>
              <span className="sep">·</span>
              <span>{state.hovered.marker
                ? state.hovered.markerName ?? MARKER_TOOL_LABELS[state.hovered.marker]
                : state.materials.find((material) => material.id === state.hovered?.material)?.name ?? '基准平面'}</span>
            </div>}
            <ToolReadout />
            <Hotbar />
          </div>
          <ShortcutBar />
          <Toast message={state.message} />
        </>
      )}
      <MaterialPreview material={state.activeMaterial} hdri={state.hdri} hidden={overlayOpen} />
      {menuOpen && <EditorMenu page={page} onPageChange={setPage} onClose={() => setMenuOpen(false)} onEditMarker={setEditedMarker} />}
      {editedMarker && <EmptyMarkerDialog marker={editedMarker} onClose={() => setEditedMarker(null)} />}
    </div>
  );
}

function ShortcutBar() {
  const { locked, cameraMode, curve, triangle, brush, markerTool, markerHotbar, hovered, canUndo, canRedo } = useEditor();
  const hints: [string, string][] = [['E', '菜单']];
  if (cameraMode === 'orbit') hints.push(['拖动', '环绕'], ['滚轮', '缩放']);
  else if (!locked) hints.push(['点击画面', '开始建造']);
  else {
    hints.push(['WASD', '移动'], ['空格 / Shift', '升降']);
    hints.push(['左键', markerTool ? '移除标记 / 拆除体素' : '拆除']);
    if (markerTool) {
      hints.push(['右键', `放置${MARKER_TOOL_LABELS[markerTool]}`]);
    } else if (triangle.enabled) {
      hints.push(['右键', triangle.points.length === 2 ? '选第三点并建面' : '加控制点']);
      if (triangle.points.length) hints.push(['Backspace', '移除末点']);
    } else if (curve.enabled) {
      if (curve.points.length < CURVE_MAX_POINTS) hints.push(['右键', '加控制点']);
      if (curve.points.length) hints.push(['Y', '沿曲线放置'], ['N', '沿曲线消除'], ['Backspace', '移除末点']);
    } else {
      hints.push(['右键', '放置']);
      if (brush.shape !== 'single') hints.push(hovered?.marker === 'empty' ? ['C', '锚点'] : ['R / C', '方向 / 锚点']);
    }
    if (hovered?.marker === 'empty') hints.push(['R', '编辑空物体']);
    hints.push(['F / 中键', '拾取'], ['Esc', '释放鼠标']);
  }
  hints.push([markerHotbar ? (locked ? '1–3 / 滚轮' : '1–3') : (locked ? '1–9 / 滚轮' : '1–9'),
    markerHotbar ? '切换标定工具' : '切换材质']);
  if (canUndo) hints.push(['Ctrl+Z', '撤销']);
  if (canRedo) hints.push(['Ctrl+Shift+Z', '重做']);
  return (
    <div className="shortcut-bar" aria-label="当前快捷键">
      <button type="button" className="hotbar-switch" aria-pressed={markerHotbar} onClick={() => editor.toggleMarkerHotbar()}>
        <kbd>Ctrl+T</kbd> {markerHotbar ? '返回材质栏' : '标定工具栏'}
      </button>
      {hints.map(([key, label]) => <span key={key}><kbd>{key}</kbd>{label}</span>)}
    </div>
  );
}
