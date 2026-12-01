const ROWS: Array<[string, string]> = [
  ['点击画面', '进入第一人称并锁定鼠标'],
  ['W A S D', '前后左右移动'],
  ['Space / Shift', '上升 / 下降'],
  ['Ctrl', '按住加速'],
  ['左键', '摧毁方块（可拖动）'],
  ['右键', '放置方块（可拖动）'],
  ['中键 / F', '拾取鼠标下的材质到当前槽位'],
  ['左 / 右键冷却', '140 ms，防止单击产生连续操作'],
  ['1–9 / 滚轮', '切换快捷栏'],
  ['B', '切换建造形状：单点 / 长条 / 平面 / 球体 / 立方体'],
  ['R', '切换方向：跟随准星法线，或依次锁定 +X / -X / +Y / -Y / +Z / -Z'],
  ['C', '切换锚点：中心点 / 角落 / 边中心 / 面中心'],
  ['Ctrl+S', '打开导出面板（含工程 JSON / 自动保存列表）'],
  ['L', '打开建造工具面板：形状 / 方向 / 锚点 / 尺寸'],
  ['E', '打开 / 关闭材质库'],
  ['Ctrl+Z / Ctrl+Shift+Z', '撤销 / 重做'],
  ['Esc', '退出鼠标锁定；再次按下打开 / 关闭设置菜单'],
  ['Alt', '强制退出鼠标锁定'],
  ['H / F1', '显示本帮助'],
  ['光追 / 光栅', '操作完全一致，光追仅替换预览画面'],
];

export function HelpOverlay({ onClose }: { onClose(): void }) {
  return (
    <div className="panel-backdrop" onMouseDown={onClose}>
      <div className="panel help-panel" onMouseDown={(event) => event.stopPropagation()}>
        <header className="panel-header">
          <div>
            <h2>操作 / CONTROLS</h2>
            <p>搭、拆、撤销、拾取是使用频率最高的四个动作。</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose}>✕</button>
        </header>
        <div className="help-grid">
          {ROWS.map(([key, description]) => (
            <div className="help-row" key={key}>
              <kbd>{key}</kbd>
              <span>{description}</span>
            </div>
          ))}
        </div>
        <footer className="panel-footer mono">
          v0.1 · 光栅 / 光追预览 · 导出 GLB（可选光追烘焙贴图）/ STL / 工程 JSON
        </footer>
      </div>
    </div>
  );
}

