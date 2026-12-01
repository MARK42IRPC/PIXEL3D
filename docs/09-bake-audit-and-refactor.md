# 烘焙导出链路审计与重构方案

审计日期：2026-11-03。本文保留重构前的实现、测试和独立数值实验作为历史证据，以下「当前」均指审计时版本。重构后的契约与验证见 `10-bake-export-spec.md` 和 `11-bake-verification.md`。旧解析烘焙入口现已移除。工作目录没有 Git 仓库元数据，以下位置以审计时文件行号为准。

需求修订：用户随后明确要求最终光照截断至 1、基础色包含 AO、四类贴图、锐边 UV 孤岛和准确性优先。目标契约已更新为 `docs/10-bake-export-spec.md`。以下实验保留为现状证据；截断至 1 和 AO 乘入基础色本身不再列为缺陷。

## 1. 结论

用户观察有明确代码和实验依据。当前“光追烘焙”实际使用发光面解析形状因子与有限遮挡射线，主要计算材质自发光以及发光面到接收面的直接贡献，没有继续追踪场景内的多次反弹。它使用射线判断可见性，但不是与预览一致的多反弹路径追踪烘焙。

此外，最终截断之后又使用了显示用色调映射，额外改变贴图数值；边界采样还会错误选择随机化材质的体素坐标。需要修复光能分布、非必要的亮度压缩和表面身份。最终截断至 1 按最新要求保留；单纯提高贴图分辨率、补边或增加当前 samplesPerPoint/bounces，不能消除其余根因。

天空与日光不参与烘焙是现有 UI 和文档明确约定，不应作为 bug 自动改成与编辑器预览相同的环境。正确的比较条件应是相同场景、相同光源设置、相同输出变换，并限定可被静态贴图表达的通道。

## 2. 实际调用链

```text
ExportDialog.download('baked-glb')
  → project()：世界和材质引用
  → bakeRaytracedSurface()
      → meshWorld()：暴露面、顶点 AO、逐体素外观
      → buildRtScene()：稠密体素区域、DDA、材质表、brick 加速结构
      → collectEmissiveQuads()：暴露发光面
      → 每面默认 3×3 光照节点
          → sampleSurfaceRadiance(..., {worldLight:false, sunLight:false, emitters})
              → 自身 Le
              → addEmitterIndirect → gatherEmitterGlow
                  → quadIrradiance × quadVisibility
              → 金属再加一项按粗糙度缩放的 gatherEmitterGlow
      → 双线性扩展到 4/8/16/32 px 每面
      → 基础色×AO、toneMap(min(L,1))、PBR/法线/厚度通道
      → 8-bit 图集补边
  → encodeBakedImages()：PNG 或 Canvas JPEG
  → exportGlb()：图集、单材质、每原材质组一个 primitive
  → 导入器重新解释材质，按自己的灯光与显示变换渲染

普通 GLB
  → 无随机化：材质因子 + 合并几何
  → 任一材质启用随机化：surfaceOnly 图集 → 同一套编码和 GLB 组装
```

入口：`src/ui/ExportDialog.tsx:37–98`。烘焙：`src/render/raytrace/bake.ts:102–437`。传输：`src/render/raytrace/core.ts:522–778`。编码：`src/core/export/textureEncoding.ts:40–90`。输出：`src/core/export/glb.ts:86–384`。

## 3. 按影响排序的发现

### P0：正式烘焙分支没有多反弹，质量参数失效

`bake.ts:337` 总是传入 emitters 数组；`core.ts:579–600` 因而进入 gather 分支，跳过调用 traceRadiance 的半球采样循环。即使数组为空，JavaScript 中仍为真。`addEmitterIndirect` 只对发光面累加一次贡献，不会把普通表面变成下一跳反射源；“Indirect”命名掩盖了它实际算的是发光面直达接收面的光。

samplesPerPoint、maxBounces 和随机种子没有参与该分支的积分。金属分支也只再次调用同一 gather，并非增加反射路径。

实测：同一场景、同为 3×3 光照网格，`spp=1,bounces=1` 和 `spp=16,bounces=4` 的 emissive 图集逐字节相同，SHA-256 前 16 位均为 `928060b620606bd1`。天花板反弹场景的 gather 返回 0，原 CPU 随机路径分支在 16,384 条初始半球路径下得到非零值约 0.021616。后者只用于证明存在被漏掉的路径，不作为物理真值。

### P0：截断后加入非必要的显示用色调映射

