# DSH 无头体素建模

从 PIXEL3D 根目录打开 DSH 会话，输入 `/pixel3d-model` 加上建模要求。DSH 也会把这个项目技能加入当前会话的技能目录。技能与项目一起分发，使用 DSH 0.2.2-rc.5 的项目技能发现机制。技能正文见 [pixel3d-model](../.dsh/skills/pixel3d-model/SKILL.md)。

CLI 可以独立使用。先安装项目依赖，建议使用 Node.js 22.12+ 或 24 LTS。建模、工程文件检查和导出只需 Node.js。预览与 GLB 回读使用带 WebGL2 的无头 Chromium、Edge 或 Chrome。找不到浏览器时，将 `PIXEL3D_BROWSER` 环境变量设为浏览器可执行文件的完整路径。预览期间会启动一个临时回环端口，完成后关闭。

## 复现 128×128 荷塘

以下命令从项目根目录运行。`--fresh` 重建几何并保留调色板，适合修改完整配方后的重复构建。用独立工程目录可以保留原成品。

```powershell
$pond = 'artifacts/agent/my-pond'
node tools/agent/cli.mjs apply --project $pond --file "示例/pond-lotus-tree/ops.json" --fresh --dry-run
node tools/agent/cli.mjs apply --project $pond --file "示例/pond-lotus-tree/ops.json" --fresh --label first-model
node tools/agent/cli.mjs review --project $pond --views sheet --size 960x720 --footprint 128x128 --min-score 90 --max-detached 0
node tools/agent/cli.mjs preview --project $pond --views hero --focus=48,-1,54,108,12,102 --elevation=36 --out "$pond/detail"
node tools/agent/cli.mjs export --project $pond --kind glb --texels 4 --out "$pond/exports/pond-lotus-tree.glb"
node tools/agent/cli.mjs verify --project $pond --file "$pond/exports/pond-lotus-tree.glb" --views hero,back,top,closeup
```

`scene.pixel3d.json` 可从原编辑器导出面板直接导入。`review` 的 JSON 报告和视角图放在 `preview/`，`export` 和 `verify` 默认将成品及回读图放在 `exports/`。每轮可用 `--out` 保留一套预览作对照。`apply` 使用自然材质预设创建尚不存在的工程。已有工程可用 `init --from 原工程路径` 复制为新的工作工程，材质 ID、体素物理尺寸和快捷栏会保留。空工程可用 `init --palette default` 采用编辑器默认材质。

## 建模与批操作

`help --json` 输出命令索引，`<命令> --help --json` 输出该命令参数，`help --ops --json` 输出批操作参数结构。新增曲线截面、变换、历史和选择性拆件的完整用法见 [Agent CLI 说明书](14-agent-cli-manual.md)。坐标为整数 `[X,Y,Z]`，Y 向上。区域数组格式为 `[x0,y0,z0,x1,y1,z1]`，包括两端。地形的 `origin` 是世界坐标，池塘中心、小径、溪流和台地的坐标相对地形原点。地形水平面高度为 `origin[1] + params.base`。`landscape` 填充空格并支持 `clip`，同一批次里后续树木可省略 `y` 用已有地表高度，荷花和荷叶可省略 `y` 用水面高度。

| 操作 | 用途 |
| --- | --- |
| `box`、`wedge`、`ellipsoid`、`cylinder`、`line`、`disc`、`triangle` | 基本与硬表面形体。`triangle` 用三个非共线网格点生成带厚度的实心斜面。`wedge` 生成斜坡/楔形装甲（支持 `invert` 倒置）；`cylinder`/`disc` 支持 `innerRadius` 直接生成空心圆筒或星环而不破坏内部体素；`mode: "fill"` 只填空格。 |
| `clear`、`flatten` | 清空区域，或清除指定高度以上体素并可设置顶层材质。 |
| `repaint` | 给区域内已有体素换材质。可用 `from` 指定原材质。 |
| `copy`、`move`、`mirror` | 复制、移动或镜像已有体素。`copy` 支持 `count`（1–64）线性阵列；`offset` 是世界坐标位移。`mirror` 沿选区盒中线将负半侧复制到正半侧，不受编辑器镜像原点或模式影响。 |
| `setProjectSettings` | 修改指定的工程设置，保留未指定的项。 |
| `setOrigin`、`clearOrigin` | 按 `cell` 设置或移动场景原点，或无参数清除原点。 |
| `setMirrorOrigin`、`clearMirrorOrigin` | 按 `cell` 设置或移动编辑器镜像原点，或无参数清除镜像原点。 |
| `placeEmpty`、`editEmpty`、`removeEmpty` | 按 `cell` 放置、修改或移除空物体标记。 |
| `landscape`、`pond`、`path` | 铺地形和小径，或重新分级同批地形中的水柱。 |
| `tree`、`bloom`、`pad`、`lilyCluster`、`rock`、`reeds`、`bush`、`flowers`、`mushroom` | 带种子的造型配方。可替换配方材质或用局部操作细修。 |

