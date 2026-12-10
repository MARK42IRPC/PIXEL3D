// Descriptions for the flags registered in cli.mjs. Keep the parser as the source of truth for membership/types.
const commands = {
  init: ['创建工作工程，或复制原生工程', 'init --project artifacts/demo --palette default'],
  apply: ['执行或试运行原子建模批次', 'apply --project artifacts/demo --file ops.json --dry-run --json'],
  preview: ['渲染一组视角', 'preview --project artifacts/demo --views topdown,hero'],
  art: ['生成六视角、单独审查图和美术审查包', 'art --project artifacts/demo --size 1200x900'],
  review: ['结构验收，可同时渲染', 'review --project artifacts/demo --no-render --expected-islands 1 --json'],
  inspect: ['查询工程、材质、孤岛、标记、切片和纵列', 'inspect --project artifacts/demo --islands --markers --json'],
  export: ['导出 GLB、STL、原生工程或延时摄影', 'export --project artifacts/demo --kind glb --texels 2'],
  verify: ['校验并通过浏览器回读 GLB', 'verify --file demo.glb --views hero,closeup'],
  history: ['列出或切换工程历史快照', 'history --project artifacts/demo --action list --json'],
  help: ['显示索引、命令详情或批操作目录', 'help --ops --json'],
};
const flags = {
  project: ['目录', '工作工程目录', 'artifacts/agent/scene'], json: ['', '输出单个 JSON 对象', false],
  help: ['', '显示当前命令的参数及示例', false],
  name: ['名称', '工程显示名，1–80 字符；省略时由来源或目录推断'],
  from: ['工程文件', '复制该原生工程；不可与 --palette 同用'],
  palette: ['调色板', 'init: nature|default；inspect: 列出全部材质及用量', 'nature'],
  force: ['', '允许 init 覆盖已有工程；先留快照', false],
  mm: ['毫米', '每体素物理尺寸，0.1–100；export 仅用于 STL'],
  file: ['路径', 'apply: 批次 JSON，- 表示 stdin；verify: GLB 路径'],
  op: ['JSON', '单条操作对象，与 --file 互斥'],
  fresh: ['', '清空几何后执行完整配方，保留调色板/标记/设置，不可与 --protect 同用', false],
  'dry-run': ['', '只计算，不写入工程或抓帧', false],
  protect: ['盒', '保护已有体素；格式 x0,y0,z0,x1,y1,z1，含边界'],
  label: ['标签', '为历史快照设置标签', 'apply'],
  capture: ['', '默认给批处理各步骤抓延时帧，可被单条操作的 capture 盖写', false],
  'capture-focus': ['盒', '延时摄影固定构图范围'],
  views: ['列表', '逗号分隔：hero,front,side,back,top,topdown,low,closeup,isometric；组合 sheet,turnaround,eye,plan'],
  size: ['宽x高', '渲染尺寸，如 960x720'],
  zoom: ['倍率', '相机缩放倍率'], focus: ['盒', '对焦体素盒，保留附近场景'], target: ['x,y,z', '相机观察点'],
  azimuth: ['度', '方位角；0° 从 +Z 看，90° 从 +X 看'], elevation: ['度', '俯仰角'],
  tight: ['', '紧凑构图', false], out: ['路径', '覆盖命令默认输出路径；查看对应命令说明'],
  mode: ['模式', 'pbr|clay|albedo', 'pbr'], lighting: ['预设', 'studio|golden|sunset|overcast|night', 'studio'],
  exposure: ['曝光', '调整预览曝光'], 'no-ground': ['', '不渲染背景地面', false],
  cols: ['列数', '总览图列数'], tile: ['宽x高', '总览图单张网格尺寸'],
  'no-render': ['', '只做结构检查', false], footprint: ['宽x深', '精确检查 XZ 包围盒尺寸'],
  'min-score': ['分数', '验收最低分'], 'max-detached': ['体素数', '可接受的最多分离体素'],
  profile: ['预设或 x,z', 'review: landscape|prop|hard-surface；inspect: 查看 x,z 纵列'],
  'expected-islands': ['数量', '验收的目标孤岛数'], slice: ['y', '指定高度的水平切片，如 --slice=0'],
  region: ['盒', '限制水平切片的空间范围'], islands: ['', '列出孤岛及编号', false], markers: ['', '列出场景／镜像原点和空物体', false],
  kind: ['类型', 'glb|pixel3d|stl|timelapse', 'glb'], texels: ['像素', '每体素面纹素数，1–32'],
  'no-atlas': ['', '仅使用材质因子，不生成图集；不可与 --texels 或 --bake 同用', false],
  split: ['', '按连通孤岛拆件；不支持 timelapse', false], parts: ['编号列表', '仅导出列出的孤岛，如 2,4；要求 --split'],
  bake: ['', '执行 GLB 光照烘焙，而不是只输出表面图集', false],
  bevel: ['比例', 'GLB 倒角比例，0–0.25', 0.25], samples: ['样本', 'GLB 烘焙样本上限，1–65536'],
  bounces: ['次数', 'GLB 烘焙弹射上限，1–64'],
  'texture-compression': ['模式', 'GLB 图集编码：lossless|jpeg-95', 'lossless'],
  backend: ['后端', 'GLB 烘焙后端 auto|cpu|webgpu；显式 webgpu 要求 --bake，不回退', 'auto'],
  fps: ['帧率', '延时摄影输出帧率'], hold: ['秒', '延时摄影结尾定格时长'],
  duration: ['秒', '延时摄影成片时长，与 --fps/--hold 互斥'], frames: ['目录', '另外导出 PNG 帧到指定目录'],
  action: ['动作', 'list|undo|redo|restore', 'list'], step: ['序号', 'restore 时指定快照序号'],
  ops: ['', '列出批操作及其参数', false], command: ['命令', '只显示一个命令的参数'],
};
const overrides = {
  'inspect.palette': ['', '列出全部材质及用量', false],
  'init.palette': ['调色板', 'nature|default；不可与 --from 同用', 'nature'],
  'review.profile': ['预设', 'landscape|prop|hard-surface'],
  'inspect.profile': ['x,z', '查询给定 x,z 的纵列'],
  'apply.file': ['路径', '批次 JSON 文件；- 表示从标准输入读取'],
  'verify.file': ['路径', '要校验和回读的 GLB，默认工程 exports 目录内同名 GLB'],
  'preview.out': ['目录', '输出图像目录'], 'review.out': ['目录', '输出审查报告及图像目录'],
  'art.out': ['目录', '输出审查包目录'], 'verify.out': ['目录', '输出回读报告及图像目录'],
  'export.out': ['路径', '单件为文件路径；拆件可用目录或带扩展名的文件名前缀'],
};
const aliases = { apply: ['batch'], preview: ['render'] };
const usageNotes = [
  '参数可写成 --key=value；以负数开头的坐标建议使用这个形式。',
  '退出码：0 成功，1 输入/执行失败，2 结构验收未通过。',
  '运行 help --ops --json 获取批操作索引；运行 <命令> --help --json 获取命令参数。',
];
export function describeCli(registry, common, selected) {
  if (selected && !Object.hasOwn(registry, selected)) throw new Error(`未知命令 ${selected}`);
  const keys = selected ? [selected] : Object.keys(registry);
  const index = keys.map((name) => {
    const [description, example] = commands[name];
    const parameters = Object.entries({ ...common, ...registry[name][1], help: { type: 'boolean' } }).map(([flag, { type }]) => {
      const entry = overrides[`${name}.${flag}`] ?? flags[flag];
      if (!entry) throw new Error(`缺少帮助描述：${name} --${flag}`);
      const [value, summary, initial] = entry;
      return { flag: `--${flag}`, type, ...(type === 'string' && value ? { value } : {}), description: summary, ...(initial === undefined ? {} : { default: initial }) };
    });
    return { name, description, aliases: aliases[name] ?? [], parameters, example: `node tools/agent/cli.mjs ${example}` };
  });
  const title = 'PIXEL3D Agent CLI · node tools/agent/cli.mjs <命令>';
  const lines = selected
    ? index.flatMap(({ name, description, parameters, example }) => [
        `${name} — ${description}`, '', ...parameters.map(({ flag, value, description: summary, default: initial }) => `  ${(flag + (value ? ` <${value}>` : '')).padEnd(30)} ${summary}${initial === undefined ? '' : `（默认 ${initial}）`}`), '', `示例：${example}`,
      ])
    : index.map(({ name, description, aliases: names }) => `  ${name.padEnd(10)} ${description}${names.length ? `（别名：${names.join(', ')}）` : ''}`);
  return { index, notes: usageNotes, text: [title, '', ...lines, '', ...usageNotes].join('\n') };
}
