# PIXEL3D Agent CLI 说明书

用于自动化建模、检查、渲染和交付。不需要启动交互式编辑器。以下示例从 PIXEL3D 根目录运行，需先安装项目依赖；推荐 Node.js 22.12+ 或 24 LTS。带图像的预览、审查、抓帧和原生 GLB 回读需要 Chromium / Edge / Chrome；可用 `PIXEL3D_BROWSER` 指定可执行文件。

## 给模型的调用索引

```powershell
node tools/agent/cli.mjs help --json
node tools/agent/cli.mjs help --command apply --json
node tools/agent/cli.mjs export --help --json
node tools/agent/cli.mjs help --ops --json
```

总索引的 `index[]` 包含命令、别名、参数类型、参数说明及示例；命令专用帮助只返回相应命令。操作目录提供批 JSON 的字段说明。不要从命令名称推断未列出的旗标。`batch` 是 `apply` 的别名，`render` 是 `preview` 的别名。

- `--project <目录>` 是工作目录，不是工程 JSON；默认 `artifacts/agent/scene`。
- `--json` 输出 JSON 对象。通常成功为 `ok: true`；`review` 另看 `passed`。退出码 0 为成功，1 为输入、执行或 I/O 失败，2 为结构验收未通过。
- 整数体素坐标 `[x,y,z]`，Y 向上。盒为 `[x0,y0,z0,x1,y1,z1]`，两端都包含。命令行参数使用逗号分隔，不加数组括号；负数开头用 `--focus=-3,0,-4,12,8,15`。

## 命令速查

| 命令 | 参数与用途 |
| --- | --- |
| `init` | `--name`、`--palette nature\|default`、`--from`、`--mm`、`--force`；创建空工程或从原生工程复制。`--from` 与 `--palette` 互斥。 |
| `apply` | `--file <批次>`（`-` 为 stdin）或 `--op <JSON>`；`--dry-run` 预检，`--fresh` 重建，`--protect` 保护已有体素；`--name`、`--label`、`--capture`、`--capture-focus`。 |
| `preview` | `--views`、`--size`、`--mode`、`--lighting`、`--exposure`、`--no-ground`、`--cols`、`--tile`、`--out`，以及下文的相机参数。 |
| `art` | 同预览的渲染设置，默认输出到工程 `art/`；视角、对焦和紧凑取景由审查包各图固定。 |
| `review` | 同预览；额外有 `--no-render`、`--profile`、`--footprint`、`--min-score`、`--max-detached`、`--expected-islands`。 |
| `inspect` | `--palette`、`--markers`、`--islands`、`--slice`（可用 `--region` 限定）和 `--profile x,z`。 |
| `export` | `--kind glb\|stl\|pixel3d\|timelapse`、`--out`；各格式的额外选项见下文。 |
| `verify` | `--file`、`--out`，以及下文的相机参数。用 Khronos 校验器检查并通过原生 GLTFLoader 回读 GLB。 |
| `history` | `--action list\|undo\|redo\|restore`；指定快照时用 `--action restore --step <编号>`。 |
| `help` | `--ops` 查看操作；`--command <命令>` 查看单命令帮助；可与 `--json` 配合。 |

## 推荐流水线

```powershell
$p = 'artifacts/agent/my-scene'
node tools/agent/cli.mjs init --project $p --palette default
node tools/agent/cli.mjs apply --project $p --file ops.json --dry-run --json
node tools/agent/cli.mjs apply --project $p --file ops.json --label first-pass --json
node tools/agent/cli.mjs inspect --project $p --palette --markers --islands --json
node tools/agent/cli.mjs review --project $p --profile prop --no-render --json
node tools/agent/cli.mjs preview --project $p --views topdown,hero --size 1200x800 --out "$p/pass-1"
node tools/agent/cli.mjs export --project $p --kind glb --texels 2 --out "$p/exports/model.glb"
node tools/agent/cli.mjs verify --file "$p/exports/model.glb" --out "$p/verified"
```

先看试运行各操作的范围，再提交；预览需实际看图，不要只凭结构分数判断。每一轮用独立 `--out` 保留对照。

## 批次格式、保护和历史

批次接受操作数组，或包含 `ops`、可选 `materials`、`name`、`note` 的对象。单批最多 256 条；`--file` 最大 4 MiB。材质按名称引用，常用字段 `name`、`baseColor`、`metallic`、`roughness`、`emissive`、`emissiveIntensity`、`subsurface`、`randomization`。同名定义修改所有引用该材质的体素；局部换材质用新材质加 `repaint`。

- 原语：`box`、`wedge`、`ellipsoid`、`cylinder`、`disc`、`line`、`curve`、`triangle`。圆筒和圆盘可用 `innerRadius`。
- 区域编辑：`clear`、`flatten`、`repaint`、`copy`、`move`、`mirror`、`rotate`、`radialArray`。
- 工程和标记：`setProjectSettings`、`setOrigin`、`clearOrigin`、`setMirrorOrigin`、`clearMirrorOrigin`、`placeEmpty`、`editEmpty`、`removeEmpty`。
- 地形与自然配方：`landscape`、`pond`、`path`、`tree`、`bloom`、`pad`、`lilyCluster`、`rock`、`reeds`、`bush`、`flowers`、`mushroom`。
- `--protect` 保护盒中已有体素；明确要豁免时才在操作中写 `protect: false`。`--fresh` 清空旧几何与旧延时帧，保留工程标记、设置和调色板，不可与 `--protect` 同用。
- `--capture` 是批次默认值，操作可用 `capture` 覆盖，并通过 `captureLabel` 命名字幕。试运行不抓帧。
- `undo` 保存当前版供 `redo`，显式 `restore` 将旧快照载入为新历史分支，可通过 `undo` 回到恢复前。撤销后若提交新修改，不能继续通过 `redo` 走旧分支；可用 `history --action list` 查看仍保留的快照。

