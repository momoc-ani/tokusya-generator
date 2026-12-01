import { describe, expect, it } from 'vitest';
import { anchorFromHit, type AnchorFrame } from './anchorMath';

/** 车身两侧与车头：origin 为面中心，right/up 张成面内平面，width/height 为该面真实尺寸 */
const FRAMES: AnchorFrame[] = [
  {
    surface: 'left',
    origin: [0, 0.9, 0],
    right: [0, 0, -1],
    up: [0, 1, 0],
    normal: [-1, 0, 0],
    width: 4.4,
    height: 1.4,
  },
  {
    surface: 'right',
    origin: [0, 0.9, 0],
    right: [0, 0, 1],
    up: [0, 1, 0],
    normal: [1, 0, 0],
    width: 4.4,
    height: 1.4,
  },
  {
    surface: 'front',
    origin: [0, 0.7, -2.2],
    right: [1, 0, 0],
    up: [0, 1, 0],
    normal: [0, 0, -1],
    width: 1.9,
    height: 1.0,
  },
];

describe('点击位置 → 面内锚点', () => {
  it('点左侧面前部：u=0.5（车头方向）v=0.5（偏上）', () => {
    // 左侧面 right = -Z，所以车头（-Z）方向是 u 正方向
    const hit = anchorFromHit([-1, 1.25, -1.1], [-1, 0, 0], FRAMES);
    expect(hit).not.toBeNull();
    expect(hit!.surface).toBe('left');
    expect(hit!.u).toBeCloseTo(0.25, 2);
    expect(hit!.v).toBeCloseTo(0.25, 2);
  });

  it('点右侧面对称位置，换到 right 且 u 取反', () => {
    const hit = anchorFromHit([1, 1.25, -1.1], [1, 0, 0], FRAMES);
    expect(hit!.surface).toBe('right');
    expect(hit!.u).toBeCloseTo(-0.25, 2);
  });

  it('面中心命中：u、v 都接近 0', () => {
    const hit = anchorFromHit([-1, 0.9, 0], [-1, 0, 0], FRAMES);
    expect(hit!.u).toBeCloseTo(0, 3);
    expect(hit!.v).toBeCloseTo(0, 3);
  });

  it('法线朝上（车顶）不匹配任何侧面/车头面帧，返回 null', () => {
    expect(anchorFromHit([0, 1.8, 0], [0, 1, 0], FRAMES)).toBeNull();
  });

  it('命中点落在面框之外（超过 0.62）也返回 null，避免把批注贴到车外', () => {
    expect(anchorFromHit([-1, 0.9, -3.4], [-1, 0, 0], FRAMES)).toBeNull();
  });

  it('两个面都勉强匹配时取法线更贴合的那个（前脸 vs 侧面夹角）', () => {
    // 命中点在前脸边缘、法线偏 -Z 且带一点 -X
    const hit = anchorFromHit([-0.5, 0.8, -2.2], [-0.4, 0, -0.92], FRAMES);
    expect(hit!.surface).toBe('front');
  });

  it('输出夹紧到 ±0.55：贴边点的 u 不会超出打印画幅', () => {
    const hit = anchorFromHit([-1, 0.9, -2.7], [-1, 0, 0], FRAMES);
    expect(hit!.u).toBe(0.55);
  });
});
