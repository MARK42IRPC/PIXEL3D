# PIXEL3D

浏览器里的体素建模器：用 Minecraft 的方式搭建，用 PBR 材质出图，导出 GLB / FBX / STL。

## 当前状态 — v0.1（可运行骨架）

- 稀疏体素世界（32³ chunk + u8 调色板），CPU DDA 拾取
- 左键摧毁、右键放置、中键拾取；拖动连续编辑；笔画级撤销/重做
- 9 格快捷栏，按 `E` 打开材质库，给任意槽位绑定材质
- 材质级 PBR 编辑（基础色 / 金属度 / 粗糙度 / 自发光 / 次表面量），修改立即作用于所有使用该材质的体素；自发光可超过 1，真实强度参与传播，仅在最终烘焙贴图合成时截断至 1
- 放置随机化：色调 / 饱和度 / 明度 / 金属度 / 粗糙度 / 自发光 / 次表面七项 0–100% 滑杆，按世界坐标稳定生成逐体素差异
- 建造笔刷：单点 / 长条 / 平面 / 球体 / 立方体，按 `B` 换形状、`R` 循环 7 种方向（跟随法线，或锁定 +X/-X/+Y/-Y/+Z/-Z），`C` 换锚点、`L` 调尺寸
- 建造工具 → 随机化偏移放置：对单点、各形状笔刷和曲线共用；按边长 `2 × 随机核半径 + 1` 的空间区域，以概率选取待偏移方块。100% 尝试偏移所有待放置方块；目标受阻时保留原位。距离是最大偏移格数，可锁定 ±X／±Y／±Z，移除不受影响。
- 每 5 分钟自动保存同一工程的最新快照到本地，按工程名保留 3 份，可从导出面板的自动保存列表恢复
- 光栅化预览（PBR + 环境光 + 阴影 + AO + 次表面透光）
- 光追预览（CPU 渐进路径追踪，brick DDA 加速，相机静止时累积）
- 导出 GLB（PBR 因子、共面拓扑合并，随机化材质自动生成表面图集）；准确光追烘焙默认由 Worker 调度硬件 WebGPU，支持 CPU 参考与显式回退、逐像素多次反弹、设备/进度/取消、未收敛拒绝导出、锐边 UV 孤岛与 4px 出血，固定四张命名无损 PNG：基础色 × AO / 自身发光 + 直接光 + 间接光 / PBR（含 SSS.A）/ 法线。另支持二进制 STL（可选 mm/体素）、工程 JSON；导出面板标题栏可直接导入工程
- 空场景启动，右键直接在基准平面放置第一块；演示场景仍可从导出面板载入
- 光追预览优先使用 WebGPU compute，自动回退 CPU
- 光栅预览可选 Blender 自带 CC0 HDR（摄影棚 / 日落 / 夜景），并有程序化回退
- 放置/摧毁带程序化音效与体素粒子，左右键各自 140 ms 冷却

尚未实现（见 [路线图](docs/06-roadmap.md)）：纹理贴图、FBX 导出、3MF、框选/移动/阵列等生产力工具。文档中给出了完整设计与接入方式。

## 快速开始

先安装 Node.js 24 LTS（也支持 22.12 及以上的 22.x 版本，以及 26 及以上版本）。Windows 下载或克隆项目后，双击根目录的 `install.bat` 安装锁定的依赖并验证生产构建。安装完成后双击 `start.bat`，即可启动本地开发服务器并打开浏览器。命令行自动安装可以运行 `install.bat --no-pause`。

也可以手动执行：

```bash
npm ci --include=dev
npm run build
npm run dev
```

打开终端提示的地址（默认 `http://localhost:5173`）。点击画布进入第一人称视角。

```bash
npm test        # 核心算法单元测试
npm run typecheck
npm run build
npm run test:bake       # 烘焙数值、能量、贴图及 Worker 边界测试
npm run test:bake:e2e   # 生产构建 + 复杂 RGB 场景浏览器导出/回读 + 高采样对照
npm run test:bake:gpu   # 硬件 GPU/CPU 数值对照、独立积分与复杂路径压力测试
```

烘焙 E2E 默认使用本机 Microsoft Edge，可用 `EDGE_PATH` 指定浏览器可执行文件；需要硬件 WebGPU 和空闲的 5180/5181 端口。结果写入 `artifacts/bake-e2e/`，包含源工程、实际下载的 GLB、四张 PNG、不同视角截图和机器可读报告。GPU 数值测试使用 5182 端口，写入 `artifacts/bake-gpu/`。CPU 高采样参考仍可能持续数分钟，精度目标不会为时间预算自动放宽。GPU 当前实测见 [GPU 烘焙验证报告](docs/12-gpu-bake-verification.md)，首次 CPU 基线见 [原验证报告](docs/11-bake-verification.md)。

## DSH 无头建模

从项目根目录打开 DSH 会话，输入 `/pixel3d-model` 和建模需求。技能可批量建模、查看多视角总览和局部特写、检查尺寸及连通性，并导出和回读 PBR GLB。也可以直接运行 CLI。

