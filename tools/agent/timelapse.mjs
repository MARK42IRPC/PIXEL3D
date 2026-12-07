import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite, writeBase64Png } from './workspace.mjs';

function durationSequence(directory, frameFileName, timing) {
  const { fps, totalFrames, frameCounts } = timing;
  const manifest = path.join(directory, 'sequence.ffconcat');
  let tick = 0;
  const lines = frameCounts.flatMap((count, index) => {
    // Round cumulative positions so the concat demuxer's microsecond time
    // base cannot accumulate rounding error across a long sequence.
    const start = Math.round(tick / fps * 1_000_000);
    tick += count;
    const end = Math.round(tick / fps * 1_000_000);
    return [`file '${frameFileName(index)}'`, `option framerate ${fps}`, `duration ${((end - start) / 1_000_000).toFixed(6)}`];
  });
  // The final repeated entry gives the FPS filter the end timestamp.
  lines.push(`file '${frameFileName(frameCounts.length - 1)}'`, `option framerate ${fps}`);
  writeFileSync(manifest, ['ffconcat version 1.0', ...lines, ''].join('\n'));
  return ['-f', 'concat', '-safe', '0', '-i', manifest, '-vf', `fps=${fps}`, '-frames:v', String(totalFrames)];
}

export function encodeTimelapse({ frames, target, frameDir, frameFileName, fps, hold, durationPlan }) {
  if (!frames?.length) throw new Error('当前工程没有延时摄影帧');
  if (path.extname(target).toLowerCase() !== '.mp4') throw new Error('延时摄影 --out 需要 .mp4 文件路径');
  if (existsSync(target)) throw new Error(`视频已存在，请另选输出位置：${target}`);
  if (frameDir && existsSync(frameDir) && readdirSync(frameDir).length) throw new Error('--frames 需要空目录或新目录');
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'pixel3d-timelapse-'));
  try {
    for (const [index, frame] of frames.entries()) {
      writeBase64Png(path.join(temporary, frameFileName(index)), frame.png);
    }
    const video = path.join(temporary, 'timelapse.mp4');
    const input = durationPlan ? durationSequence(temporary, frameFileName, durationPlan) : [
      '-framerate', String(fps), '-start_number', '1',
      '-i', path.join(temporary, 'frame_%06d.png'),
      '-vf', `fps=24,tpad=stop_mode=clone:stop_duration=${hold}`,
    ];
    const command = spawnSync(process.env.PIXEL3D_FFMPEG || 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', ...input,
      '-an', '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', video,
    ], { encoding: 'utf8', windowsHide: true });
    if (command.error?.code === 'ENOENT') throw new Error('找不到 FFmpeg，请安装后加入 PATH，或设置 PIXEL3D_FFMPEG');
    if (command.error || command.status !== 0) throw new Error(`FFmpeg 编码失败：${command.error?.message ?? command.stderr?.trim()}`);
    const bytes = readFileSync(video);
    if (!bytes.length) throw new Error('FFmpeg 未生成视频内容');
    if (frameDir) {
      mkdirSync(frameDir, { recursive: true });
      for (const [index, frame] of frames.entries()) writeBase64Png(path.join(frameDir, frameFileName(index)), frame.png);
    }
    atomicWrite(target, bytes);
    return bytes.length;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
