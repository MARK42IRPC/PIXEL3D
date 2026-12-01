import { useEffect } from 'react';
import { editor } from '../editor/Editor';
import { isTypingTarget } from '../render/input';
import { CanvasStage } from './CanvasStage';
import { TopBar } from './TopBar';
import { Hotbar } from './Hotbar';
import { MaterialLibrary } from './MaterialLibrary';
import { HelpOverlay } from './HelpOverlay';
import { Toast } from './Toast';
import { ExportDialog } from './ExportDialog';
import { SettingsMenu } from './SettingsMenu';
import { useState } from 'react';
import { useEditor } from './useEditor';
import { BrushSizePanel, ToolReadout } from './BuildTools';

export function App() {
  const state = useEditor();
  const [helpOpen, setHelpOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** Any full-screen panel: it owns the pointer, the crosshair and the HUD. */
  const modalOpen = menuOpen || helpOpen || exportOpen || state.inventoryOpen || state.brushSizeOpen;

  useEffect(() => {
    editor.setControlsEnabled(!modalOpen);
  }, [modalOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === 'Escape') {
        if (document.pointerLockElement) {
          // The browser consumes Esc to release pointer lock; Esc cannot both
          // unlock and open a panel in the same event.
          return;
        }
        if (menuOpen) {
          setMenuOpen(false);
        } else if (helpOpen) {
          setHelpOpen(false);
        } else if (exportOpen) {
          setExportOpen(false);
        } else if (editor.inventoryVisible) {
          editor.setInventoryOpen(false);
        } else if (state.brushSizeOpen) {
          editor.setBrushSizePanelOpen(false);
        } else {
          setMenuOpen(true);
        }
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (menuOpen || helpOpen || exportOpen) return;
      if (event.code === 'KeyE') {
        event.preventDefault();
        editor.toggleInventory();
      } else if (/^Digit[1-9]$/.test(event.code)) {
        editor.selectSlot(Number(event.code.slice(5)) - 1);
      } else if (event.code === 'KeyH' || event.code === 'F1') {
        event.preventDefault();
        setHelpOpen((open) => !open);
      } else if (event.code === 'KeyF') {
        const hit = editor.pickCenter();
        if (hit) editor.pickMaterial(hit.material);
        else editor.flash('准星没有对准方块');
      } else if (event.code === 'KeyB') {
        event.preventDefault();
        editor.cycleBrushShape();
      } else if (event.code === 'KeyR') {
        event.preventDefault();
        editor.cycleBrushAxis();
      } else if (event.code === 'KeyC') {
        event.preventDefault();
        editor.cycleBrushAnchor();
      } else if (event.code === 'KeyL') {
        event.preventDefault();
        editor.toggleBrushSizePanel();
      } else if (event.code === 'KeyZ' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (event.shiftKey) editor.redo();
        else editor.undo();
      } else if (event.code === 'KeyN' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (window.confirm('新建工程会丢弃当前未保存的内容，继续？')) editor.newProject();
      } else if (event.code === 'KeyS' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        setExportOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen, helpOpen, exportOpen, state.brushSizeOpen]);

  return (
    <div className="app">
      <CanvasStage />
      <TopBar
        onExport={() => {
          setHelpOpen(false);
          setMenuOpen(false);
          setExportOpen(true);
        }}
        onMenu={() => {
          setHelpOpen(false);
          setExportOpen(false);
          setMenuOpen((open) => !open);
        }}
      />
      {state.locked && !modalOpen && <div className="locked-hint">ESC / ALT 退出视角</div>}
      <Crosshair visible={state.locked && !modalOpen} />
      {/* Hotbar and readouts share one dock, so the stack can never collide
          with the hotbar no matter how tall the slots get. */}
      {!modalOpen && (
        <div className="bottom-dock">
          {state.hovered && <HoverReadout />}
          <ToolReadout />
          <Hotbar />
        </div>
      )}
      {!state.locked && !modalOpen && <StartHint />}
      {state.inventoryOpen && <MaterialLibrary />}
      {state.brushSizeOpen && <BrushSizePanel />}
      {helpOpen && <HelpOverlay onClose={() => setHelpOpen(false)} />}
      {menuOpen && <SettingsMenu onClose={() => setMenuOpen(false)} />}
      {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} />}
      {/* A toast on top of a panel would just cover it, so it stays hidden. */}
      {!modalOpen && <Toast message={state.message} />}
    </div>
  );
}

function Crosshair({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div className="crosshair" aria-hidden="true">
      <span />
      <span />
    </div>
  );
}

function HoverReadout() {
  const state = useEditor();
  const hit = state.hovered;
  if (!hit) return null;
  const material = state.materials.find((item) => item.id === hit.material);
  return (
    <div className="hover-readout">
      <span className="mono">{hit.x}, {hit.y}, {hit.z}</span>
      <span className="sep">·</span>
      <span>{material ? material.name : '基准平面'}</span>
    </div>
  );
}

function StartHint() {
  return (
    <div className="start-hint">
      <strong>点击画面开始建造</strong>
      <span>空场景已就绪 · 右键在基准平面放置第一块</span>
      <span>WASD 移动 · 左键拆除 · 中键或 F 拾取材质</span>
      <span>E 材质库 · Ctrl+Z 撤销 · H 帮助</span>
    </div>
  );
}





