# 材质与快捷栏

## 核心模型

材质是 PBR 参数的唯一定义；快捷栏槽位只是引用。这样：

- 改一个材质 → 所有实例同步变化（预期行为）。
- 需要独立变化 → 「复制材质」生成新 ID。
- 导出时按材质天然分组，GLB primitive / FBX material slot 干净。

禁止：每个槽位复制一份 PBR，或每个体素再存一套 PBR 浮点。前者导致材质漂移，后者让显存随体素数量线性增长。放置随机化不新增逐体素存储，而是在网格化、光追命中和烘焙时用世界坐标哈希即时解析。

## 参数

| 参数 | 范围 | 说明 |
| --- | --- | --- |
| `baseColor` | sRGB hex | 基础色；glTF `pbrMetallicRoughness.baseColorFactor` |
| `metallic` | 0..1 | 金属度；非 0/1 的中间值只用于过渡/脏污 |
| `roughness` | 0..1 | 粗糙度；避免全 0（镜面噪点） |
| `emissive` | sRGB hex | 自发光颜色 |
| `emissiveIntensity` | 0..8 | 光栅化与光追共用；>1 需 `KHR_materials_emissive_strength`。**烘焙时在 1 处截断**，见下 |
| `subsurface` | 0..1 | 次表面厚度/透光量；光栅与光追都表现为「越过明暗交界线的包裹漫反射」，导出为透射 + 体积扩展 |
| `randomization` | 7 × 0..1 | 放置随机化比例；0 保留作者值，1 为完全随机 |
| `alphaMode` | OPAQUE/MASK/BLEND | v0.2；半透明需要排序策略 |
| `baseColorTexture` | 可选 | v0.2；sRGB |
| `normalTexture` | 可选 | v0.2；线性，需切线 |
| `metallicRoughnessTexture` | 可选 | v0.2；G=roughness，B=metallic |
| `occlusionTexture` | 可选 | v0.2；R 通道 |

默认材质库提供：石灰岩、草地、泥土、橡木、树叶、铜、金、黑曜石、发光晶体、白瓷、橡胶、红塑料。新场景绑定前 9 个。

## 放置随机化

材质库中的七个滑杆分别控制色调、饱和度、明度、金属度、粗糙度、自发光和次表面。默认均为 0%，最大 100%：

- 0%：该属性严格等于材质作者值，不产生任何逐体素差异。
- 100%：该属性完全随机；中间百分比表示在作者值与随机值之间插值。
- 色调绕完整色轮偏移；饱和度、明度和 PBR 标量在合法范围内随机。
- 自发光随机化会改变发光强度；若材质本身的自发光颜色为纯黑，则使用该体素的随机基础色作为发光色。
- 次表面随机化使用独立 salt，因此透光厚度可以和自发光图案完全独立地起伏。
- 随机值由世界体素坐标、材质 ID 和属性 salt 共同决定。同一工程中外观稳定，保存、重开、光栅、光追和烘焙结果一致；复制或移动工程不会改变已经存在的体素。
- 随机化只改变渲染与导出外观，不改变体素几何、材质 ID 或工程文件中的体素数据。

## 自发光与烘焙截断

`emissiveIntensity` 上限为 8，实时预览与光栅/光追渲染都保留真实 HDR 亮度，这样发光体才能在 Bloom 和
多光源场景里"过曝"出光晕。8 位贴图存不下 >1 的辐射度，所以**烘焙时把自发光在 1 处截断**：

- 光追烘焙的 emissive 图集写 `toneMap(min(1, 辐射度))`，任何 >1 的发光量都按 1 处理，不会溢出或在色调映射后绕回。
- 未烘焙（纯因子）的 GLB 仍然写 `KHR_materials_emissive_strength`，保留作者设定的 1..8，让实时查看器自行决定曝光。

## 次表面

`subsurface` 控制"薄壁透光"的强度。渲染侧不做事真正的折射/散射积分，而是把漫反射的明暗交界线按该值
"包裹"过去，边界阴影侧因此不会变成纯黑：

```
wrapDiffuse(s, ndotl) = max(0, (ndotl + s) / (1 + s)) * 0.7 + max(0, ndotl) * 0.3
```

- 光栅化：在 `lights_fragment_begin` 的每个直射光之后补一段包裹项（`vVoxelSubsurface` 逐顶点传入）。
- 光追（CPU / WebGPU）：命中点解析同一公式，天空光权重也随 `subsurface` 略微提高。
- 三者都用同一套坐标哈希，因此颜色/厚度在光栅、CPU 光追、GPU 光追与烘焙之间一致。

## 色彩空间

- UI 与文件里的 hex 是 sRGB。
- 进入渲染前转线性：`new Color().setStyle(hex, SRGBColorSpace)`。
- 贴图：baseColor / emissive 用 `SRGBColorSpace`；normal / ORM / height 用 `NoColorSpace`。
- 序列化始终存 sRGB hex，不存线性浮点，避免往返误差。
- 光追材质表使用线性浮点；不要直接把 sRGB 值塞进 storage buffer。

## UV 与贴图策略

v0.1 无贴图，但已生成世界坐标 UV，为后续做准备。

三种模式：

1. **平铺（默认）**：UV = 世界坐标分量，`wrapS/T = REPEAT`。一个方块一个贴图周期，适合石砖、木板。导出 GLB 不需要烘焙图集。
2. **图集**：所有方块贴图打进 atlas，UV 映射到子矩形，需要 padding + bleed 防止 mip 渗色。适合大量小贴图。
3. **逐面贴花**：在方块表面绘制，需要独立 UV 与纹理层。属于「绘制模式」，后期做。

体素面 UV 由面的两条切向轴决定，保证相邻方块纹理连续；旋转/镜像方块时可选 UV 变换（v0.3）。

## 材质编辑语义

- 滑杆拖动实时更新材质实例，不重建网格；松开鼠标才入 undo 栈（避免每条 mousemove 一条历史）。
- 改颜色/金属度/粗糙度/自发光：更新材质因子；随机化变化时重建受影响网格的逐顶点材质属性。
- 改名称：只改 UI 与导出名称。
- 删除材质：若被世界或槽位引用，拒绝并提示；提供「替换为…」再删除（v0.2）。
- 复制材质：新 ID、新名称（`副本` 后缀），槽位默认不自动切换。

## 快捷栏

- 固定 9 槽，键位 `1`–`9`；滚轮循环。
- 打开 `E` 时：左侧材质列表，右侧单一材质球、PBR 面板、六项随机化滑杆与快捷栏绑定；点击材质选中，按钮「绑定到当前槽位」。
- 中键拾取：命中体素的材质绑定到当前槽位，不复制。
- 槽位为空：显示虚线框；放置时若为空则提示。
- 槽位持久化到工程文件；不是全局偏好。

## 与导出的映射

| 内部 | glTF | FBX（Blender） | STL |
| --- | --- | --- | --- |
| baseColor | baseColorFactor | Principled Base Color | 无 |
| metallic | metallicFactor | Metallic | 无 |
| roughness | roughnessFactor | Roughness | 无 |
| emissive × intensity | emissiveFactor + 扩展（烘焙时截断到 1） | Emission Color/Strength | 无 |
| subsurface | `KHR_materials_diffuse_transmission` + `KHR_materials_volume` | Principled Transmission | 无 |
| 顶点 AO | COLOR_0 | 顶点色 / 烘焙 | 无 |

FBX 的 PBR 映射并不标准化：交付时附「通道说明」，不要承诺所有 DCC 自动识别。