批处理输入可以是操作数组，或带 `ops` 和 `materials` 的对象。`materials` 按名称设置 PBR 材质，`baseColor` 用 `#RRGGBB`。金属度、粗糙度和次表面量取 0–1，自发光强度取 0–8。同名材质定义会替换，修改会作用到引用该材质的所有体素。仅局部换色时，创建新材质并用 `repaint` 选区替换。

```json
{
  "materials": [{ "name": "bridge_copper", "baseColor": "#996048", "metallic": 0.9, "roughness": 0.35 }],
  "ops": [
    { "op": "box", "a": [67, 2, 107], "b": [67, 3, 107], "mat": "bridge_copper" },
    { "op": "copy", "box": [67, 2, 107, 67, 3, 107], "offset": [2, 0, 0] }
  ]
}
```

`apply --file 修改.json` 顺序执行批次，`apply --op` 可直接传一个 JSON 对象，`apply --file -` 读取标准输入。`--dry-run` 返回变更后的体素总量和逐操作边界，保留磁盘上的旧版本。模型之外的对象键、非法尺寸和超预算操作会指出错误位置。单批最多 256 个操作。`--protect` 保护框内已有体素免于覆盖和移除。对明确授权的操作可用 `protect: false` 忽略保护。移动遇到保护冲突时会退出并回滚批次。

成功提交时会给上一版留快照。用 `history` 列表、`history --action undo` 返回上一个快照，或用 `history --action restore --step 3` 恢复指定快照。`inspect --palette` 查看调色板和用量，`inspect --islands` 按工程连通规则列出每个孤岛的序号、体素数、包围盒与主材质，编号与 `export --split` 一致，`inspect --profile 72,74` 查看纵列。`inspect --slice=0 --region 48,0,54,108,0,102` 查看有图例的局部水平切片。

### 工程规则与场景标记

```json
[
  { "op": "setProjectSettings", "connectivity": "edges", "symmetryMode": "even", "originMode": "odd" },
  { "op": "setOrigin", "cell": [0, -1, 0] },
  { "op": "setMirrorOrigin", "cell": [0, 0, 0] },
  { "op": "placeEmpty", "cell": [2, 1, 0], "name": "Socket", "forward": [1, 0, 0], "anchor": [1, 0, 0] },
  { "op": "editEmpty", "cell": [2, 1, 0], "name": "Socket A", "rotation": [0, 15.5, -90] }
]
```

`setProjectSettings` 至少提供一项：`voxelSizeMm`（大于 0 且不超过 100）、`connectivity`（`faces`、`edges`、`floating`）、`symmetryMode` 或 `originMode`（均为 `odd` 或 `even`）。`symmetryMode` 供编辑器定位镜像中心；`originMode` 决定导出原点位于格中心（`odd`）或格角（`even`）。设置会随工程保存，未指定项保持原值。CLI 批次中的显式体素写入不会自动镜像，也不要求与已有体素相连。`inspect --json` 的 `settings` 字段显示工程设置。

`cell` 是标记所在的整数格。空物体的 `anchor` 分别按世界 X/Y/Z 轴取 `-1`、`0`、`1`，对应格的低端、中点、高端，默认 `[0,0,0]`。`placeEmpty` 省略 `name` 会自动使用可用的 `Empty N`；名称去掉首尾空白后必须唯一（最多 64 字符）。`forward` 是带符号的单位坐标轴，默认为 `[0,0,1]`。`rotation` 是三个有限的局部 XYZ 角度（度），在前向基础姿态上叠加。`editEmpty` 至少提供 `name`、`rotation` 或 `anchor` 之一，未指定项保持原值；用 `[0,0,0]` 重置旋转或锚点。`{"op":"removeEmpty","cell":[2,1,0]}` 移除对应的空物体；`clearOrigin` 和 `clearMirrorOrigin` 分别清除两种原点。

标记可以与体素占用同一格，但不同标记必须占用不同的格。标记冲突会使整个批次失败；`--protect` 不改变这条规则。体素区域操作不会移动或删除标记；`--fresh` 清除体素但保留标记和工程规则。用 `inspect --markers --json` 查看 `markers: { origin, mirrorOrigin, empties }`，未设置的原点为 `null`。`apply --dry-run --json` 返回新的标记和设置而不写入工程；已提交的修改可随批次一同撤销。

## 预览和验收

