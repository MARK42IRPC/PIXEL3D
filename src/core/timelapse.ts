export interface TimelapseFrame {
  caption: string;
  png: string;
}

export const TIMELAPSE_WIDTH = 1280;
export const TIMELAPSE_HEIGHT = 720;
export const PNG_DATA_PREFIX = 'data:image/png;base64,';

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
