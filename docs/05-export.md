# 导出管线

## 总则

- 主格式 **GLB**：PBR 因子/贴图、单文件、跨引擎。
- 兼容格式 **FBX**：经 Blender headless，附独立贴图与说明。
- 打印格式 **STL**（兼容）+ **3MF**（推荐，后续）。
- 所有导出都做边界、单位、材质、拓扑检查，生成一份报告。

## GLB

### 几何

- 遍历所有 chunk，只输出暴露面；按材质分组。
- 普通 GLB 默认做共面贪心合并：同材质、同朝向、同平面、同逐体素外观且四角 AO 相同的相邻面合并为矩形，避免每个体素面各占一个四边形。材质边界和 AO 不连续处不会合并。光追烘焙保留单位面片的表面身份，但连通共面区域共享连续 UV 孤岛。
- 位置用世界坐标（或居中），Z-up 由 glTF 的 Y-up 约定转换：three.js Y-up 直接导出即可。
- 顶点：position、normal、uv、color（AO）。
- 索引：uint32（大场景）。
- 每个材质一个 primitive；避免逐体素 primitive。

### 材质

- 因子材质：`baseColorFactor`、`metallicFactor`、`roughnessFactor`、`emissiveFactor`。
- 顶点色 AO：普通 GLB 导出 `COLOR_0`；注意 glTF 规范中 COLOR_0 与 baseColor 相乘，这正是 AO 想要的结果。光追烘焙则把 AO 乘进 baseColor 图集并清空顶点色，避免二次相乘。
- 放置随机化：只要任一材质启用了随机化，普通 GLB 也会自动生成 8 px/面的表面图集（基础色 × AO、自发光、PBR 多通道），按体素写入随机化后的颜色、金属度、粗糙度和自发光；没有随机化时仍导出轻量的 PBR 因子材质。
- 自发光强度 >1：写 `KHR_materials_emissive_strength`。
- 贴图：baseColor sRGB；ORM 打包为 G=roughness、B=metallic；normal 用切线空间，必须提供 `TANGENT`（glTF 要求，避免导入器重算错误）。
- 平铺 UV 直接用 >1 的坐标，`sampler.wrapS/T = REPEAT`，不烘焙图集。

### 验证

1. `gltf-validator` 零 error（warning 记录）。
2. `gltf-transform inspect`：primitive 数 = 材质数（或接近），无重复材质。
3. 在 three.js、Blender 4.x、Unity（URP/Lit）各导入一次，记录材质差异。
4. 包围盒与源场景一致（误差 < 1e-4）。

### 光追烘焙贴图（可选）

烘焙导出使用独立 Worker 调度逐 texel 路径追踪，默认优先硬件 WebGPU compute；无法使用硬件 GPU 时明确显示 CPU 回退原因，也可手动选择 CPU 参考积分。UV、表面图集及 PNG 编码仍在 CPU 完成。黑环境、无太阳；只计算材质自身发光、直接光与多次反弹。光栅和 GPU 预览仍保留交互近似，不能作为这条准确烘焙链路的数值参考。

| 内嵌 PNG | 内容 | 编码 |
| --- | --- | --- |
| Asset_BaseColor.png | 材质基础色 × AO（仅一次） | sRGB RGB，A=1 |
| Asset_Emissive.png | clamp(Le + DirectDiffuse + IndirectDiffuse, 0, 1) | 最终截断后 sRGB；无 toneMap |
| Asset_MetallicRoughnessSSS.png | R=0、G=roughness、B=metallic、A=SSS 漫透射量 | RGBA 线性数据 |
| Asset_Normal.png | 切线空间 +Y 法线；无倒角时默认法线 | 线性数据 |

- 四图始终存在、同 UV 布局，全部无损 PNG；images、textures、material 使用可读且固定语义的命名。
- 面片身份保留 voxel/material/face，不通过浮点边界位置猜所属体素。材质随机化与源场景一致。
- 连通共面面片合为 UV 孤岛，90° 锐边断开，保留孔洞和覆盖 mask。每岛有 4px 保护区，按岛扩张，不借用其他岛的颜色。孤岛按 MaxRects / skyline 打包进最接近正方形的图集，再裁掉右侧与底部未被占用的边距；细长场景（例如一堵长墙）因此不会被强行撑成空心的正方形。GLB 内嵌贴图使用无 mipmap 的邻近过滤（sampler magFilter/minFilter = NEAREST），保持像素风格、不插值模糊。
- 每个有效像素实际积分，支持 4/8/16/32 px 每体素面，不再把 3×3 节点插值当作高分辨率烘焙。
- NEE/MIS 面积光采样、真实遮挡、GGX 下游反射、薄壁漫透射、Russian roulette；不提前截断光源能量、样本或路径吞吐量。
- 默认最少 256、最多 16,384 样本；每 RGB 通道满足 2.576 × 标准误差 ≤ 0.002 + 3% × 线性光照时停止。未收敛或触及路径安全深度时拒绝生成成品，界面允许提高样本/深度上限重试。有限采样的统计判据不等同于数学上零误差。
- Worker 读取冻结的场景快照，显示真实进度、样本数、收敛数和耗时；取消会终止 Worker，不下载半成品。
- 不自动降低贴图分辨率。固定四图模式限制单边 4096px、总图集 8M 像素，超限明确报错并要求拆分。
- AO 已进入 BaseColor，顶点颜色设白，不重复绑定相同 occlusionTexture。
- 第一表面视角相关的镜面反射留在 PBR 材质，由目标渲染器处理；多次反弹中间遇到的金属反射仍参与传播。静态 RGB 光照图不储存所有观察方向的高光。