`materials.ts:69` 定义 `EMISSIVE_BAKE_LIMIT = 1`；`bake.ts:358–360` 写入 `toneMap(min(L,1))`；`core.ts:780–784` 的 toneMap 包含 0.9 曝光、ACES 风格压缩和 sRGB 编码。`glb.ts:227–239` 烘焙材质固定 `emissiveFactor=[1,1,1]`，没有输出 emissiveStrength。

实测：孤立白色发光体素强度为 1、2、8 时，三张图集完全相同，RGB 最高值均为 229。按用户最新要求，最终输出的高亮饱和属于预期，但线性值 1 应经 sRGB 编码为 255，不能再经 toneMap 降为 229。0.25 和 0.5 也被额外压缩。若下游再执行色调映射，就会对已经压缩的数据再次映射。sRGB 编解码本身不是重复色调映射。

普通 GLB 的 surfaceOnly 自动图集也复用了该编码。普通资产导出与本次烘焙输出应明确区分；烘焙出口按新要求不使用 emissiveStrength 恢复 HDR。内部积分仍保留真实高亮，直到最终合成后才截断。用户已确认发光体自身 Le 也写入该图，与直接光和间接光合成后统一截断。

### P0：边界采样丢失所属体素，随机化外观串格

`bake.ts:238–245` 已经知道正确的体素与解析后的外观，但调用 sampleSurfaceRadiance 时只传 materialId。`core.ts:537–542` 又用 `floor(point - normal*0.5)` 反推体素。光照节点落在面边界，切向坐标到达相邻整数格时会取到邻格；normal 方向的 0.002 偏移不能修正切向归属。

实测：一个孤立随机化发光体素，surfaceOnly 图集只有一种颜色 `61,61,61`，正常烘焙却有 23 种颜色。面心 Le 为 0.0577048，面边界 Le 为 0.0752624；后者恰好来自邻格随机化值。该缺陷也可能作用于接收表面的随机基础色、金属度、粗糙度。

修复应显式传入 surface/voxel identity，不能靠把全部采样点向面内缩来回避，否则会重新引入接缝位置不一致。

### P0：遮挡不是面积光的正确积分

`core.ts:714` 只要发光面中心可见就直接返回 visibility=1；只有中心被挡才测试四个四分点，得到 0/0.25/0.5/0.75/1 的可见性。它没有对可见性和几何权重联合积分。

实测：接收点 `[0.6,1.002,0.5]`，发光面为 `[3,4]×{5}×[0,1]`，遮挡体素为 `[1,3,0]`。面心可见，四个四分点中两个被挡。128×128 中点积分得到约 39.84% 的面积被遮挡，可见的几何加权贡献仅约 54.46%。当前算法有无遮挡都返回 0.00855285；该面片数值积分对照约为 0.00465753。对照使用相同 DDA，因此用于隔离可见性估计问题，不代表独立验证了 DDA。

其他需要覆盖的代码问题：

- `core.ts:651–653` 按最大几何形状因子的 0.2% 丢弃面片，未考虑发光强度与所有被丢弃面片的总贡献，不具备“全部光源贡献守恒”的保证。
- `core.ts:675` 用面心判断接收半球，没有对跨越切平面的面片做裁剪。应增加跨地平线测试，不能把当前公式直接称为任意遮挡情况下的精确积分。
- `core.ts:739` 把阴影射线长度按距离缩短 0.1%；远距离时缩短段不再是小的几何偏移，需要用源/目标表面身份和尺度明确的 ray interval 处理。
- DDA 的起点实体格跳过策略（`core.ts:314–323`）及 4096 次循环上限，应单独验证边界、薄墙、长距离与起点在实体内的行为。这里是审查风险，未用现有实验认定所有相关场景都出现漏光。

### P1：贴图像素数不等于实际光照解析度

`bake.ts:112` 默认每面只采 3×3 节点；`bake.ts:349` 将这些值插值到最终贴图。把 UI 从 8 px/面调到 32 px/面，并没有增加节点数。窄阴影、细小遮挡和局部高亮可能根本没有进入采样。

`bake.ts:179–184` 还会根据发光面数量把网格降到 1。`ExportDialog.tsx:87` 只检测 texelsPerFace 是否下降，不提示 sampleGrid 或 samplesPerPoint 的下降。`MAX_EMITTER_SAMPLES` 也不是硬工作量上限：降到 grid=1 后仍可能超预算。

### P1：CPU 预览、GPU 预览、烘焙是三种不同模型

