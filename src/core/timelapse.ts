export interface TimelapseFrame {
  caption: string;
  png: string;
}

export const TIMELAPSE_WIDTH = 1280;
export const TIMELAPSE_HEIGHT = 720;
export const TIMELAPSE_VIDEO_FPS = 24;
export const PNG_DATA_PREFIX = 'data:image/png;base64,';

export function planTimelapseDuration(imageCount: number, seconds: number) {
  if (!Number.isSafeInteger(imageCount) || imageCount < 1) throw new Error('当前工程没有延时摄影帧');
  const fps = TIMELAPSE_VIDEO_FPS;
  const totalFrames = Math.round(seconds * fps);
  if (seconds <= 0 || !Number.isSafeInteger(totalFrames)) throw new Error('视频总时长需要为有效的正数');
  if (totalFrames < imageCount) {
    const minimum = Math.ceil(imageCount / fps * 1000) / 1000;
    throw new Error(`保留全部 ${imageCount} 张图至少需要 ${minimum} 秒`);
  }
  const perImage = Math.floor(totalFrames / imageCount);
  const remainder = totalFrames % imageCount;
  let extra = 0;
  const frameCounts = Array.from({ length: imageCount }, () => {
    extra += remainder;
    if (extra < imageCount) return perImage;
    extra -= imageCount;
    return perImage + 1;
  });
  return { fps, totalFrames, frameCounts, duration: totalFrames / fps };
}

export function readTimelapse(input: unknown): TimelapseFrame[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new Error('延时摄影帧列表无效');
  return input.map((frame, index) => {
    if (typeof frame?.caption !== 'string' || frame.caption.length > 280 ||
        typeof frame?.png !== 'string' || !frame.png.startsWith(PNG_DATA_PREFIX + 'iVBORw0KGgo')) {
      throw new Error(`延时摄影第 ${index + 1} 帧无效`);
    }
    return { caption: frame.caption, png: frame.png };
  });
}

export function frameFileName(index: number): string {
  return `frame_${String(index + 1).padStart(6, '0')}.png`;
}