```json
{
  "materials": [{ "name": "copper", "baseColor": "#C58642", "metallic": 0.65, "roughness": 0.32 }],
  "ops": [
    { "op": "curve", "type": "catmull-rom", "points": [[0,4,0],[12,4,0],[12,4,12],[0,4,12]], "radius": 1, "closed": true, "mat": "copper" },
    { "op": "rotate", "box": [19,0,0,24,4,6], "axis": "y", "pivot": [20,0,0], "turns": 1 },
    { "op": "radialArray", "box": [24,0,0,28,2,2], "axis": "y", "pivot": [20,0,0], "count": 6, "sweep": 360 }
  ]
}
```

`curve` 的 `type` 可用 `linear`、`bezier`、`catmull-rom`。闭合时不要重复首点；形状仍写入为体素。`radius` 为起始半径（0–6 格），`endRadius` 为结束半径（0–6 格），提供时启用变半径、不可与 `closed: true` 同用。`interpolation` 可选 `linear`（默认）、`ease-in`、`ease-out`、`smoothstep`，沿近似弧长插值。`section` 可选 `circle`、`square`、`rectangle`、`ellipse`。矩形／椭圆的 `aspect` 为第二半轴相对第一半轴的比例（0.25–2）；圆和方不接受该参数。不选截面且不变半径的旧配方保持原造型。

```json
{ "op": "curve", "type": "catmull-rom", "points": [[0,0,0],[2,8,2],[6,14,3],[8,18,3]], "radius": 4, "endRadius": 0, "interpolation": "ease-out", "section": "ellipse", "aspect": 0.5, "mat": "copper" }
```

`triangle` 接收三个非共线整数网格点和 `thickness`（1–12 格，默认 1）。厚度沿面的法线展开；为避免偶数厚度多出一层，偶数时沿法线的主轴正方向偏半格，顶点顺序不影响结果。斜面会覆盖与实体内部相交的格，实际轴向投影层数可多于法线厚度。支持 `mode: "replace"`（默认）、`"fill"`、`"clear"`，清除时不传 `mat`，并遵守保护区。编辑器中右键依次放三个点，第三点有效时立即生成，可撤销整面。

```json
{ "op": "triangle", "points": [[0,4,0],[22,6,12],[0,4,28]], "thickness": 3, "mat": "copper" }
```

`rotate` 的 `turns` 为 0–3 个四分之一圈，按右手规则；`radialArray` 的 `count` 包含原件，整圈不重复首尾，扇区包含终点，非整格位置会量化到体素坐标。区域变换不搬动或复制标记。建议先分别试运行，检查目标范围及碰撞行为。

## 预览与验收参数

- `--views`：用逗号分隔 `hero,front,side,back,top,topdown,low,closeup,isometric`；预置组合 `sheet,turnaround,eye,plan`。`topdown` 为正交俯视。
- `--size` 单张图宽高各 64–2560，最多 400 万像素；`--cols` 拼图 1–5 列；`--tile` 单格宽高各 64–1000，整张总览最多 600 万像素。
- `--zoom` 0.25–3；`--focus` 用盒构图；`--target x,y,z` 指定观察点；`--azimuth` −360–360（0° 从 +Z 看，90° 从 +X 看）；`--elevation` −90–90；`--tight` 紧凑取景。
- `--mode pbr|clay|albedo`；`--lighting studio|golden|sunset|overcast|night`；`--exposure` 0.1–4；`--no-ground` 隐藏背景地面。
- `review --profile landscape|prop|hard-surface`（默认 `landscape`）；`--footprint 128x128` 检查精确 XZ；`--min-score 0..100`、`--max-detached`、`--expected-islands` 为验收门槛。结构验收与导出前的部件编号检查是两项不同用途。

## 导出与回读

- GLB：`--texels 1..32` 控制图集密度；`--no-atlas` 只用材质因子；`--bake` 做光照烘焙，可配 `--bevel 0..0.25`、`--samples 1..65536`、`--bounces 1..64`。
- STL：`--mm 0.1..100` 覆盖体素物理尺寸。原生 `pixel3d` 保留工程内容，不依赖浏览器。
- `--split` 支持 GLB、STL、原生工程，编号与 `inspect --islands` 一致：`faces` 按面、`edges` 按面与边，`floating` 按面拆分。编号不是跨版本稳定 ID；修改后应重新检查。`--parts 2,4` 只导出对应部件，保留全工程编号，不接受重复或越界编号。
- `--texture-compression lossless|jpeg-95`（默认 `lossless`）。JPEG 95 只用于基础色和发光；PBR 与法线仍为 PNG。JPEG 需要浏览器，不与 `--no-atlas` 同用；没有指定纹素数时，可自动生成表面图集。
- `--backend auto|cpu|webgpu`（默认 `auto`）。光照烘焙默认尝试浏览器 Worker 的 WebGPU，在不可用时回退到 CPU 并报告原因。显式 `webgpu` 要求 `--bake` 且不回退；`--backend cpu` 配合无损编码不需要浏览器。JSON 图集信息报告实际后端和可用的设备／回退原因。
- 延时摄影：`--kind timelapse --duration <秒>`，或使用 `--fps` 与 `--hold`；两种设置方式互斥。`--frames` 可另外输出 PNG 序列，不支持拆件。
- GLB 导出之后运行 `verify`；它对照实际文件生成回读预览和报告。渲染无法代替结构和材质数据核查。

成品预览、可编辑工程和可重建配方见 [示例索引](../示例/README.md)。复杂地形配方和工程约定可继续参照[无头建模文档](<13-headless-agent.md>)。
