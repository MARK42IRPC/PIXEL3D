const ROWS: [string, string][] = [
  ['点击画面', '进入第一人称并锁定鼠标'],
  ['WASD', '前后左右移动'],
  ['空格 / Shift', '上升 / 下降'],
  ['Ctrl', '按住加速'],
  ['左键', '拆除方块'],
  ['右键', '放置方块；曲线与三角面每次添加一个控制点'],
  ['三角面', '在建造工具中调整厚度；右键选第三个不共线的点时自动建面'],
  ['Y / N', '沿曲线放置 / 消除体素'],
  ['Backspace', '移除最后一个曲线或三角面控制点'],
  ['中键 / F', '拾取准星下方块的材质'],
  ['Ctrl+T', '在材质栏与标定工具栏之间切换，也可点击底部按钮'],
  ['1–9 / 滚轮', '切换快捷栏槽位；标定工具栏使用 1–3'],
  ['R', '编辑高亮空物体的名称、旋转和锚点；未瞄准空物体时调整笔刷方向'],
  ['C', '调整笔刷锚点'],
  ['E / L', '打开菜单 / 直达工具页'],
  ['Ctrl+S', '打开导出页'],
  ['Ctrl+Z / Ctrl+Shift+Z', '撤销 / 重做'],
  ['Esc / Alt', '释放鼠标；未锁定时 Esc 打开或关闭菜单'],
];

export function HelpPage() {
  return (
    <div className="help-grid">
      {ROWS.map(([key, description]) => (
        <div className="help-row" key={key}>
          <kbd>{key}</kbd><span>{description}</span>
        </div>
      ))}
    </div>
  );
}
