---
name: pixel3d-model
description: 用 PIXEL3D 无头工具制作、检查和修改 PBR 体素资产。支持单条和批量建模、硬表面斜坡/圆环/阵列、俯视与环绕预览、局部特写、题材验收、光追烘焙与孤岛自动拆件导出。
---

# PIXEL3D 无头建模

在 PIXEL3D 项目根目录执行 `node tools/agent/cli.mjs`。在命令后加 `--json` 可直接读取结构化结果。第一次使用先运行 `help --ops`。坐标是 `[x,y,z]`，Y 向上，区域的两个角都包含在内，尺寸按 X×Z 指定。技术细节见 `../../../docs/13-headless-agent.md`，参考范例见 `../../../examples/`（风景块 `pond-lotus-tree`、硬表面拆件 `scifi-railgun-tank`、微缩内景 `retro-arcade-corner` 等）。

## 工作流

1. **定尺寸与拆件边界**：从用户需求提取题材、长宽比、主副配色、是否需要独立拆件。指定专用 `--project` 目录（例如 `artifacts/agent/my-scene`）。已有工程可用 `init --from 路径` 导入为可修改副本。
2. **分批建模与试运行**：把主体写进批次 JSON，先用 `apply --file 路径 --dry-run` 验证，再去掉 `--dry-run` 提交。小修可用 `apply --op`；复杂 JSON 建议写文件。
   - 基础与硬表面原语：`box`、`wedge`（斜坡/楔形装甲，支持 `invert` 倒置）、`cylinder`/`disc`（支持 `innerRadius` 直接画空心环/炮筒，不误删内部结构）、`ellipsoid`、`line`、`repaint`、`copy`（支持 `count` 线性阵列）、`move`、`mirror`。
   - 诊断工具：`inspect --palette` 查材质用量、`inspect --islands` 列出每个 6 邻接孤岛的序号/尺寸/包围盒/主材、`inspect --profile x,z` 查纵列、`inspect --slice=0 --region x0,y0,z0,x1,y1,z1` 查切片。
   - 标记操作：`setOrigin`、`clearOrigin`、`placeEmpty`、`editEmpty`、`removeEmpty`。按 `cell: [x,y,z]` 定位，`rotation: [rx,ry,rz]` 是局部 XYZ 旋转角度（度）；用 `inspect --markers --json` 确认结果。标记格不能与体素或其他标记重叠。
   - `--fresh` 只用于完整配方重建，保留已有标记；每次提交前会留快照，`history --action undo` 可回退。
3. **多视角观察与局部特写**：用 `review --views sheet --size 800x600 --profile <landscape|prop|hard-surface>` 生成六视角总览与检查报告。细长载具或道具加 `--tight` 紧凑取景；局部细节用 `preview --views hero,side --focus x0,y0,z0,x1,y1,z1`。必须用 `read_image` 审视实际图片。`--mode clay` 查形体与接缝，`--mode albedo` 查配色。
4. **美术总监审查循环（造型类任务必做）**：体块比例成型后，运行 `node tools/agent/cli.mjs art --project <目录>` 生成审查包，用 `subagent` 启动一名**美术总监子 agent**，按 [art-director.md](art-director.md) 的模板与输出格式给出批评：六项评分、阻塞级问题、增强建议。据意见修改后重跑 `art`，用相同视角对比，**循环到没有阻塞级问题**再进入导出。该子 agent 看不到当前对话，启动时必须在 prompt 里写全图片的绝对路径、尺寸、材质数、孤岛要求和配色前提。美术总监的意见与硬性要求冲突时应当拒绝并说明理由，不要盲从。
5. **迭代打磨与机械验收**：按图片与报告定位问题（背面穿帮、部件误粘连、发光过曝、刻线过粗、轮廓太方），每轮改一组参数后以相同视角复查。
   - 风景块：`review --profile landscape --footprint 128x128 --min-score 90 --max-detached 0`
   - 独立拆件硬表面（如坦克底盘/炮塔/炮管 3 件）：`review --profile hard-surface --expected-islands 3`
   - 退出码 `2` 表示未达标，读报告继续修。
6. **导出与原生回读**：
   - 常规 PBR 表面图集：`export --kind glb --texels 2`
   - 完整光追光照烘焙：`export --kind glb --bake --texels 4 --samples 32 --bevel 0.25`
   - 按孤岛自动拆件并逐件烘焙按序号导出（`-01`、`-02`…）：加 `--split`
   - 有场景原点或空物体标记时，GLB、STL 和 `--split` 导出要求恰好一个 6 邻接体素孤岛；仅含标记的工程可保存，但不能导出这些资产。
   - 导出后必须用 `verify --file 成品路径 --views hero,closeup` 经 Khronos 校验器与原生 GLTFLoader 回读确认。

## 实战避坑经验（PBR 与造型）

- **发光材质避免过曝漂白**：ACES 色调映射下 `emissiveIntensity > 2.5` 会让青色/品红/暖黄发光漂白失色；建议稳定在 **`1.2–1.8`**，并用高饱和 `baseColor`/`emissive` 配对。
- **硬表面刻线与多级金属感**：装甲刻线不要用纯黑（`#101010` 像粗描边），用中深灰高金属度（如 `#45505e`, `metallic: 0.76, roughness: 0.42`）配合凸起焊缝脊（`#8d99a8`, `metallic: 0.88`）；金属结构至少拉出「枪铁 / 拉丝钢 / 钛灰 / 镀铬（`metallic: 0.96, roughness: 0.14`）」3–4 档。
- **圆柱与写实比例分辨率**：需要圆润的圆柱炮管、车轮或曲面时，圆柱半径至少 **`2.4–3.2` 体素**（对应写实坦克车宽约 `50+`）；过小尺寸下圆柱会退化成方柱。
- **多部件自动拆件规范**：要求独立的部件（如底盘/炮塔/炮管）之间必须在 **X/Y/Z 至少留 1 格 6 邻接空气间隙**；`mirror` 的范围不要误跨独立部件边界；提交后第一时间用 `inspect --islands` 核对孤岛数量、尺寸与包围盒，再执行 `export --split`。
- **微缩内景背面封边**：制作室内微缩角时，外墙应从 `y=0` 包裹到底并给外表面单独赋色，避免 `back` 视角露出地板棋盘格边缘。
- **履带/轮子不要被装甲包死**：写实履带要拆成「薄履带外圈（3 格）+ 上下跑带之间留 8 格开口 + 圆负重轮」，否则从侧面看只是一块方板。轮子的**亮金属轮辋盘要画在朝向观察者的外侧面**（x 最小的那一面），画在内侧面等于没画。
- **美术总监循环最多 3 轮**：3 轮后仍无改善，说明问题在体块和比例而非细节，应回到设计层重做，不要继续加小零件。