- `--views sheet` 一次查看主视、正面、侧面、背面、顶视和近景。`turnaround` 查看正、侧、背面。`topdown` 提供正交俯视。`isometric` 提供等距观察。细长载具或小道具可加 `--tight` 紧凑构图。
- `--focus` 围绕局部体素包围盒构图，保留周围场景。`--target` 指定观察点。`--azimuth` 取 0° 时从 +Z 看向模型，90° 从 +X。`--elevation` 取俯仰角。指定角度会应用到该次命令的所有视角。
- `--mode pbr` 看标准金属度、粗糙度、自发光与接触阴影。`clay` 看形体，`albedo` 看基础色。可用 `--lighting golden` 比较另一套光照。
- `review` 返回几何尺寸、XZ 占用率、按面相邻的组件数量、分离体素位置和视角指标。可用 `--profile landscape|prop|hard-surface` 切换验收预设（非风景块不会误报缺水或顶部天线过尖），用 `--expected-islands <N>` 验收多部件拆件数量，用 `--footprint` 检查精确 XZ 外框，`--max-detached` 控制分离体素总数。`--no-render` 做快速结构检查。需要审美判断时看实际总览和特写，再改动并以同样的角度比较。
- `--json` 输出单个 JSON 对象。退出码 `0` 表示命令完成，`1` 表示输入、执行或 I/O 错误，`2` 表示 `review` 的验收条件未达标。验收分数为启发式，有意的分离对象或单色场景可按任务调整门槛。

## PBR 导出

`export --kind glb --texels 4` 生成嵌有无损基础色、自发光、金属度／粗糙度／次表面和切线法线图的 GLB。图集保留逐体素材质随机变化和 AO，采用运行时 PBR 光照。加 `--bake`（可配 `--samples`、`--bounces`、`--bevel`）会执行完整的光追光照烘焙；默认 `--backend auto`，可指定 `cpu` 或 `webgpu`。`--no-atlas` 只用材质因子，去除逐体素随机变化以缩小文件。加上 `--split` 会按面邻接（`edges` 模式还包括边邻接）自动拆分为独立孤岛模型，再逐件烘焙并按序号（`-01`、`-02`…）导出（同样适用于 `stl` 和 `pixel3d`）。`export --kind stl` 可选择 `--mm` 比例。`verify` 用 Khronos 校验器和原生 Three.js GLTFLoader 检查输出。荷塘采用不透明的分层水色，GLB 将次表面数据保存在扩展和贴图中，运行时是否呈现此效果取决于加载器支持。

存在场景原点或任一空物体标记时，GLB、STL 或 `--split` 导出由工程连通规则决定：`faces`（默认）要求恰好一个面相连孤岛，`edges` 也接受共边相连（不含仅共角），`floating` 允许体素分离。三种模式均不允许仅含标记、没有体素的资产；标记本身不连接体素。仅有镜像原点时不触发此限制。保存工程和不带 `--split` 的 `export --kind pixel3d` 不受此限制。

## 实作反馈

| 在荷塘制作中遇到的问题 | 落地的改进 |
| --- | --- |
| 用固定距离拍摄时，地块在画面里太小，拉近后又难定位池塘。 | 由包围盒和画面比例计算构图，加上局部对焦、俯仰和方位角。总览图保留视角请求顺序，支持同一构图复查。 |
| 小数高度悄悄漏写地形，地表路径参数写了却没有铺路。 | 写入校验整数坐标，地形生成明确处理池底、水面和干地路径。报告显示实际占地柱数，避免只看外框。 |
| 按列判断悬空会误报树冠，也容易漏掉仅斜接的枝叶和花瓣。 | 用面邻接组件找分离体素并给出可定位的坐标。改用面相连的线段、加固枝叶、花茎、花瓣和香蒲。 |
| 反复从头出图容易覆盖上一轮，批次出错或改色出界也不好退回。 | 增加试运行、变更边界、区域保护、快照以及局部 `repaint`、`copy`、`move`。预览支持独立输出目录。 |
| 全尺寸网格导出曾因 JS 展开过多顶点失败，未压缩贴图让测试 GLB 达到约 53 MB。 | 改为定长数组复制网格，导出时用无损 PNG 压缩，再从实际 GLB 回读材质和像素。 |

荷塘成品见 [六视角预览](../示例/feature-demos/pond-128/preview.png) 与 [可编辑工程](../示例/feature-demos/pond-128/scene.pixel3d.json)。相关的 [历史结构报告](../示例/feature-demos/pond-128/validation/review.json) 和 [历史 GLB 回读报告](../示例/feature-demos/pond-128/validation/glb-report.json) 保留原运行路径。其他作品见 [示例索引](../示例/README.md)。