- CPU：`core.ts:414` 太阳系数 2.6，`core.ts:435` 非金属 F0=0.08；GGX 半向量采样后的权重仅使用 Fresnel/分支概率，缺少完整 BRDF/PDF 配套计算；还包含经验环境补光与亮度截断。
- GPU：`GpuRaytracer.ts:341` 太阳系数 1.2，`:345` F0=0.04；镜面方向通过随机扰动构造，并非同一个 GGX 采样实现。
- 烘焙：`core.ts:750–760` 的 glossy gather 只是 Lambert gather 乘粗糙度系数，没有实际的粗糙度方向锥采样，与前面的注释不符。
- 显示：CPU 用标准分段 sRGB，GPU `:436` 使用 1/2.2 幂近似；光栅渲染另有 1.18 曝光。

因此“直接调用当前 CPU traceRadiance”只能恢复部分路径，不能作为完整重构的终点。CPU/GPU 一致性应建立在共同材质/光源契约与数值验证上，不应把现有任何一张预览图直接当作绝对真值。

### P1：emissive 同时承担材质发光和烘焙反射，语义不清

当前 `BakedSurface.emissive` 将自身 Le、接收到的漫反射光以及近似金属反射混合到同一张图。下游会把所有这些值解释为材质发光。实时灯光可继续叠加；若目标渲染器把这些面当作 GI 光源，原本已经烘焙的反射光还可能再次参与传播。

静态 RGB 贴图缺少观察方向，不能完整表达随视角变化的金属/镜面反射。产品目标应明确为“发光与视角无关的漫反射烘焙”，镜面保留给运行时，或另提供明确标注近似的展示模式。

`bake.ts:352–354` 将 AO 乘进基础色、再清空顶点色，符合用户最新要求，需继续避免同一 AO 重复相乘。内部传输应使用未预乘经验 AO 的材质颜色。SSS 图集和倒角法线被导出了，但黑世界发光面 gather 不进行相应透射和法线散射计算；输出通道存在不等于参与了烘焙传输。

### P1：普通 GLB 还有独立的低强度丢失

`glb.ts:275–281` 仅在 intensity>1 时输出强度，其他情况直接使用作者定义的发光颜色。实测白色发光颜色、强度为 0/0.25/0.5/1 时，普通 GLB 都是 emissiveFactor=[1,1,1] 且缺省 strength=1。材质只要保留非黑发光颜色，即使强度为 0 也会错误发光。

应统一因子材质和图集材质的 Le 定义，覆盖 0、低于 1、高于 1 的全部范围。

### P2：后处理、编码与执行方式放大误差或成本

- GLB 当前采样器为 NEAREST/NEAREST（`glb.ts:366`）。补边主要为下游改用过滤时提供保护，不能在当前采样器下修正采样不足或硬阴影。
- 补边发生在 8-bit 编码以后。无邻居时的“外推”又被夹回边缘两像素范围；对一维单调边缘而言结果退化为复制边缘值，并不延续斜率。应以明确的边界延拓和过滤策略替代“精确连续”的表述。
- JPEG 路径同时压缩 emissive 和金属度/粗糙度，数值通道可能受有损编码干扰。默认无损 PNG 不涉及这一问题；浏览器 JPEG 编码尚未做实图误差测量。
- `png.ts` 用未压缩 deflate 写 PNG；每张 8M 像素 RGBA 图约 32MB，3–5 张原始图已约 96–160MB，尚未算 mesh、光追区域、PNG/GLB 拼接副本。
- 烘焙在主线程同步完成。30ms setTimeout 只让状态先更新，不能让烘焙可取消或逐块反馈进度。未来移入 Worker 时还需修复 project() 只持有可变引用的问题。
- `exportGlb()` 自行触发表面烘焙，导致封装层依赖 render/raytrace，难以单独验证、缓存和分阶段重试。

## 4. 建议的数据契约与边界

保留现有体素 DDA/brick 加速、暴露面提取、随机化函数及经校验的 GLB 二进制封装；针对职责拆分，不先整体替换底层。

```text
不可变 BakeRequest / SceneSnapshot
    ↓
SharpEdgeChartAtlas：锐边孤岛、mask、faceId、voxel、materialId、法线、UV
    ├─ MaterialPass：baseColor、Le、metallic、roughness、normal、AO、SSS 数据
    └─ TransportPass：直接漫反射、间接漫反射、样本数、方差
         ↓
LinearBakeBuffers：Float32，通道分离，保留 HDR
         ↓
有表面身份约束的过滤/降噪/补边
         ↓
ExportPolicy：四图输出、光照最终截断、基础色 × AO
         ↓
TextureEncoding：明确颜色空间、线性 [0,1] 量化、无损编码
         ↓
GLB Writer：只封装，不生成光照
```

