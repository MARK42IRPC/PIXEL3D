import { TIMELAPSE_HEIGHT, TIMELAPSE_WIDTH, type TimelapseFrame } from '../timelapse';

/** Encodes the saved images in order at explicit, evenly spaced timestamps. */
export async function exportTimelapseVideo(
  frames: readonly TimelapseFrame[],
  fps: number,
  onProgress: (done: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  if (frames.length === 0) throw new Error('当前工程没有延时摄影帧');
  if (!Number.isInteger(fps) || fps < 1 || fps > 24) throw new Error('视频速度需要 1–24 帧/秒');
  const { BufferTarget, CanvasSource, Output, Quality, WebMOutputFormat, getFirstEncodableVideoCodec } = await import('mediabunny');
  const quality = new Quality({ bitrate: 4_000_000 });
  const codec = await getFirstEncodableVideoCodec(['vp9', 'vp8'], {
    width: TIMELAPSE_WIDTH, height: TIMELAPSE_HEIGHT, frameRate: fps, quality,
  });
  if (!codec) throw new Error('浏览器不支持 WebM 编码，请使用 Edge、Chrome 或命令行导出 MP4');
  signal.throwIfAborted();

  const canvas = document.createElement('canvas');
  canvas.width = TIMELAPSE_WIDTH;
  canvas.height = TIMELAPSE_HEIGHT;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('无法创建延时摄影视频画布');
  const target = new BufferTarget();
  const output = new Output({ format: new WebMOutputFormat(), target });
  const source = new CanvasSource(canvas, { codec, quality });
  output.addVideoTrack(source, { frameRate: fps });
  try {
    await output.start();
    const image = new Image();
    for (let index = 0; index < frames.length; index++) {
      signal.throwIfAborted();
      image.src = frames[index].png;
      await image.decode();
      signal.throwIfAborted();
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      await source.add(index / fps, 1 / fps);
      onProgress(index + 1);
    }
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    if (!target.buffer?.byteLength) throw new Error('视频编码没有生成内容');
    return new Blob([target.buffer], { type: 'video/webm' });
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  }
}
