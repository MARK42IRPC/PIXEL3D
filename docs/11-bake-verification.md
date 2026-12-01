# 烘焙重构与端到端验证

日期：2026-11-03。范围：PIXEL3D 的准确烘焙导出链路。运行时实现、生产构建和浏览器回读均已验证；原始审计保留在 `09-bake-audit-and-refactor.md`，贴图契约见 `10-bake-export-spec.md`。

本文保留首次 **CPU 后端** 的验收数字。此后已接入硬件 GPU；当前耗时、实际生产 Worker 验证和 GPU/CPU 对照见 [GPU 验证报告](12-gpu-bake-verification.md)。下列约 183 秒是 CPU 基线，不是当前默认 GPU 的耗时。原 CPU 机器报告已保存在 `artifacts/bake-gpu/cpu-baseline-*.json`；`artifacts/bake-e2e/` 现在保存最近一次 GPU 运行产物。

## 实现结果

调用链现为：

```text
ExportDialog
  → bakeClient：复制场景/材质快照，创建独立 Worker
  → bake.worker：解析快照
  → bake/atlas：表面身份、锐边图集、覆盖 mask
  → bake/transport：逐 texel 面积光 NEE + BSDF / MIS + 多次反弹
  → bake：统计误差、最终线性合成与截断
  → chart 内 4px 出血 → 四张无损 PNG
  → glb：固定命名/槽位/扩展/统计信息
  → transferable ArrayBuffer → 实际浏览器下载
```

- 已移除旧的解析发光面 gather 及 `sampleSurfaceRadiance` 入口，防止再次把直接光误称为多反弹 GI。预览仍使用自己的交互近似。
- DDA 同时处理实体进入与退出边界；可见性逐面积光样本判断，不以面心通畅代表整个发光面通畅。
- 所有非零光源保留采样支持。几何引导选择与功率分布混合，配合 MIS 降低方差；GGX 使用 visible-normal sampling，采样与 PDF 匹配。
- 分别累积 Le、Direct、Indirect。仅最终合成后逐 RGB 截断至 [0,1]，再编码 sRGB，不经过显示 toneMap，不压低场景中的真实光源强度。
- BaseColor 在线性空间乘一次 AO；PBR 为 R=0/G=粗糙度/B=金属度/A=薄壁漫透射量；Normal 始终存在且为切线 +Y。
- 共面连通面共享 UV chart，锐边切开；保留孔洞和面/体素/材质身份。每 chart 独立出血，无隐式降分辨率。
- 后台任务支持真实进度、终止取消、失败报告。未收敛和路径安全上限触发都拒绝生成成品；重试提高计算上限，达到最大上限后明确停止。

主要代码：`src/render/raytrace/bake.ts`、`bake/atlas.ts`、`bake/transport.ts`、`bake/surface.ts`、`bakeClient.ts`、`bake.worker.ts`、`src/core/export/glb.ts`、`png.ts`、`textureEncoding.ts`、`src/ui/ExportDialog.tsx`。

## 数值与回归测试

`npm test`：20 个测试文件、132 项测试全部通过，没有跳过测试。`npm run typecheck` 与生产构建通过。构建仍有主 bundle 大于 500kB 的提示，不影响本次验证。

| 验证项 | 方法与结果 |
| --- | --- |
| 面积光无遮挡 | 独立线段/AABB 可见性 + 面积中点积分：参考 0.0125800809，路径估计 0.0126134312，偏差约 0.265% |
| 面积光部分遮挡 | 独立参考 0.00422547808，路径估计 0.00422549138，偏差小于 0.001% |
| 复杂 RGB 场景直射 | 三处接收面、三个颜色通道，分别与独立面积积分比较并通过 |
| 间接光 | 无直接路径的顶棚反弹场景仍得到非零间接光；无深度截断 |
| 光源能量 | 强度从 1 增至 8，未截断传播贡献同步增加 8 倍 |
| 透射 | 不透明壳体背面为黑；开启 SSS 后可通过进入/退出边界获得非零光照 |
| GGX / SSS 能量 | 五组金属度、粗糙度、掠射角、SSS 配置与独立球面方向积分一致；白炉能量检查通过 |
| 编码 | 0/0.25/0.5/1/2/8 边界正确；线性白 1 编码为 255，PNG 回读字节一致 |
| Worker 边界 | 场景与材质复制后修改源数据不污染任务；取消和失败都会终止 Worker |
| UV / 通道 | 共面连通、锐边分岛、孔洞、4px 防串色、命名、G/B/A、AO 单次相乘和超限拒绝均通过 |

## 实际浏览器端到端验证

复现入口：

```bash
npm run test:bake:e2e
```

默认使用本机 Microsoft Edge，`EDGE_PATH` 可覆盖浏览器路径，5180/5181 端口需空闲。测试通过 UI 打开工程、选择参数并点击导出；观察的是生产构建中的真实 Worker，不绕过界面调用 Node 烘焙函数。

测试工程为 `scripts/fixtures/complexBakeScene.ts` 的 RGB Transport Lab：81 个体素、222 个暴露面；红/绿/蓝光源强度分别为 5/3/7；包含灰地面、彩色墙、顶棚、错位挡板、狭窄开口、光滑金属、粗糙金属、SSS 面板，以及金属度/粗糙度/SSS 的逐体素随机化。