建议接口：

```ts
interface SurfaceRef {
  faceId: number;
  voxel: [number, number, number];
  materialId: number;
  position: Vec3;
  geometricNormal: Vec3;
  shadingNormal: Vec3;
}

interface LinearBakeResult {
  emissionLe: Float32Array;
  directDiffuse: Float32Array;   // 已含接收材质响应的出射亮度
  indirectDiffuse: Float32Array;
  sampleCount: Uint32Array;
  variance: Float32Array;
  // baseColor/normal/ORM/AO/SSS 为独立材质通道
}
```

必须固定“直接/间接”的含义：光源→当前表面是直接光；经至少一个其他散射表面才到达当前表面是间接光。Le 不计入任何反射通道。也可内部保存 irradiance，但必须明确在何处乘接收材质，禁止漏乘或重复乘。

## 5. 传输核心方案

1. 先建立 CPU 的确定种子参考实现：显式 BSDF evaluate/sample/pdf、发光面采样、射线可见性、路径 throughput、Russian roulette 和反弹计数语义。第一阶段可限定不透明 Lambert 漫反射，先把辐射计量做对，再增加一致的 GGX。
2. 每个散射点做下一事件估计（NEE）：按功率分布抽取发光面，再在面内采样位置，携带选灯概率和面积到立体角的 PDF 变换；保留所有非零光源的采样支持。与 BSDF 路径命中发光面的项用 MIS 组合，避免重复计能。[R3]
3. Lambert 接收面的初次积分不需要相机观察方向；后续各跳的 BSDF 仍使用前一段路径方向。镜面出射亮度不冒充视角无关 lightmap。
4. 准确烘焙在每个有效 texel 内分层/低差异采样，并按误差条件增加 spp；不再以粗网格插值或静默降采样满足时间预算。长任务提供进度与取消。
5. 默认沿用黑环境、无太阳；为预览和烘焙传入统一 LightingContext。用于比较的视口增加相同黑世界配置，而不是改变现有导出含义。
6. 不把任意 radiance clamp 或 throughput clamp 当作能量正确算法的一部分。防火花措施应单独配置、记录偏差；先用 MIS/更合理采样降低方差。
7. CPU TypeScript 和 GPU WGSL 不会天然共享一份可执行函数。共享材质布局、常量、算法规范和场景快照，分别实现，再以通道均值/误差置信区间检查一致性。CPU 参考稳定后迁移 GPU，避免同时调三种近似。

现有解析矩形积分可保留为无遮挡 Lambert 面光源的测试基准；若用于半遮挡，必须有正确的可见性联合积分/细分与误差控制。不能直接与 NEE 相加，造成同一直接光重复计算。正式输出不设会降低数学正确性的快速替代分支。

## 6. 编码与导出策略

本节按用户补充要求修订，完整通道、命名、UV 和质量契约见 `10-bake-export-spec.md`。

```text
L = Le + Direct + Indirect（已由用户确认）
RGB8 = round(linearToSrgb(clamp(L, 0, 1)) * 255)
emissiveFactor = [1, 1, 1]
烘焙出口不使用 emissiveStrength 放大
```

内部积分不截断高亮；求期望与合成后按通道截断，不调用显示 toneMap。输出饱和是产品约定，不能反向用于缩短路径或提前截断光源。NaN、误差与截断统计写入报告。

BaseColor 在线性空间计算标准材质色 × AO，再编码为 sRGB。PBR 的 G=roughness、B=metallic、A=SSS，R 保留 0；用漫透射扩展读取 A，不能把同图 G 误作旧厚度通道。Normal 始终输出。四图无损 PNG，按语义命名 GLB 内嵌 images 与 textures。锐边 chart 与出血替代逐体素独立瓦片。

## 7. 实施顺序与完成条件

| 阶段 | 工作与主要文件 | 完成条件 |
| --- | --- | --- |
| A：回归基线 | 新建物理不变量与场景测试；保留最终截断要求，移除旧 toneMap 期待；隔离 scratch 导出 | 明确记录现有错误，不把旧 hash/229 饱和值锁成正确结果 |
| B：通道与身份 | 拆 MaterialPass/LinearBakeResult；显式 SurfaceRef；移除 emissive 的显示 toneMap；区分普通资产和烘焙策略 | 单体素不串格；未饱和区编码正确；超过 1 的最终通道截为 1；内部光照保留真实强度 |
| C：真正传输 | 重构 `core.ts`、发光面采样、BSDF/PDF/MIS、多反弹与 SurfaceIntegrator | 半遮挡能量正确；反弹场景非零；spp 增加降低统计误差；bounce 设置有真实作用 |
| D：图集与任务 | 锐边 chart、逐 texel 采样、gutter、误差统计；Worker、进度、取消、冻结输入 | 共面 UV 连续、锐边断开、无串岛；未收敛不报完成；不得静默降质量 |
| E：GPU 与导入验收 | 统一 CPU/WGSL 契约；四图无损编码、标准化命名/绑定、GLB 回读 | 结构和线性通道正确，命名稳定；目标过滤与导入器下验证接缝和 SSS |