```powershell
npm run agent -- help --ops
npm run agent -- apply --project artifacts/agent/my-pond --file examples/pond-lotus-tree/ops.json --fresh
npm run agent -- review --project artifacts/agent/my-pond --views sheet --footprint 128x128 --max-detached 0
```

查看 [Agent CLI 说明书](docs/14-agent-cli-manual.md)、[无头建模与迭代记录](docs/13-headless-agent.md)和[荷塘成品六视角](artifacts/agent/pond-128/preview/contact-sheet.png)。模型可用 `npm run agent -- help --json` 读取命令索引。

## 延时摄影

- 手动建模可在顶栏开启「录帧」，或按「下一帧」只记录下一次有效操作。画笔拖动以一次笔画为单位，撤销、重做和使用中的材质修改也能记录。
- AI 建模时在单条操作加 `"capture": true`，可用 `"captureLabel"` 加一句说明。`apply --capture` 让批次默认抓帧，单条操作可用 `"capture": false` 跳过。多批次可共用 `--capture-focus x0,y0,z0,x1,y1,z1` 锁定取景范围。
- 轴测 PNG 的底栏显示操作、方块数量和位置。帧保存在工程 JSON 中。浏览器「导出 → 延时摄影」可下载单帧或导出 WebM。自动快照仍只保存可编辑场景。
- 选择「按总时长」并输入秒数，导出器会以 24 fps 尽量均匀地分配展示帧，每张图至少显示一帧。CLI 的 `--duration` 对应成片总时长。若要指定每秒播放几张图和末帧停留时间，可用 `--fps` 和 `--hold`。
- CLI 可用 FFmpeg 导出 MP4，并把所有原始 PNG 一并导出。

```powershell
npm run agent -- apply --project artifacts/agent/azure-ring --file examples/scifi-azure-ring/ops.json --fresh
npm run agent -- export --project artifacts/agent/azure-ring --kind timelapse --duration 30 --frames artifacts/agent/azure-ring/frames
```

## 操作

| 操作 | 按键 |
| --- | --- |
| 进入视角 / 锁定鼠标 | 点击画布 |
| 移动 | `W` `A` `S` `D` |
| 上升 / 下降 | `Space` / `Shift` |
| 加速 | 按住 `Ctrl` |
| 摧毁 | 左键（可拖动） |
| 放置 | 右键（可拖动） |
| 拾取材质 | 中键 / `F` |
| 快捷栏 | `1`–`9` / 滚轮 |
| 材质库 | `E` |
| 光追预览 | 设置菜单切换；操作与光栅完全一致，静止后累积 |
| 基准平面放置 | 空场景右键；网格与 `y=0` 对齐 |
| 音效 / 粒子 | 顶栏「声」「粒」开关 |
| 环境光 | 顶栏「HDR」选择 Blender 自带 CC0 贴图 |
| 释放鼠标（不解锁时） | `Alt` 或 `Esc` |
| 撤销 / 重做 | `Ctrl+Z` / `Ctrl+Shift+Z` |
| 环绕查看 | 顶栏「环绕」按钮（此时不编辑） |
| 退出鼠标锁定 | `Esc`（浏览器行为，不可拦截） |

## 目录

```
src/core      体素世界、DDA、网格化、历史、序列化、导出
src/render    three.js 渲染器、第一人称控制、高亮
src/editor    编辑器状态与命令
src/ui        React 界面
docs          产品 / 架构 / 渲染 / 材质 / 导出 / 路线图 / ADR
tests         核心算法测试
```

## 文档

- [产品定义](docs/01-product.md)
- [系统架构](docs/02-architecture.md)
- [渲染设计](docs/03-rendering.md)
- [材质与快捷栏](docs/04-materials.md)
- [导出管线](docs/05-export.md)
- [路线图](docs/06-roadmap.md)
- [架构决策记录](docs/07-decisions.md)
- [工程文件格式](docs/08-file-format.md)

## 视觉规范

- 字体：随仓库附带的 HarmonyOS Sans SC Bold，构建前由 `scripts/subset-font.py` 裁剪为 GB2312 + Latin 的 woff2（949 KB），自托管于 `public/fonts/`，不依赖外部 CDN。
- 形状：全界面直角，无圆角；阴影用硬偏移而非模糊。
- 配色：亮青 `#3ff5e4` → 黑 `#04070a`，青只用于选中、值和强调。
- 质地：控件表面叠加 2px 像素噪点，读起来像屏幕而不是玻璃。
- HDR：`public/hdri` 来自 Steam 版 Blender 的 World Studio Light 资源，Poly Haven / Greg Zaal 制作，CC0 许可。
- 字体重新生成：替换根目录 `.ttf` 后执行
  `python scripts/subset-font.py`（需要 `fonttools`）。

## 技术栈

TypeScript · React 19 · three.js（WebGL2 光栅化）· Vite · Vitest。光追预览按文档接入 WebGPU compute；FBX 与高质量离线渲染通过本地 sidecar（Blender headless）完成。

光追预览与准确烘焙各有独立的 WebGPU compute 路径和 CPU 回退。准确烘焙使用完整导出积分器及收敛检查，不复用预览的交互近似。浏览器不提供硬件 WebGPU 时可以运行 CPU 版本；界面会显示所用设备和回退原因。
