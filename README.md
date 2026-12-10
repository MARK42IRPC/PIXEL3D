# PIXEL3D

**目录**：[项目定位](#项目定位) · [主要功能](#主要功能) · [快速开始](#快速开始) · [打开示例](#打开示例) · [基本操作](#基本操作) · [保存与导出](#保存与导出) · [命令行建模](#命令行建模) · [目录索引](#目录索引) · [技术细节](#技术细节)

## 项目定位

**PIXEL3D 是一个在浏览器里用方块做 3D 模型的编辑器。** 操作像搭积木：选一种材质，放上方块，再用笔刷、曲线或三角面做出更大的造型。它适合制作游戏道具、小场景和概念模型；可以保留可编辑工程，也可以把成品导出到其他 3D 工具。

第一次使用，不需要了解 PBR、WebGPU 或命令行。可以先从 [示例索引](<示例/README.md>) 挑一个作品，打开工程看看它是怎么搭的。

![三角面工具示例：以带厚度的斜面拼出翡翠燕空天穿梭机](<示例/feature-demos/triangle-shuttle/preview.png>)

## 主要功能

- **搭方块和塑形**：单点、长条、平面、球体、立方体笔刷，支持镜像、随机偏移以及撤销和重做。
- **做曲线和斜面**：曲线可自动闭合，也可改用变半径做出渐细的枝条；支持圆、方、矩形和椭圆截面。三角面由三个点确定，第三个有效点落下时自动生成，厚度可设为 **1–12 格**。
- **材质和灯光**：可以调颜色、粗糙度、金属感和自发光等属性。平时用实时预览建模，需要看更细的光照时再切到光追。
- **保存与交付**：原生工程可重新打开编辑；可导出 GLB、STL，或按相连的体素部件拆分。另可录下建造过程，生成延时摄影。
- **批量建模**：同一项目也能用 Agent CLI 按 JSON 配方建造、渲染和导出。这个功能是可选的，不影响手动使用。

## 快速开始

1. 安装 [Node.js](https://nodejs.org/)（推荐 **24 LTS**），下载或克隆本项目。如果下载的是 ZIP，先解压。
2. **Windows**：双击项目根目录的 [安装脚本](<install.bat>)，等待依赖安装和构建检查完成，再双击 [启动脚本](<start.bat>)。浏览器会自动打开；使用时不要关闭启动窗口。
3. **macOS / Linux，或想用终端启动**：在项目根目录执行下面两条命令。看到 `Local` 地址后，在浏览器打开它（通常是 `http://localhost:5173`；端口被占用时以终端显示为准）。

```bash
npm ci --include=dev
npm run dev
```

首次打开是空场景。**点击画布，向下看准基准网格，右键放第一块，左键拆除。** 鼠标被画布锁住时，按 `Esc` 可以释放。想直接看完整作品，可以跳到下一节。

## 打开示例

所有随项目提供的作品预览、可编辑工程和建模配方都从 **[示例索引](<示例/README.md>)** 进入。也可以从 [更多作品画廊](<示例/gallery/README.md>) 浏览场景和道具。

| 想试什么 | 看图 | 可编辑工程 |
| --- | --- | --- |
| 用曲线自动闭合做图案 | [闭合三联](<示例/feature-demos/closed-curve-gallery/preview.png>) | [闭合三联工程](<示例/feature-demos/closed-curve-gallery/scene.pixel3d.json>) |
| 用变半径曲线做渐细枝条 | [六款荒漠枯木](<示例/feature-demos/desert-deadwoods/preview.png>) | [荒漠枯木工程](<示例/feature-demos/desert-deadwoods/scene.pixel3d.json>) |
| 用带厚度的三角面做机翼和折面 | [翡翠燕空天穿梭机](<示例/feature-demos/triangle-shuttle/preview.png>) | [翡翠燕工程](<示例/feature-demos/triangle-shuttle/scene.pixel3d.json>) |
| 看有水面、植被和地形的小场景 | [128×128 荷塘](<示例/feature-demos/pond-128/preview.png>) | [荷塘工程](<示例/feature-demos/pond-128/scene.pixel3d.json>) |

启动编辑器后，按 `Ctrl+S` 打开 **工程与导出**，点 **打开工程…**，选一个 `.pixel3d.json`。如果从仓库网页浏览示例，先下载原始文件，不要把预览 PNG 当成工程导入。打开另一个工程会切换当前场景；有未保存的作品，先导出工程 JSON。

## 基本操作

| 想做什么 | 怎么操作 |
| --- | --- |
| 进入视角、走动 | 点击画布；用 `W A S D` 移动，`空格` 上升，`Shift` 下降，`Esc` 释放鼠标。 |
| 放置、拆除、取材质 | `右键` 放置，`左键` 拆除，`中键` 或 `F` 取准星对准的材质。 |
| 换材质或笔刷 | 用 `1`–`9` 或滚轮换槽位；`E` 打开菜单，`L` 直达建造工具。 |
| 画一条曲线 | 选 **曲线**，右键依次选控制点，按 `Y` 放置、`N` 沿曲线消除。想首尾相连就开 **自动闭合**；它与 **变半径** 互斥。 |
| 做一块三角面 | 选 **三角面**，先设厚度，再右键选三个不共线的点。前两点只记录位置，第三点自动建面；提交前 `Backspace` 可移除最后一个点。 |
| 改错或从外面看模型 | `Ctrl+Z` 撤销，`Ctrl+Shift+Z` 重做；点顶栏 **环绕** 用鼠标检查外形。 |
| 找更多快捷键 | 按 `H` 或 `F1` 打开帮助。 |

## 保存与导出

按 `Ctrl+S` 到 **工程与导出**，按用途选格式：

| 用途 | 选择 |
| --- | --- |
| 留着下次继续搭、分享给其他 PIXEL3D 用户 | **工程 JSON**（`.pixel3d.json`）：保留体素、材质和场景标记。 |
| 导入 Blender、游戏引擎或 glTF 查看器 | **GLB**（`.glb`）：保留 PBR 材质；第一次导出建议先用普通 GLB。 |
| 希望把模型自身的光照烘进贴图 | **GLB · 光追烘焙**：更耗时；浏览器支持硬件 WebGPU 时可以加速。 |
| 送到 3D 打印切片器 | **STL**（`.stl`）：只保留几何，不包含配色和材质。 |

浏览器自动保存可在同一页面查找，但它是本机浏览器中的备份，不替代下载工程文件。想录制建造过程，可在顶栏开启录帧，再从 **工程与导出 → 延时摄影** 导出。

## 命令行建模

只想手动搭模型，可以跳过这一节。Agent CLI 适合把操作写成可重复执行的 JSON 配方，在不打开编辑器的情况下生成工程、预览或 GLB。

下面以荷塘配方为例：先试运行（不写入），再写入自己的工作目录。这样不会改动项目自带的示例。

```bash
npm run agent -- help --json
npm run agent -- apply --help --json
npm run agent -- help --ops --json
npm run agent -- apply --project artifacts/my-pond --file "示例/pond-lotus-tree/ops.json" --dry-run
npm run agent -- apply --project artifacts/my-pond --file "示例/pond-lotus-tree/ops.json"
npm run agent -- review --project artifacts/my-pond --views sheet --footprint 128x128
```

完整参数见 [Agent CLI 中文说明书](<docs/14-agent-cli-manual.md>)，工作流和案例见 [无头建模指南](<docs/13-headless-agent.md>)。在 DeepSeek Harness 中，也可以从项目根目录加载 [`pixel3d-model` 技能](<.dsh/skills/pixel3d-model/SKILL.md>)辅助建模。

## 目录索引

| 位置 | 内容 |
| --- | --- |
| [示例](<示例/README.md>) | 可浏览的成品图、可编辑工程、示例配方；想看效果先来这里。 |
| [工具入口](<tools/agent/cli.mjs>) | Agent CLI；从仓库根目录运行。 |
| [产品定义](<docs/01-product.md>)、[CLI 说明书](<docs/14-agent-cli-manual.md>) | 用户和开发文档。 |
| [界面](src/ui/)、[编辑器](src/editor/) | 浏览器界面、编辑器状态和操作。 |
| [体素核心](src/core/)、[渲染](src/render/)、[Agent 建模](src/agent/) | 体素、导出、渲染与无头建模逻辑。 |
| [测试](tests/)、[脚本](scripts/) | 自动化测试、烘焙验收和维护脚本。 |
| `artifacts` | 本地生成的工作工程、测试输出与历史文件；发布示例请放进「示例」。 |

## 技术细节

项目使用 TypeScript、React、three.js、Vite 和 Vitest。体素按 **32³ 分块**稀疏存储；实时光栅预览用 WebGL2。光追预览与 GLB 光照烘焙是两条独立的计算路径，均支持 WebGPU 与 CPU 回退。普通 GLB 导出、带图集的材质导出和光照烘焙的用途与开销不同，详见导出文档。当前浏览器导出面板提供 GLB、STL 和原生工程 JSON，不包含 FBX / 3MF。

```bash
npm test              # 回归测试
npm run typecheck     # TypeScript 检查
npm run build         # 类型检查与生产构建
npm run test:agent    # 无头建模 CLI 相关测试
npm run test:bake     # 烘焙算法与边界测试
```

- [系统架构](<docs/02-architecture.md>) · [渲染设计](<docs/03-rendering.md>) · [材质与快捷栏](<docs/04-materials.md>) · [导出管线](<docs/05-export.md>)
- [工程文件格式](<docs/08-file-format.md>) · [烘焙导出规范](<docs/10-bake-export-spec.md>) · [CPU 验证报告](<docs/11-bake-verification.md>) · [WebGPU 验证报告](<docs/12-gpu-bake-verification.md>)
- [路线图](<docs/06-roadmap.md>) · [架构决策记录](<docs/07-decisions.md>)
