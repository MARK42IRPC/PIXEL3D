# PIXEL3D 示例

这里是项目中可以直接浏览、打开或重建的成品与配方。第一次使用，先看[项目快速开始](../README.md#快速开始)，再从下面挑一份工程试着改几格。

- **只看图**：点击「预览」，不需要安装。
- **打开继续编辑**：启动 PIXEL3D，在菜单的「导出」页点击「打开工程…」，选择下载的 `scene.pixel3d.json`。编辑后另存一份，不用改仓库里的原件。
- **用 CLI 重建**：`ops.json` 是批配方，不是编辑器工程。用 `apply --file` 传入，先加 `--dry-run`；参照 [CLI 说明书](../docs/14-agent-cli-manual.md)。

## 功能示例

| 作品 | 展示功能 | 预览 | 可编辑工程 / 配方 |
| --- | --- | --- | --- |
| 翡翠燕 HALCYON | 三点成面、有厚度的翼面、折面机壳 | [主视](feature-demos/triangle-shuttle/preview.png) · [尾视](feature-demos/triangle-shuttle/preview-aft.png) | [工程](feature-demos/triangle-shuttle/scene.pixel3d.json) · [批配方](feature-demos/triangle-shuttle/ops.json) · [GLB](feature-demos/triangle-shuttle/HALCYON.glb) |
| 荒漠枯木 | 变半径、圆和椭圆截面、六棵独立资产 | [六款总览](feature-demos/desert-deadwoods/preview.png) | [工程](feature-demos/desert-deadwoods/scene.pixel3d.json) · [单件资产包](feature-demos/desert-deadwoods/desert-deadwoods-assets.zip) · [分批配方](feature-demos/desert-deadwoods/recipes/) |
| 闭合三联 | 直线、Bézier、Catmull–Rom 自动闭合 | [俯视](feature-demos/closed-curve-gallery/preview.png) · [浮雕斜视](feature-demos/closed-curve-gallery/preview-relief.png) | [工程](feature-demos/closed-curve-gallery/scene.pixel3d.json) · [生成脚本](feature-demos/closed-curve-gallery/build.mjs) |
| 随机偏移大橡树 | 随机偏移放置、自然枝叶层次 | [预览](feature-demos/random-offset-grand-oak/preview.png) | [工程](feature-demos/random-offset-grand-oak/scene.pixel3d.json) |
| 128×128 荷塘 | 地形、水面、树木、荷花与结构验收 | [六视角](feature-demos/pond-128/preview.png) | [工程](feature-demos/pond-128/scene.pixel3d.json) · [新手 CLI 配方](pond-lotus-tree/ops.json) |

## 场景与道具配方

| 名称 | 预览 | 工程 | 建模配方 |
| --- | --- | --- | --- |
| 幻想晶石圣坛 | [预览](fantasy-crystal-shrine/preview.png) | [工程](fantasy-crystal-shrine/scene.pixel3d.json) | [JSON](fantasy-crystal-shrine/ops.json) |
| 霓虹空港 | [预览](future-neon-skyport/preview.png) | [工程](future-neon-skyport/scene.pixel3d.json) | [JSON](future-neon-skyport/ops.json) |
| 复古街机角 | [预览](retro-arcade-corner/preview.png) | [工程](retro-arcade-corner/scene.pixel3d.json) | [JSON](retro-arcade-corner/ops.json) |
| 苍蓝环 | [预览](scifi-azure-ring/preview.png) | [工程](scifi-azure-ring/scene.pixel3d.json) | [JSON](scifi-azure-ring/ops.json) |
| 霜燕 | [预览](scifi-frost-swallow/preview.png) | [工程](scifi-frost-swallow/scene.pixel3d.json) | [JSON](scifi-frost-swallow/ops.json) |
| 前掠翼飞行器 | [预览](scifi-jet-fsw/preview.png) | [工程](scifi-jet-fsw/scene.pixel3d.json) | [分批配方](scifi-jet-fsw/) |
| 科幻机库 | [预览](scifi-mech-bay/preview.png) | [工程](scifi-mech-bay/scene.pixel3d.json) | [JSON](scifi-mech-bay/ops.json) |
| 科幻装甲载具 | [预览](scifi-railgun-tank/preview.png) | [工程](scifi-railgun-tank/scene.pixel3d.json) | [JSON](scifi-railgun-tank/ops.json) |
| 运载火箭车 | [预览](scifi-rocket-vehicle/preview.png) | [工程](scifi-rocket-vehicle/scene.pixel3d.json) | [配方](scifi-rocket-vehicle/) |
| 帆式竞速艇 | [预览](sailrocket/preview.png) | [工程](sailrocket/scene.pixel3d.json) | — |

想多看成品，再浏览 [Agent 自主建模和无尽公路选集](gallery/README.md)，其中包含 16 组工程和效果图。

## 给示例作者

- 每个成品目录的 `preview.png` 是主预览，`scene.pixel3d.json` 是可编辑工程。必要时另附配方、次视图或可直接使用的导出文件。
- 从 `artifacts/` 选取交付版本即可；历史快照、测试帧、原始渲染输出和大型中间文件不放进示例。荷塘的[历史结构报告](feature-demos/pond-128/validation/review.json)与[历史 GLB 回读报告](feature-demos/pond-128/validation/glb-report.json)保留当时的本机输出路径，并非示例所需文件。
