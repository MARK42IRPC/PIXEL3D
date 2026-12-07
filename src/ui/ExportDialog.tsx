import { useEffect, useMemo, useRef, useState } from 'react';
import { editor } from '../editor/Editor';
import { serializeProject, type ProjectData } from '../core/serialize';
import { exportGlb } from '../core/export/glb';
import { exportStl } from '../core/export/stl';
import { assertMarkerExportIsland, formatSplitFilename, splitProjectByIslands } from '../core/export/splitIslands';
import { buildPrintReport, type PrintReport } from '../core/export/printReport';
import {
  TEXTURE_COMPRESSION_OPTIONS,
  encodeBakedImages,
  type TextureCompression,
} from '../core/export/textureEncoding';
import { clampNumber, materialHasRandomization } from '../core/materials';
import { getExportOrigin } from '../core/markers';
import { AUTOSAVE_SLOTS, formatAutosaveTime } from '../core/autosave';
import { bakeRaytracedSurface, type BakeOptions, type BakeProgress } from '../render/raytrace/bake';
import { exportBakedGlbAsync, BakeExportError } from '../render/raytrace/bakeClient';
import { useEditor } from './useEditor';
import { exportTimelapseVideo } from '../core/export/timelapseVideo';
import { frameFileName } from '../core/timelapse';

type ExportKind = 'glb' | 'baked-glb' | 'stl' | 'project';

export function ExportDialog({ onClose }: { onClose(): void }) {
  return (
    <div className="panel-backdrop" onMouseDown={onClose}>
      <div className="panel export-panel" onMouseDown={(event) => event.stopPropagation()}>
        <ExportPage onClose={onClose} />
      </div>
    </div>
  );
}

