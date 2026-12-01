# 系统架构

## 总览

```text
Browser (localhost)
┌──────────────────────────────────────────────────────────────┐
│ React UI                                                     │
│   快捷栏 / 材质库 / PBR 面板 / 导出面板 / HUD                  │
├──────────────────────────────────────────────────────────────┤
│ Editor（命令与状态）                                          │
│   selection · hotbar · undo · project io                     │
├──────────────────────────────────────────────────────────────┤
│ Core（纯 TS，可单测）                                         │
│   VoxelWorld · DDA · Mesher · Serialize · Exporters          │
├──────────────────────────────────────────────────────────────┤
│ Render                                                       │
│   WebGL2 raster（three.js）  ·  WebGPU path tracer（planned） │
└───────────────────────────┬──────────────────────────────────┘
                            │ 127.0.0.1 + token（planned）
┌───────────────────────────▼──────────────────────────────────┐
│ Sidecar（Tauri/Rust 或 Node/Python，planned）                  │
│   Blender headless（FBX / Cycles）· 原生文件对话框 · 批处理     │
└──────────────────────────────────────────────────────────────┘
```

## 技术选型

| 层 | 选择 | 理由 |
| --- | --- | --- |
| UI | React 19 + 手写 CSS | 状态清晰、依赖少、便于桌面壳复用 |
| 构建 | Vite 8 | 快、WebGPU/WGSL 资源处理简单 |
| 光栅化 | three.js `WebGLRenderer` | 生态成熟，PBR、阴影、GLTFExporter 开箱可用 |
| 光追 | 自写 WGSL compute | 体素可用 DDA，不需要通用 BVH |
| 核心 | 纯 TypeScript | 无 DOM 依赖，Vitest 直接测 |
| 桌面壳 | Tauri（Windows/macOS） / Electron（Linux 兜底） | 系统 WebView 体积小；Linux WebGPU 支持不足时切换 |
| 离线渲染 | Blender headless | Cycles 质量高，FBX 导出最可靠 |

## 模块边界

### Core（`src/core`）

只依赖数值与 TypedArray，不依赖 React / three.js（导出模块除外）。

- `voxelWorld.ts`：稀疏 chunk 存储、读写、材质计数、遍历。
- `raycast.ts`：Amanatides–Woo DDA，返回命中体素、进入面法线、距离。
- `mesher.ts`：剔除隐藏面、顶点 AO、按材质分组、UV 生成。
- `history.ts`：笔画级差异记录与撤销/重做。
- `materials.ts`：材质定义、默认库、PBR 参数校验。
- `serialize.ts`：工程 JSON 编解码。
- `export/`：GLB、STL（后续 FBX/3MF）。

### Render（`src/render`）

- `VoxelRenderer.ts`：three.js 场景、chunk 网格生命周期、脏块重建、光照、拾取高亮。
- `FlyControls.ts`：Pointer Lock 第一人称飞行；环绕模式用 `OrbitControls`。
- `environment.ts`：环境贴图、地面网格、演示场景。

### Editor（`src/editor`）

- `Editor.ts`：把 Core 与 Render 串起来；拥有唯一的可变状态。
- `store.ts`：外部 store，React 通过 `useSyncExternalStore` 订阅快照。
- 所有修改通过命令方法进入，UI 不直接改 world。

## 数据模型

### 体素

```ts
const CHUNK_SIZE = 32;
const CHUNK_VOLUME = CHUNK_SIZE ** 3;

interface Chunk {
  cx: number; cy: number; cz: number;
  palette: Uint8Array;        // 每个体素的材质 ID，0 = 空气
  count: number;              // 非空体素数，便于删除空 chunk
}

interface VoxelWorld {
  chunks: Map<string, Chunk>; // key: `${cx},${cy},${cz}`
  counts: Map<MaterialId, number>;
}
```

