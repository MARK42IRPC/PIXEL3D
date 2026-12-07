import { describe, expect, it } from 'vitest';
import { planTimelapseDuration } from '../src/core/timelapse';

describe('timelapse target duration', () => {
  it('distributes the whole frame budget as evenly as possible', () => {
    expect(planTimelapseDuration(5, 1)).toEqual({
      fps: 24, totalFrames: 24, frameCounts: [4, 5, 5, 5, 5], duration: 1,
    });
    const plan = planTimelapseDuration(37, 30);
    expect(plan.frameCounts).toHaveLength(37);
    expect(plan.frameCounts.reduce((sum, count) => sum + count, 0)).toBe(720);
    expect(Math.max(...plan.frameCounts) - Math.min(...plan.frameCounts)).toBe(1);
  });

  it('rounds to the nearest video frame and keeps one still for each input', () => {
    expect(planTimelapseDuration(24, 0.999).frameCounts).toEqual(new Array(24).fill(1));
    expect(planTimelapseDuration(1, 1.01).frameCounts).toEqual([24]);
    expect(() => planTimelapseDuration(25, 1)).toThrow('保留全部 25 张图至少需要 1.042 秒');
  });

  it('rejects an empty sequence or invalid duration', () => {
    expect(() => planTimelapseDuration(0, 1)).toThrow('当前工程没有延时摄影帧');
    for (const duration of [0, -2, NaN, Infinity]) {
      expect(() => planTimelapseDuration(1, duration)).toThrow('视频总时长需要为有效的正数');
    }
  });
});