每阶段都应可单独合并验证。精度优先于耗时，不把旧近似路径作为默认或超时后备方案。仅在基线和性能测量后决定 GPU 投入及工期。

## 8. 验收场景

- 无光源的黑世界：所有反射/发光输出为 0。
- 孤立发光体素：内部 Le 与采样位置无关，强度翻倍，线性输入翻倍；输出包含 Le，合成后才执行 [0,1] 截断。
- 随机化体素：同一体素同一材质外观恒定，只有真实空间归属变化才改变随机值。
- 无遮挡面光源：与解析形状因子或高密度数值积分一致；远场距离变化趋势正确。
- 中心可见/中心被挡的半遮挡：覆盖两种情况，与联合积分对照，避免中心优先偏差。
- 不能直视光源的天花板/拐角反弹：增加允许的路径深度后出现正确传输；多色反弹产生颜色渗透。
- 大量弱灯与少量强灯：不按几何阈值丢掉显著总能量；拆分相同均匀发光面不应改变结果。
- DDA：薄墙、长距离、掠射、整数边界、负坐标、起点在实体内、光源端点。
- 高对比接缝：在 materialId 相同但随机外观不同的邻格上，避免无条件把材质 discontinuity 当成光照接缝平滑。
- glTF round-trip：解码四张 PNG 后与最终截断/量化的缓存对比，检查 image/texture 名称、PBR.G/B/A 与 SSS 绑定；不做 HDR 强度恢复。
- CPU/GPU：先比较线性通道，后比较统一曝光/显示变换后的图像；不要求不同随机采样器逐像素逐位相同。
- 固定金属相机旋转对照：说明哪些变化保留在运行时，避免把静态贴图的能力边界误报为 bug。

建议先用无遮挡白色 Lambert 场景标定参考误差。确定性材质通道按编码量化误差验收；蒙特卡洛通道用多个独立种子、均值与置信区间验收，避免把单次“看起来更平滑”当作正确性。

## 9. 本次验证记录与范围

- `npm test -- --reporter=dot`：17 个测试文件、117 项测试全部通过，包括 GLB validator 用例。
- `npm run typecheck`：通过。
- `node scripts/audit-bake.mjs`：输出上述质量参数、强度、体素归属、半遮挡、多反弹诊断数值。脚本只报告行为，不把当前错误写成必须通过的断言，也不写入模型/贴图文件。
- 本次未执行 GPU 实际渲染对照、Blender/Unity 导入或浏览器 JPEG 视觉比较；涉及这些步骤的项目列为后续验收。
- 现有测试偏向格式有效性、非黑、连续性和旧行为保持；`tests/export.test.ts:694–720` 的最终截断与新要求一致，但其 toneMap 饱和值需要更新。格式验证器通过不能证明光传输正确。
- 原有 `tests/_scratch.test.ts` 在测试时会向写死的临时路径输出 `uvspace.png`；应与正式测试隔离。本次未修改该文件。

## 10. 技术依据

外部原始资料于审计时读取；以下依据用于规范和积分器设计，不替代项目代码与数值实验。

- [R1] Khronos glTF 2.0 Specification，emissive 贴图的 sRGB 解码、线性因子和非颜色通道定义。
  `https://raw.githubusercontent.com/KhronosGroup/glTF/main/specification/2.0/Specification.adoc`
- [R2] Khronos KHR_materials_emissive_strength，强度标量与因子、解码后的贴图相乘，可表达大于 1 的发光。
  `https://raw.githubusercontent.com/KhronosGroup/glTF/main/extensions/2.0/Khronos/KHR_materials_emissive_strength/README.md`
- [R3] Physically Based Rendering, 4th ed., A Better Path Tracer，光源采样、BSDF 采样、PDF、MIS 和 throughput 更新。
  `https://pbr-book.org/4ed/Light_Transport_I_Surface_Reflection/A_Better_Path_Tracer`