export function ExportPage({ onClose }: { onClose?(): void } = {}) {
  const state = useEditor();
  const [mmInput, setMmInput] = useState<string | null>(null);
  const mmPerVoxel = state.settings.voxelSizeMm;
  const [bakeResolution, setBakeResolution] = useState(8);
  const [bakeBackend, setBakeBackend] = useState<NonNullable<BakeOptions['backend']>>('auto');
  const [edgeBevelPercent, setEdgeBevelPercent] = useState(0);
  const [textureCompression, setTextureCompression] = useState<TextureCompression>('lossless');
  const [splitIslands, setSplitIslands] = useState(false);
  const [splitProgress, setSplitProgress] = useState<{ index: number; total: number; tag: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [timelapseFps, setTimelapseFps] = useState(4);
  const [timelapseTiming, setTimelapseTiming] = useState<'fps' | 'duration'>('fps');
  const [timelapseDuration, setTimelapseDuration] = useState('20');
  const [selectedFrame, setSelectedFrame] = useState<number | null>(null);
  const [videoBusy, setVideoBusy] = useState(false);
  const [bakeProgress, setBakeProgress] = useState<BakeProgress | null>(null);
  const [sampleLimit, setSampleLimit] = useState(16384);
  const [depthLimit, setDepthLimit] = useState(64);
  const [retryBake, setRetryBake] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  const [report, setReport] = useState<string | null>(null);
  const frames = editor.timelapseFrames;
  const frameIndex = selectedFrame !== null && selectedFrame < frames.length ? selectedFrame : frames.length - 1;

  const downloadTimelapse = async () => {
    setBusy(true);
    setVideoBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const sequence = frames.slice();
      const timing = timelapseTiming === 'duration' ? { duration: Number(timelapseDuration) } : { fps: timelapseFps };
      const { video, duration, fps } = await exportTimelapseVideo(sequence, timing,
        (done) => setReport(`正在导出延时摄影 · ${done}/${sequence.length} 帧`), controller.signal);
      const filename = `${state.projectName.replace(/[\\/:*?"<>|]+/g, '_')}-timelapse.webm`;
      downloadBlob(video, filename);
      setReport(`已导出 ${filename} · ${sequence.length} 张图 · ${Number(duration.toFixed(3))} 秒 · ${fps} 帧/秒`);
    } catch (error) {
      setReport(controller.signal.aborted ? '已取消延时摄影导出' : `导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      abortRef.current = null;
      setBusy(false);
      setVideoBusy(false);
    }
  };
  const [printReport, setPrintReport] = useState<PrintReport | null>(null);
  const snappedBevelPercent = snapBevelPercent(edgeBevelPercent, bakeResolution);
  const { markers, settings } = state;
  const connectivity = settings.connectivity ?? 'faces';
  const exportOrigin = getExportOrigin(markers, settings.originMode);
  const hasVoxels = state.voxelCount > 0;
  const hasExportMarkers = !!markers.origin || markers.empties.length > 0;
  const splitEnabled = hasVoxels && splitIslands && !hasExportMarkers;
  const world = editor.world;
  const islandCount = useMemo(
    () => splitProjectByIslands({
      name: state.projectName,
      settings,
      materials: state.materials,
      hotbar: state.hotbar,
      world,
    }).length,
    [state.voxelCount, state.historyDepth, state.projectName, state.materials, state.hotbar, settings, world],
  );
  const islandRule = connectivity === 'edges' ? '面或棱边连通' : '六面连通';
  const requiresSingleIsland = hasExportMarkers && connectivity !== 'floating';
  const canExportModel = hasVoxels && (!requiresSingleIsland || islandCount === 1);

  // Autosave entries live in localStorage, which this dialog only reads on
  // open; refresh so the list is never a stale snapshot from mount time.
  useEffect(() => {
    editor.refreshAutosaveList();
  }, []);
  const bevelPixels = Math.round((snappedBevelPercent / 100) * bakeResolution);

  const project = (): ProjectData => ({
    name: state.projectName,
    settings: { ...settings, voxelSizeMm: mmPerVoxel },
    materials: state.materials,
    hotbar: state.hotbar,
    world: editor.world,
    markers,
  });

  const download = async (kind: ExportKind) => {
    if (!canExportModel && kind !== 'project') return;
    setBusy(true);
    setReport(null);
    setBakeProgress(null);
    setSplitProgress(null);
    setRetryBake(false);
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const safeName = (state.projectName || 'pixel3d').replace(/[\\/:*?"<>|]+/g, '_');
      const data = project();
      if (kind !== 'project') assertMarkerExportIsland(data);
      if (splitEnabled) {
        const parts = splitProjectByIslands(data);
        if (parts.length === 0) throw new Error('场景里还没有体素，无法拆件导出');
        const exportedNames: string[] = [];
        let totalBytes = 0;
        let totalTriangles = 0;
        let totalSamples = 0;
        let lastBackend: Pick<BakeProgress, 'backend' | 'device' | 'backendReason'> | null = null;
        const startedAt = performance.now();

        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          setSplitProgress({ index: part.index, total: parts.length, tag: part.tag });
          if (kind === 'glb') {
            let baked: ReturnType<typeof bakeRaytracedSurface> | undefined;
            if (part.project.materials.some((mat) => part.project.world.materialCounts.has(mat.id) && materialHasRandomization(mat))) {
              setReport(`自动拆件 (${part.index}/${parts.length})：正在生成随机化表面图集…`);
              baked = bakeRaytracedSurface(part.project, {
                texelsPerFace: 8,
                sampleGrid: 1,
                samplesPerPoint: 1,
                bounces: 1,
                surfaceOnly: true,
              });
            }
            const encodedImages = baked
              ? await encodeBakedImages(baked, textureCompression)
              : undefined;
            const buffer = exportGlb(part.project, part.project.name, { baked, encodedImages });
            const filename = formatSplitFilename(safeName, part.tag, '', 'glb');
            downloadBlob(new Blob([buffer], { type: 'model/gltf-binary' }), filename);
            exportedNames.push(filename);
            totalBytes += buffer.byteLength;
          } else if (kind === 'baked-glb') {
            setReport(`自动拆件 (${part.index}/${parts.length})：正在对孤岛 #${part.tag}（${part.voxelCount.toLocaleString()} 体素）执行光追烘焙…`);
            const controller = new AbortController();
            abortRef.current = controller;
            const result = await exportBakedGlbAsync(part.project, part.project.name, {
              texelsPerFace: bakeResolution, edgeBevel: snappedBevelPercent / 100,
              minSamples: 256, maxSamples: sampleLimit, bounces: depthLimit, backend: bakeBackend, textureCompression,
            }, setBakeProgress, controller.signal);
            const filename = formatSplitFilename(safeName, part.tag, '-baked', 'glb');
            downloadBlob(new Blob([result.buffer], { type: 'model/gltf-binary' }), filename);
            exportedNames.push(filename);
            totalBytes += result.buffer.byteLength;
            totalSamples += result.report.totalSamples;
            lastBackend = result.report;
          } else if (kind === 'stl') {
            const { buffer, stats } = exportStl(part.project, { mmPerVoxel });
            const filename = formatSplitFilename(safeName, part.tag, '', 'stl');
            downloadBlob(new Blob([buffer], { type: 'model/stl' }), filename);
            exportedNames.push(filename);
            totalBytes += buffer.byteLength;
            totalTriangles += stats.triangles;
          } else {
            const text = JSON.stringify(serializeProject(part.project));
            const filename = formatSplitFilename(safeName, part.tag, '', 'pixel3d.json');
            downloadBlob(new Blob([text], { type: 'application/json' }), filename);
            exportedNames.push(filename);
            totalBytes += text.length;
          }
          if (i + 1 < parts.length) {
            await new Promise<void>((resolve) => setTimeout(resolve, 140));
          }
        }
        const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(1);
        const range = parts.length === 1 ? exportedNames[0] : `${exportedNames[0]} … ${exportedNames[exportedNames.length - 1]}`;
        if (kind === 'baked-glb') {
          setReport(
            `已自动拆件并逐件烘焙导出 ${parts.length} 个文件（${range}） · ${bakeResolution} px/体素 · ` +
            `${compressionLabel(textureCompression)} · 共 ${totalSamples.toLocaleString()} 样本 · ` +
            `${elapsedSec} 秒 · 共 ${(totalBytes / 1024).toFixed(1)} KB` +
            (lastBackend ? ` · ${backendLabel(lastBackend)}` : ''),
          );
        } else if (kind === 'stl') {
          setPrintReport(buildPrintReport(data, mmPerVoxel));
          setReport(
            `已自动拆件导出 ${parts.length} 个 STL（${range}） · 共 ${totalTriangles.toLocaleString()} 三角面 · ` +
            `共 ${(totalBytes / 1024).toFixed(1)} KB`,
          );
        } else {
          setReport(`已自动拆件导出 ${parts.length} 个文件（${range}） · 共 ${(totalBytes / 1024).toFixed(1)} KB`);
        }
      } else if (kind === 'glb') {
        let baked: ReturnType<typeof bakeRaytracedSurface> | undefined;
        if (data.materials.some((mat) => data.world.materialCounts.has(mat.id) && materialHasRandomization(mat))) {
          setReport('正在生成随机化表面图集…');
          baked = bakeRaytracedSurface(data, {
            texelsPerFace: 8,
            sampleGrid: 1,
            samplesPerPoint: 1,
            bounces: 1,
            surfaceOnly: true,
          });
        }
        const encodedImages = baked
          ? await encodeBakedImages(baked, textureCompression)
          : undefined;
        const buffer = exportGlb(data, state.projectName, { baked, encodedImages });
        downloadBlob(new Blob([buffer], { type: 'model/gltf-binary' }), `${safeName}.glb`);
        setReport(
          `已导出 ${safeName}.glb · ${(buffer.byteLength / 1024).toFixed(1)} KB` +
          (baked
            ? ` · 随机化图集 ${baked.albedo.width}×${baked.albedo.height} · ${compressionLabel(textureCompression)}`
            : ''),
        );
      } else if (kind === 'baked-glb') {
        setReport('正在准备准确烘焙…');
        const controller = new AbortController();
        abortRef.current = controller;
        const result = await exportBakedGlbAsync(data, state.projectName, {
          texelsPerFace: bakeResolution, edgeBevel: snappedBevelPercent / 100,
          minSamples: 256, maxSamples: sampleLimit, bounces: depthLimit, backend: bakeBackend, textureCompression,
        }, setBakeProgress, controller.signal);
        downloadBlob(new Blob([result.buffer], { type: 'model/gltf-binary' }), `${safeName}-baked.glb`);
        setReport(`已导出 ${safeName}-baked.glb · ${result.width}×${result.height} · ${result.resolution} px/体素 · ` +
          `${result.charts} 个锐边孤岛 · 出血 4px · 四张命名贴图 · ${compressionLabel(textureCompression)} · ${result.report.totalSamples.toLocaleString()} 样本 · ` +
          `${(result.elapsedMs / 1000).toFixed(1)} 秒 · ${(result.buffer.byteLength / 1024).toFixed(1)} KB · ${backendLabel(result.report)}`);
      } else if (kind === 'stl') {
        const print = buildPrintReport(data, mmPerVoxel);
        setPrintReport(print);
        const { buffer, stats } = exportStl(data, { mmPerVoxel });
        downloadBlob(new Blob([buffer], { type: 'model/stl' }), `${safeName}.stl`);
        setReport(
          `已导出 ${safeName}.stl · ${stats.triangles.toLocaleString()} 三角面 · ` +
          `${stats.sizeMm.map((value) => value.toFixed(1)).join(' × ')} mm · ` +
          `${print.shells} 壳体 · ${print.nonManifoldEdges} 非流形边`,
        );
      } else {
        const text = editor.saveProject();
        downloadBlob(new Blob([text], { type: 'application/json' }), `${safeName}.pixel3d.json`);
        setReport(`已导出 ${safeName}.pixel3d.json · ${(text.length / 1024).toFixed(1)} KB`);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') setReport('已取消烘焙，未生成导出文件');
      else {
        setReport(`导出失败：${error instanceof Error ? error.message : String(error)}` +
          (error instanceof BakeExportError && error.report ? ` · ${backendLabel(error.report)}` : ''));
        if (error instanceof BakeExportError && error.code === 'UNCONVERGED') {
          const moreSamples = (error.report?.unconvergedTexels ?? 1) > 0 && sampleLimit < 1048576;
          const moreDepth = (error.report?.pathTruncations ?? 0) > 0 && depthLimit < 256;
          setRetryBake(moreSamples || moreDepth);
          if (moreSamples) setSampleLimit(value => Math.min(1048576, value * 4));
          if (moreDepth) setDepthLimit(value => Math.min(256, value * 2));
          if (!moreSamples && !moreDepth) setReport(`导出失败：${error.message}。已达到计算安全上限，未生成文件；请调整场景后重新烘焙。`);
        }
      }
    } finally {
      abortRef.current = null;
      setSplitProgress(null);
      setBusy(false);
    }
  };

  const openProject = async (file: File) => {
    setBusy(true);
    try {
      editor.loadProjectText(await file.text());
      setReport(`已打开 ${file.name}`);
    } catch (error) {
      setReport(`打开失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
        <header className={onClose ? 'panel-header' : 'menu-export-header'}>
          <div>
            <h2>{onClose ? '导出 / EXPORT' : '工程与导出'}</h2>
            {onClose && <p>GLB 携带 PBR 材质；STL 仅保留外表用于打印；工程 JSON 可再次导入编辑。</p>}
          </div>
          <div className="panel-header-actions">
            <label className="file-button import-button" title="打开 .pixel3d.json 工程">
              打开工程…
              <input
                type="file"
                accept=".json,.pixel3d"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void openProject(file);
                  event.target.value = '';
                }}
              />
            </label>
            {onClose && <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>✕</button>}
          </div>
        </header>

        <div className="export-scroll">
          <div className="export-marker-summary" aria-label="导出标记">
            <span>{markers.origin ? '导出原点' : '默认 GLB 原点'} <code className="mono">{exportOrigin.join(', ')}</code></span>
            <span>空对象 <strong className="mono">{markers.empties.length}</strong></span>
            {requiresSingleIsland && islandCount !== 1 && <span className="export-island-warning" role="status">
              按当前规则，含导出标记的模型必须恰好有一个{islandRule}的体素孤岛；当前 {islandCount} 个。
            </span>}
          </div>
          <div className="export-grid">
          <ExportCard
            title="GLB"
            subtitle="glTF 2.0 / BINARY"
            bullets={['PBR 因子材质', '含顶点 AO', '共面拓扑合并', '保留空对象节点']}
            onClick={() => void download('glb')}
            disabled={busy || !canExportModel}
          />
          <ExportCard
            title="GLB · 光追烘焙"
            subtitle="LIGHTMAP / PBR"
            bullets={['自身发光 + 直接光 + 多次反弹', '基础色 × AO / PBR 含 SSS / 法线', '锐边 UV 孤岛 · 4px 出血', '黑环境 · WebGPU 逐像素光追', '四张命名贴图 · 压缩可选 · 后台进度']}
            onClick={() => void download('baked-glb')}
            disabled={busy || !canExportModel}
          />
          <ExportCard
            title="STL"
            subtitle="BINARY / Z-UP"
            bullets={['毫米单位', '仅暴露面', '切片器直接可用']}
            onClick={() => void download('stl')}
            disabled={busy || !canExportModel}
          />
          <ExportCard
            title="工程 JSON"
            subtitle=".PIXEL3D.JSON"
            bullets={['体素、材质与场景标记', '快捷栏绑定', '可再次打开']}
            onClick={() => void download('project')}
            disabled={busy}
          />
          </div>

          <div className="export-options">
            <section className="export-option-group timelapse-options">
              <h3 className="section-title">延时摄影</h3>
              <div className="autosave-head">
                <button type="button" className={`settings-toggle${state.timelapse.recording ? ' active' : ''}`}
                  aria-label="连续录帧" aria-pressed={state.timelapse.recording}
                  title="每次有效编辑后抓帧" onClick={() => editor.toggleTimelapseRecording()}>
                  {state.timelapse.recording ? '录帧中' : '连续录帧'}
                </button>
                <button type="button" className={`settings-toggle${state.timelapse.next ? ' active' : ''}`}
                  aria-label="仅抓下一帧" aria-pressed={state.timelapse.next}
                  title="仅在下一次有效编辑后抓帧" onClick={() => editor.toggleNextTimelapseFrame()}>
                  {state.timelapse.next ? '等待下一帧' : '下一帧'}
                </button>
              </div>
              <p className="section-note">当前工程有 {state.timelapse.count} 帧。工程 JSON 包含已保存的帧。</p>
              {frames.length > 0 && (
                <>
                  <label className="field inline">
                    <span>轴测 PNG</span>
                    <span className="inline-input">
                      <select aria-label="选择延时摄影帧" value={frameIndex} disabled={busy}
                        onChange={(event) => setSelectedFrame(Number(event.target.value))}>
                        {frames.map(({ caption }, index) => <option value={index} key={index}>{index + 1} · {caption}</option>)}
                      </select>
                      <button type="button" className="small-button" disabled={busy} onClick={() => {
                        void fetch(frames[frameIndex].png)
                          .then((response) => response.blob())
                          .then((png) => downloadBlob(png, frameFileName(frameIndex)))
                          .catch(() => setReport('下载失败：当前 PNG 帧无法读取'));
                      }}>下载 PNG</button>
                    </span>
                  </label>
                  <label className="field inline">
                    <span>时间设置</span>
                    <span className="inline-input">
                      <select aria-label="延时摄影时间设置" value={timelapseTiming} disabled={busy}
                        onChange={(event) => setTimelapseTiming(event.target.value === 'duration' ? 'duration' : 'fps')}>
                        <option value="fps">按帧率</option>
                        <option value="duration">按总时长</option>
                      </select>
                      {timelapseTiming === 'duration' ? (
                        <span className="inline-input">
                          <input aria-label="延时摄影总时长" type="number" min="0.001" step="any" value={timelapseDuration} disabled={busy}
                            onChange={(event) => setTimelapseDuration(event.target.value)} />
                          <code>秒</code>
                        </span>
                      ) : (
                        <select aria-label="延时摄影帧率" value={timelapseFps} disabled={busy}
                          onChange={(event) => setTimelapseFps(Number(event.target.value))}>
                          {[1, 2, 4, 6, 8, 12, 24].map((fps) => <option key={fps} value={fps}>{fps} 帧/秒</option>)}
                        </select>
                      )}
                      <button type="button" className="small-button" disabled={busy}
                        onClick={() => void downloadTimelapse()}>导出 WebM</button>
                      {videoBusy && <button type="button" className="small-button"
                        onClick={() => abortRef.current?.abort()}>取消导出</button>}
                    </span>
                  </label>
                  {timelapseTiming === 'duration' && <p className="section-note">按 24 fps 分配展示帧，每张图至少显示一帧。</p>}
                </>
              )}
            </section>
            <section className="export-option-group">
              <h3 className="section-title">光追烘焙设置</h3>
              <p className="section-note">逐像素误差目标：2.576 × 标准误差 ≤ 0.002 + 3% × 线性光照。至少 256 样本；未达标会停止导出，可提高上限重试。</p>
              <label className="field inline">
                <span>计算设备</span>
                <span className="inline-input">
                  <select value={bakeBackend} disabled={busy} aria-label="烘焙计算设备"
                    onChange={event => setBakeBackend(event.target.value as NonNullable<BakeOptions['backend']>)}>
                    <option value="auto">自动 · 优先硬件 GPU</option>
                    <option value="webgpu">仅 WebGPU</option>
                    <option value="cpu">CPU · 参考积分</option>
                  </select>
                </span>
              </label>
              <p className="section-note">自动模式在硬件 WebGPU 不可用时使用 CPU，并显示原因。两种设备采用相同误差目标；UV、表面贴图和 PNG 编码仍由 CPU 完成。</p>
              <label className="field inline">
                <span>烘焙分辨率</span>
                <span className="inline-input">
                  <select
                    value={bakeResolution}
                    disabled={busy}
                    onChange={(event) => {
                      const resolution = Number(event.target.value);
                      setBakeResolution(resolution);
                      setEdgeBevelPercent((current) => snapBevelPercent(current, resolution));
                    }}
                    aria-label="光追烘焙分辨率"
                  >
                    <option value={4}>4 px/体素</option>
                    <option value={8}>8 px/体素</option>
                    <option value={16}>16 px/体素</option>
                    <option value={32}>32 px/体素</option>
                  </select>
                  <code>每面像素</code>
                </span>
              </label>
              <label className="field inline">
                <span>锐边倒角</span>
                <span className="inline-input bevel-input">
                  <input
                    type="range"
                    min={0}
                    max={25}
                    step={100 / bakeResolution}
                    value={snappedBevelPercent}
                    disabled={busy}
                    onChange={(event) => setEdgeBevelPercent(snapBevelPercent(Number(event.target.value), bakeResolution))}
                    aria-label="锐边倒角比例"
                    title="只烘焙法线，不改变体素几何；比例按烘焙分辨率吸附"
                  />
                  <code>
                    {snappedBevelPercent === 0
                      ? '关闭'
                      : `${formatPercent(snappedBevelPercent)}% · ${bevelPixels} px`}
                  </code>
                </span>
              </label>
              <label className="field inline">
                <span>贴图压缩</span>
                <span className="inline-input">
                  <select
                    value={textureCompression}
                    disabled={busy}
                    onChange={(event) => setTextureCompression(event.target.value as TextureCompression)}
                    aria-label="贴图压缩"
                  >
                    {TEXTURE_COMPRESSION_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <code>{textureCompression === 'lossless' ? '四图无损' : '颜色图有损'}</code>
                </span>
              </label>
              <p className="section-note">压缩适用于光追烘焙和普通 GLB 的随机化图集。JPEG 仅压缩基础色与自发光，可能损失颜色细节；PBR（含 SSS）和法线始终无损。精确保留烘焙像素请选择 PNG。</p>
              <label className="field inline">
                <span>自动拆件</span>
                <span className="inline-input">
                  <button
                    type="button"
                    className={`settings-toggle${splitEnabled ? ' active' : ''}`}
                    aria-pressed={splitEnabled}
                    disabled={busy || !hasVoxels || hasExportMarkers}
                    onClick={() => setSplitIslands((value) => !value)}
                  >
                    {splitEnabled ? '按孤岛自动拆件' : '整体导出'}
                  </button>
                  <code>{islandCount > 0 ? `当前 ${islandCount} 个孤岛` : '没有体素'}</code>
                </span>
              </label>
              <p className="section-note">{hasExportMarkers
                ? connectivity === 'floating'
                  ? '允许悬空：含导出标记的模型可以整体导出多个孤岛。'
                  : `含导出标记的模型仅支持单孤岛整体导出（${islandRule}）。`
                : `${connectivity === 'floating' ? '允许悬空；' : ''}选择自动拆件时，按${islandRule}的体素孤岛分别导出（-01、-02…）。`}</p>
            </section>

            <section className="export-option-group">
              <h3 className="section-title">自动保存</h3>
              <div className="autosave-head">
                <button
                  type="button"
                  className={`settings-toggle${state.autosave.enabled ? ' active' : ''}`}
                  aria-pressed={state.autosave.enabled}
                  onClick={() => editor.toggleAutosave()}
                >
                  {state.autosave.enabled ? '每 5 分钟自动保存' : '自动保存已关闭'}
                </button>
                <button
                  type="button"
                  className="small-button"
                  disabled={busy}
                  onClick={() => editor.saveSnapshotNow()}
                >
                  立即保存快照
                </button>
              </div>
              <p className="section-note">
                只保留同一工程最新的 {AUTOSAVE_SLOTS} 份快照，存在浏览器本地；
                换设备或清空浏览器数据会丢失。
                延时摄影帧请使用工程 JSON 保存。
                {state.autosave.lastSavedAt ? ` 最近一次：${formatAutosaveTime(state.autosave.lastSavedAt)}。` : ''}
                {state.autosave.error ? ` ${state.autosave.error}` : ''}
              </p>
              <ul className="autosave-list">
                {state.autosave.entries.length === 0 && (
                  <li className="autosave-empty">还没有自动保存。建造后每 5 分钟会自动生成一份。</li>
                )}
                {state.autosave.entries.map((entry) => {
                  const current = entry.projectName === state.projectName;
                  return (
                    <li key={entry.id} className={`autosave-row${current ? ' current' : ''}`}>
                      <span className="autosave-meta">
                        <strong>{entry.projectName}</strong>
                        <code className="mono">
                          {formatAutosaveTime(entry.savedAt)} · {entry.voxelCount.toLocaleString()} 体素
                          {' · '}{(entry.bytes / 1024).toFixed(0)} KB
                        </code>
                      </span>
                      <span className="autosave-actions">
                        <button
                          type="button"
                          className="small-button"
                          onClick={() => editor.restoreAutosave(entry.id)}
                        >
                          恢复
                        </button>
                        <button
                          type="button"
                          className="small-button danger"
                          onClick={() => editor.removeAutosave(entry.id)}
                        >
                          删除
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="export-option-group">
              <h3 className="section-title">3D 打印设置</h3>
              <label className="field inline">
                <span>打印比例</span>
                <span className="inline-input">
                  <input
                    type="number"
                    min={0.1}
                    max={100}
                    step={0.1}
                    value={mmInput ?? mmPerVoxel}
                    disabled={busy}
                    onChange={(event) => {
                      const input = event.target.value;
                      setMmInput(input);
                      if (input !== '') editor.setVoxelSizeMm(clampNumber(Number(input), 0.1, 100));
                    }}
                    onBlur={() => setMmInput(null)}
                  />
                  <code>mm / 体素</code>
                </span>
              </label>
            </section>
          </div>

        {busy && bakeProgress && (
          <div className="bake-progress" role="status" aria-live="polite">
            <label htmlFor="bake-progress">
              {splitProgress ? `拆件 ${splitProgress.index}/${splitProgress.total} (#${splitProgress.tag}) · ` : ''}
              {({ prepare: '准备场景', uv: '锐边 UV 展开', integrate: '光照积分', padding: '孤岛出血', encode: '无损编码 / GLB 组装', complete: '完成' })[bakeProgress.phase]}
            </label>
            <div className="bake-backend">{backendLabel(bakeProgress)}</div>
            <progress id="bake-progress" aria-label="烘焙进度" max={Math.max(1, bakeProgress.total)} value={bakeProgress.completed} />
            <div className="mono">{bakeProgress.completed.toLocaleString()} / {bakeProgress.total.toLocaleString()} texel · 已收敛 {bakeProgress.converged.toLocaleString()} · {bakeProgress.samples.toLocaleString()} 样本 · {(bakeProgress.elapsedMs / 1000).toFixed(1)}s</div>
            <button type="button" className="small-button" onClick={() => abortRef.current?.abort()}>取消烘焙</button>
          </div>
        )}
        {!busy && hasVoxels && retryBake && <button type="button" className="small-button" onClick={() => void download('baked-glb')}>增加采样重试（上限 {sampleLimit.toLocaleString()} spp / {depthLimit} 次路径深度）</button>}
        <div className="export-report mono">{report ?? '> 等待导出指令'}</div>
        {printReport && printReport.issues.length > 0 && (
          <ul className="print-issues">
            {printReport.issues.map((issue) => (
              <li key={issue.kind}>{issue.message}</li>
            ))}
          </ul>
        )}
        </div>

        <footer className="panel-footer">
          <span className="footer-note">工程文件可恢复场景、材质、快捷栏与延时摄影。</span>
          <button type="button" className="small-button" disabled={busy} onClick={() => editor.loadDemo()}>
            载入演示场景
          </button>
          <button type="button" className="small-button" disabled={busy} onClick={() => editor.newProject()}>
            清空新建
          </button>
        </footer>
    </>
  );
}