SSS 使用薄壁漫透射语义。PBR.A 绑定 KHR_materials_diffuse_transmission，不能把粗糙度 G 当作体积厚度，也不增加第五张图或虚假 volume 扩展。当前项目安装的 Three.js GLTFLoader 不执行该扩展，但保存扩展数据；烘焙到 Emissive 的透射光仍可见。目标软件的实时 SSS 支持需单独验证。

黑环境查看时 Emissive 显示烘焙结果；查看器额外打开实时灯光会叠加 PBR 照明。保留可重新打光的原始资产时使用普通 GLB。普通 GLB 的既有常量 SSS/volume 路径未在本次烘焙重构中变更。

详细契约见 [烘焙规格](10-bake-export-spec.md)，CPU 初次验收见 [原验证报告](11-bake-verification.md)，当前 GPU 后端实测见 [GPU 验证报告](12-gpu-bake-verification.md)。运行 npm run test:bake:e2e 会构建生产版、导入复杂 RGB 场景、断言实际硬件 GPU 路径、测试取消与未收敛重试、下载并回读 GLB，再生成截图和逐像素 CPU 参考报告。npm run test:bake:gpu 另做 GPU/CPU 线性通道、独立面积积分与压力测试。

## FBX

### 现实

- 浏览器没有可靠、完整、可商用的 FBX + PBR 导出器。
- Autodesk FBX SDK 编进 WASM 的授权与分发成本高，不建议。
- assimp WASM 能导出，但材质保真度低，DCC 兼容性需逐个验证。

### 推荐管线

```text
浏览器导出 GLB → 本地 sidecar → Blender --background --python export_fbx.py
                                                    ↓
                                        FBX + textures/ + README.txt
```

Blender 脚本要点：

- `bpy.ops.import_scene.gltf(filepath=...)`
- 清理空对象、应用变换、重算切线
- `bpy.ops.export_scene.fbx(filepath=..., use_selection=True, path_mode='COPY', embed_textures=False)`
- 单位：Blender 场景 1 unit = 1 m；FBX 可设 `global_scale=1` 或 100（厘米）
- 轴向：`axis_forward='-Z', axis_up='Y'`（Blender 默认）或按目标 DCC 调整

### 交付约定

- 明确写出「FBX 的 PBR 是近似映射」，附通道表。
- 不自称「一键无损」。这是行业现状，不是实现问题。

## STL（3D 打印）

### 几何

- 只导出暴露面；剔除内部面。
- 每个四边形拆两个三角形；按体素面计算法线。
- 单位转换：`mmPerVoxel`（默认 1）。
- 坐标变换：three.js Y-up → 打印 Z-up；水平居中，最低点 Z=0。
- 二进制 STL：80 字节头 + uint32 三角形数 + 每三角形 50 字节。

### 可打印性

- **水密**：所有边恰好被两个三角形共享。
- **非流形**：仅对角棱接触的体素（四个面共一条边）无法用流形表面表达；检测并提示。
- **最小壁厚**：`1 体素 × mmPerVoxel`；低于喷嘴直径提示。
- **壳体数量**：多于 1 个壳体时提示（用户可能想要，也可能是漂浮碎块）。
- **面数**：体素面数可能很大；提供简化（合并共面）与抽壳。

修复工具：`manifold` WASM（Apache-2.0）做布尔、偏移、流形校验；不要手写半吊子修复。

### 导出报告

```text
尺寸: 120.0 × 80.0 × 64.0 mm
体素数: 18,432
三角形: 21,960
壳体: 1
非流形边: 0
最小壁厚: 1.0 mm
```

## 3MF（推荐）

- zip + XML，支持单位、颜色、多对象、多材质。
- 对多色打印远优于 STL。
- 体积比 STL 小，且可携带元数据。

v0.4 实现；STL 保留给老切片器。

## 工程文件

见 [文件格式](08-file-format.md)。默认同时提供「工程 JSON」与「GLB」两个出口，避免用户误把渲染资产当可编辑源文件。

## 导出验收清单

- [ ] GLB 通过 khronos `gltf-validator`
- [ ] GLB 在三个查看器材质一致
- [ ] FBX 在 Blender / Maya / Unity 至少各导入一次
- [ ] STL 在 Cura / PrusaSlicer / Bambu Studio 无修复提示
- [ ] 导出报告数值与源场景一致
- [ ] 1M 体素导出 < 10 秒（不含下载）