- chunk 固定 32³，坐标可为负；用 `floor(n / 32)` 与 `((n % 32) + 32) % 32`。
- 材质 ID 上限 255，满足 u8。需要更多材质时升级为 u16（文件格式预留 `paletteBits`）。
- 空气是 0，真实材质从 1 开始，避免 `undefined` 分支。

### 材质与快捷栏

```ts
interface MaterialDef {
  id: number; name: string;
  baseColor: string;          // sRGB hex，UI 层
  metallic: number;           // 0..1
  roughness: number;          // 0..1
  emissive: string;           // sRGB hex
  emissiveIntensity: number;  // 0..8
}

interface Hotbar { slots: number[]; active: number; } // slots.length === 9，值为 MaterialId
```

关键约束：**物品栏存材质引用，不存材质副本**。复制材质必须显式创建新 ID。

### 命令与历史

```ts
interface VoxelChange { x: number; y: number; z: number; before: number; after: number; }
interface Stroke { label: string; changes: VoxelChange[]; }
```

一次 pointerdown → pointerup 是一条 Stroke；重复经过同一体素只记录首次的 before。
材质属性修改单独入栈（后续版本），与体素共享 undo 顺序。

## 并发模型

v0.1 全部在主线程，百万级以下体素足够。v0.3 起迁移：

- `SharedArrayBuffer` 存放 chunk 调色板；需要 COOP/COEP 响应头。
- Web Worker 负责网格化与序列化；主线程只上传 BufferGeometry。
- 光追的 GPU 资源由主线程管理，Worker 只准备数据。
- 如果暂时无法启用 SAB，使用 transferable 双缓冲并限制单帧编辑量。

## 文件与持久化

- 自有格式：zip 容器（`scene.json` + `chunks/*.bin` + `materials/` + `thumbnail.png`）。v0.1 用单文件 JSON，见 [文件格式](08-file-format.md)。
- 自动保存：**v0.1 已实现**，localStorage，每 5 分钟一次；每个工程名保留最新 3 份快照（环形淘汰），全局预算约 3.5 MB，超限时先丢最旧的跨工程快照。快照是完整工程 JSON（与导出格式相同），可从导出面板的「自动保存」列表恢复或删除。空场景不写快照。纯函数在 `src/core/autosave.ts`，存储通过注入的 `Storage` 接口便于测试；后续如需要更多槽位或更大工程再迁移到 IndexedDB。
- 导入兼容：MagicaVoxel `.vox`（v0.2）、`.glb` 作为静态参考（v0.2）。

## 安全

sidecar 一旦引入，按「本地不受信任服务」设计：

- 只监听 `127.0.0.1`，端口随机，启动时生成一次性 token。
- 校验 `Origin`，拒绝无 token 请求；不启用 CORS 通配。
- 文件读写只允许用户显式选择的路径；导出脚本不接受任意 shell 字符串。
- 浏览器端不 `eval` 用户数据；工程 JSON 做 schema 校验与上限检查（chunk 数、材质数、字符串长度）。

## 测试策略

| 层 | 方式 |
| --- | --- |
| Core | Vitest 单测：DDA 正负坐标、chunk 边界、AO、序列化往返、STL 三角形数 |
| 导出 | `gltf-validator` / `gltf-transform inspect`；STL 用切片器/`manifold` 检查 |
| UI | Playwright：进入视角、放置、撤销、导出下载 |
| 视觉 | 固定相机截图回归（光栅化 + 光追） |
| GPU | WGSL 用 naga 校验；失败时 UI 自动回退到光栅化 |

## 性能预算（中端独显，1080p）

- 拾取 + 高亮更新：< 1 ms/帧
- 单 chunk 重建：< 3 ms；每帧上限 2 个 chunk
- 光栅化：1M 体素 ≥ 60 fps
- 光追：720p 低分辨率，1 spp/帧，静止 2 秒内收敛到可看
- 内存：1M 体素 ≈ 1 MB 调色板 + 网格开销；目标 < 300 MB
