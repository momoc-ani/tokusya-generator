import { describe, expect, it } from 'vitest';
import { cmykInkStats, DEFAULT_INK_LIMIT_PCT, jpegComponentCount } from './cmyk';

/** 造一个最小 JPEG：SOI + APP14(Adobe) + DQT + SOF0 */
function fakeJpeg(components: number, dqtPayload: number[] = []): Uint8Array {
  const bytes: number[] = [0xff, 0xd8];
  // APP14 Adobe：长度 14 = 2 + 12 字节载荷（Adobe 5 + 版本 2 + flags 4 + transform 1）
  bytes.push(
    0xff, 0xee, 0x00, 0x0e,
    0x41, 0x64, 0x6f, 0x62, 0x65, // 'Adobe'
    0x00, 0x64, // version
    0x00, 0x00, // flags0
    0x00, 0x00, // flags1
    0x00, // transform
  );
  // DQT：长度 = 2 + 载荷
  bytes.push(0xff, 0xdb, ((dqtPayload.length + 2) >> 8) & 0xff, (dqtPayload.length + 2) & 0xff, ...dqtPayload);
  // SOF0
  bytes.push(0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x02, 0x00, components);
  return new Uint8Array(bytes);
}

describe('CMYK 墨量统计', () => {
  it('峰值取单像素四色之和换算的百分比', () => {
    // 纯白 = 0 墨；纯黑 = 4×255 = 400%
    const stats = cmykInkStats(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 255]));
    expect(stats.pixels).toBe(2);
    expect(stats.maxPct).toBe(100);
    expect(stats.avgPct).toBe(50);
  });

  it('超限像素按限值统计（默认 300%）', () => {
    // 100% 墨 + 400% 墨（四色全满）+ 200% 墨，限值 300%
    const stats = cmykInkStats(new Uint8Array([255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0]));
    expect(stats.pixels).toBe(3);
    expect(stats.maxPct).toBe(400);
    expect(stats.avgPct).toBe(233.3);
    expect(stats.limitPct).toBe(DEFAULT_INK_LIMIT_PCT);
    expect(stats.overLimitPixels).toBe(1);
    expect(stats.overLimitRatio).toBeCloseTo(1 / 3, 6);
  });

  it('限值可自定义：把 400% 也算作超限', () => {
    const stats = cmykInkStats(new Uint8Array([255, 255, 255, 255]), 350);
    expect(stats.overLimitPixels).toBe(1);
    expect(stats.overLimitRatio).toBe(1);
  });

  it('空数据与长度不足 4 的残字节都不崩', () => {
    const empty = cmykInkStats(new Uint8Array([]));
    expect(empty.pixels).toBe(0);
    expect(empty.maxPct).toBe(0);
    expect(empty.overLimitRatio).toBe(0);

    const ragged = cmykInkStats(new Uint8Array([10, 20, 30, 40, 50]));
    expect(ragged.pixels).toBe(1);
    expect(ragged.maxPct).toBe(Math.round(((10 + 20 + 30 + 40) / 255) * 1000) / 10);
  });
});

describe('JPEG 分量数解析', () => {
  it('SOF0 里的分量数就是色彩通道数', () => {
    expect(jpegComponentCount(fakeJpeg(4))).toBe(4);
    expect(jpegComponentCount(fakeJpeg(3))).toBe(3);
  });

  it('量化表里出现 FF C0 字节对也不会被误判成 SOF', () => {
    // DQT 载荷里塞入 FF C0 —— 直接扫字节会把它当成 SOF
    const jpeg = fakeJpeg(4, [0xff, 0xc0, 0x11, 0x22, 0x33]);
    expect(jpegComponentCount(jpeg)).toBe(4);
  });

  it('没有 SOF 时返回 0', () => {
    expect(jpegComponentCount(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBe(0);
  });
});
