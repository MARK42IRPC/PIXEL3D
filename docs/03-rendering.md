# 渲染设计

## 两条管线，而不是一条

| | 光栅化（编辑） | 光追（检查 / 出图） |
| --- | --- | --- |
| 目标 | 低延迟、可预测 | 正确反射、阴影、GI、自发光 |
| 技术 | three.js WebGL2 | WebGPU compute + WGSL |
| 启动 | 立即 | 按需，可后台累积 |
| 分辨率 | 全分辨率 + DPR | 0.5–1.0 缩放 |
| 何时停 | 不停止 | 收敛后停算，省电 |

编辑时永远用光栅化；用户按下「光追」或空闲 300 ms 后，叠加一层光追画布。

## 光栅化

### 网格化

- 每个 chunk 独立生成 `BufferGeometry`，只输出暴露面。
- 面剔除依据六邻域；chunk 边界修改时同时标记相邻 chunk 脏。
- 顶点属性：`position`（chunk 局部坐标）、`normal`、`uv`（世界坐标，支持平铺）、`color`（AO 灰度）。
- 按材质分组：`geometry.addGroup(start, count, materialIndex)`，chunk 的 material 数组只包含本 chunk 用到的材质。
- 阴影：`castShadow` + `receiveShadow`；方向光 shadow map 2048，覆盖场景包围盒。

### AO

Minecraft 风格顶点 AO：

1. 对面所在邻接层的三个采样点（两条边 + 角）判断占用。
2. 两边都占用 → 0；否则 `3 - (边1 + 边2 + 角)`。
3. 映射到亮度 `[0.52, 0.68, 0.84, 1.0]`，写入顶点色。

顶点色只表达遮蔽，不编码颜色；颜色来自材质，保证改 PBR 时无需重建网格。

### 光照与色彩

- `outputColorSpace = SRGBColorSpace`，`toneMapping = ACESFilmicToneMapping`。
- 环境：默认使用 Blender 自带 CC0 world HDR，EXR → equirectangular → PMREM；强度约 0.55。程序化 `RoomEnvironment` 作为离线与失败回退。
- 主光：方向光，暖白；补光：半球光，冷天光/暖地光。
- 自发光材质用 `MeshStandardMaterial.emissive + emissiveIntensity`。
- 所有 hex 颜色通过 `Color.setStyle(hex, SRGBColorSpace)` 转线性，禁止直接写入线性通道。
- 透明材质（alpha）v0.1 不支持；预留 `alphaMode`，避免半透明排序问题。

### 性能

- 只重建脏 chunk；每帧上限 2 个，其余排队。
- 视锥剔除由 three.js 自动完成；chunk 局部坐标让包围球正确。
- 远景用雾或深度淡出；编辑距离内不降级。
- 目标：1M 体素、1–2k 个 chunk 网格，60 fps。

## 光追

### 为什么不用通用路径追踪器

`three-gpu-pathtracer` 基于 BVH，对三角面场景很好；体素场景的 BVH 构建慢、内存大，而且空腔多。体素用 DDA 遍历天然更快，也更容易在编辑后增量更新。

保留 `three-gpu-pathtracer` 作为**对照 / 兜底**：如果自研 WGSL 出问题，可以临时切换验证画面。

### 数据布局

浏览器 WebGPU 版（v0.2）：

- 世界映射到区域 `origin + size`（默认 256³，围绕场景包围盒），用 `texture_3d<u32>` 存材质 ID（R8Uint 或 R16Uint）。
- 材质表：`array<Material, N>` storage buffer；每项含 baseColor、metallic、roughness、emissive、IOR、贴图索引。
- 超出区域时自动扩区域或分块多 pass；UI 显示「光追区域」边界。
- 更新：编辑后只重传脏 8³ brick 的 3D 纹理区域（`queue.writeTexture` 支持子区域）。

### 遍历

1. 相机射线进入世界包围盒。
2. 3D 纹理 DDA 逐体素步进；空体素直接跳过（GPU 纹理读取）。
3. 命中后取材质，计算直接光（太阳 + 天空 + 发光体素）。
4. 次级射线：漫反射余弦采样 / GGX 重要性采样；俄罗斯轮盘赌终止。

后续优化（v0.3）：

- brick occupancy：每 8³ 一个 64 位掩码，先跳空 brick，再在 brick 内逐体素。
- 顶层 chunk occupancy：先按 32³ 跳空。
- 共享去噪：à-trous 3–4 次，引导用深度、法线、albedo。
- ReSTIR 直接光（可选），提升多光源与发光体素质量。

### 累积与交互

- 每帧 1 spp，写入 `accumulation` 纹理；相机或场景变化时清零。
- 光追模式与光栅共用同一套输入：指针锁定后 `WASD` 移动、左键摧毁、右键放置、中键或 `F` 拾取；相机矩阵每帧检查，变化即从 0 重新累积。
- 光追下编辑仍立即写世界；视口最多每 120 ms 重建一次光追场景并清零累积，避免拖动时反复重建拖慢交互。
- 累积计数到 256 或 512 后暂停 compute，仅显示。
- 相机移动时降到 0.5 分辨率，停下后回到 1.0。
- 页面隐藏时暂停（`visibilitychange`），避免后台耗电。

### 色彩与输出

- 线性 HDR 累积 → ACES/AgX 色调映射 → sRGB 显示。
- 截图导出 PNG（16-bit 可选）与 EXR（后续）。
- 光追与光栅化共用同一套材质参数与相机，避免「预览与导出不一致」。

### 降级路径

| 能力 | 条件 | 行为 |
| --- | --- | --- |
| WebGPU | `navigator.gpu` 可用且适配器获取成功 | 启用光追按钮 |
| WebGL2 | 默认 | 光栅化编辑 |
| WebGL1 | 极老设备 | 不支持；显示要求 |
| 设备丢失 | `device.lost` | 自动回光栅化，提示重试 |

## 已知坑

- 浏览器标签页后台会节流；`requestAnimationFrame` 不可依赖。
- Pointer Lock 的 `Esc` 不可拦截；第一次 Esc 交给浏览器解锁，之后的 Esc 打开 / 关闭设置菜单。
- 设置、帮助、导出或材质库打开时，视口输入统一禁用，避免相机和建造快捷键穿透。
- 中键在 Windows 触发自动滚动，必须在 `mousedown` 与 `auxclick` 上阻止默认。
- 右键菜单必须 `contextmenu.preventDefault()`。
- `SharedArrayBuffer` 需要 COOP/COEP；第三方字体/CDN 会因此失败，资源同源自托管。