function ExportCard({
  title,
  subtitle,
  bullets,
  onClick,
  disabled,
}: {
  title: string;
  subtitle: string;
  bullets: string[];
  onClick(): void;
  disabled: boolean;
}) {
  return (
    <button type="button" className="export-card" onClick={onClick} disabled={disabled}>
      <span className="export-title">{title}</span>
      <span className="export-subtitle">{subtitle}</span>
      <ul>
        {bullets.map((bullet) => <li key={bullet}>{bullet}</li>)}
      </ul>
      <span className="export-cta">下载</span>
    </button>
  );
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function snapBevelPercent(value: number, resolution: number): number {
  const step = 100 / resolution;
  const maxSteps = Math.floor(resolution * 0.25);
  const steps = Math.max(0, Math.min(maxSteps, Math.round(value / step)));
  return steps * step;
}

function formatPercent(value: number): string {
  return String(Number(value.toFixed(2)));
}

function compressionLabel(compression: TextureCompression): string {
  return TEXTURE_COMPRESSION_OPTIONS.find((option) => option.value === compression)?.label ?? compression;
}

function backendLabel(info: Pick<BakeProgress, 'backend' | 'device' | 'backendReason'>): string {
  if (!info.backend) return '正在检测计算设备…';
  const device = info.backend === 'webgpu' ? `GPU / WebGPU${info.device ? ` · ${info.device}` : ''}` : 'CPU / 参考积分';
  return info.backendReason ? `${device} · ${info.backendReason}` : device;
}