运行参数：4px/体素面、25% 倒角法线、黑环境、无太阳、无显示 toneMap。生产误差目标保持 `2.576 × 标准误差 ≤ 0.002 + 0.03 × |均值|`，没有为了通过测试放宽目标。

| 检查 | 实测 |
| --- | --- |
| 有效 texel | 3,552 |
| 图集 | 116×152；51 个锐边 chart；每岛 4px 出血 |
| 取消 | 28ms 返回可操作状态；取消后没有下载 |
| 初始 16,384 样本上限 | 80 个 texel 未收敛，正确拒绝导出 |
| 65,536 上限重试 | 3,552/3,552 全部达到统计误差目标 |
| 最终实际样本 | 11,414,016；单 texel 256–55,232 |
| 路径截断 | 0 |
| 单次成功积分耗时 | 183.35 秒；前一轮未收敛耗时 173.70 秒，重试从头计算，不承诺固定耗时 |
| 界面响应 | 100ms heartbeat 的最大间隔为 515.3ms；无浏览器页面异常 |
| 下载文件 | 约 78 KiB，四张内嵌命名 PNG |
| glTF Validator | 0 errors / 0 warnings；5 条 info，见下方说明 |
| 图像检查 | BaseColor/PBR/Normal 与源材质生成值逐字节一致；Emissive 的出血按有效 mask 重建后一致 |
| 几何检查 | GLB 内的 POSITION/NORMAL/UV/TANGENT/COLOR 与期望数组一致；236 条共面共享边 UV 连续 |
| 实际回读 | stock Three.js GLTFLoader 成功加载四图及切线，颜色空间/过滤器正确，材质保持 OPAQUE |

三色主导 texel 分别为 535/318/503；224 个有效 texel 至少一个通道最终饱和至 255。正视、左视、掠射、缩小视图，以及 BaseColor/Normal/PBR 检查图均已输出；在这些检查视图中未见明显共面 UV 裂缝或不相关孤岛借色。

Validator 的 5 条 info 是四张非 2 次幂纹理尺寸提示，以及当前 validator 不认识 `KHR_materials_diffuse_transmission`。因此「0 error / 0 warning」不代表该扩展已由 validator 完整验证；扩展槽位、A 通道数据与加载器保留行为另有明确断言。

## 导出像素与高采样参考

`scripts/bake-reference.mjs` 在 10 个预先选定的 texel 上各运行 131,072 条路径，使用独立种子、均匀子像素位置和固定预算，不使用自适应提前停止。位置包括三色地面、遮挡区、较难收敛的顶棚边缘、挡板背面、两种金属、SSS 正反面。

比较的是实际下载 GLB 的 Emissive PNG。10 个位置全部通过，30 个颜色通道的最大字节差为 **2/255**。容差在运行前按生产误差目标、参考标准误差和 PNG 量化误差定义，不根据观察结果放宽。

这个对照与生产使用同一个物理积分器，所以它验证的是随机采样收敛、像素位置和编码链路，不冒充第二套独立物理解算器；上面的面积/AABB 参考和球面积分测试提供独立算法交叉检查。

## 产物

全部在 `artifacts/bake-e2e/`：

- `complex.pixel3d.json`：可在应用中重新打开的复杂测试工程。
- `RGB Transport Lab-baked.glb`：浏览器实际下载的文件。
- `RGB Transport Lab_BaseColor.png`、`_Emissive.png`、`_MetallicRoughnessSSS.png`、`_Normal.png`：从 GLB 中提取的原始 PNG。
- `preview-Roughness.png`、`preview-Metallic.png`、`preview-SSS.png`：独立数据通道查看图，避免把 PBR.A 当作显示透明度。
- `progress.png`、`completed.png`：实际 UI 状态。
- `baked-front-1.png`、`baked-left-1.png`、`baked-grazing-1.png`、`baked-front-1.8.png`：黑环境烘焙结果多视角。
- `baseColor-front-1.png`、`normal-front-1.png`、`pbr-front-1.png`：材质与法线检查；PBR 图明确添加了测试灯光，不与黑环境烘焙图混淆。
- `e2e-report.json`：收敛、耗时、取消耗时、UI heartbeat、Worker URL、validator、贴图/模型回读及 SHA-256。
- `reference-report.json`：逐位置 direct/indirect/标准误差、实际字节、参考字节和判定。
- `preflight.json`：诊断阶段的不收敛统计；这不是正式成品报告。正式结果以 `e2e-report.json` 为准。

## 已明确的边界

1. 准确性以正确估计器、统计误差与参考测试衡量，有限样本不承诺绝对零误差；未使用有偏降噪掩盖残差。
2. 第一表面的视角相关镜面反射留在运行时 PBR。中间反弹遇到的 GGX 金属反射参与烘焙；静态 RGB 贴图不表达所有视角的高光。
3. SSS 参数代表薄壁漫透射，不是完整体积散射。当前安装的 Three.js GLTFLoader 保存该扩展但不渲染实时漫透射；已经写进 Emissive 的透射光可正常显示。Blender、Unity 等导入器未在本次运行中实测。
4. 导出的过滤方式不使用 mipmap。查看器若自行强制生成普通整图 mipmap，需要另外验证接缝；现有 4px 出血不构成对任意 LOD 的保证。
5. 固定四张物理贴图，超出单边 4096px 或 8M 图集像素预算会明确失败，没有多页输出，也没有自动降分辨率。
6. 本次验证针对烘焙导出；交互预览的天空、太阳、wrapped diffuse 和其他速度近似未被改写为同一个物理后端。
