import { describe, expect, it } from 'vitest';
import { ANCHOR_LIMIT, anchorZone, clampAnchorCoord, describeAnchor, isValidAnchor, sortAnchored } from './commentAnchor';

describe('批注锚点换算', () => {
  it('坐标夹紧到 ±0.55 并保留三位小数', () => {
    expect(clampAnchorCoord(0.9123)).toBe(ANCHOR_LIMIT);
    expect(clampAnchorCoord(-2)).toBe(-ANCHOR_LIMIT);
    expect(clampAnchorCoord(0.1234)).toBe(0.123);
    expect(clampAnchorCoord(Number.NaN)).toBe(0);
  });

  it('侧面的 u 轴沿车长：u>0 判前、u<0 判后', () => {
    expect(anchorZone({ surface: 'left', u: 0.3, v: 0 })).toBe('前中');
    expect(anchorZone({ surface: 'right', u: -0.3, v: 0 })).toBe('后中');
    expect(anchorZone({ surface: 'left', u: 0, v: 0 })).toBe('中中');
  });

  it('非侧面不套前/后，只给上下中（u 是横向，不是车长）', () => {
    expect(anchorZone({ surface: 'hood', u: 0.4, v: 0.4 })).toBe('上');
    expect(anchorZone({ surface: 'front', u: -0.4, v: -0.4 })).toBe('下');
    expect(anchorZone({ surface: 'roof', u: 0, v: 0.1 })).toBe('中');
  });

  it('阈值边界：±0.15 以内算中', () => {
    expect(anchorZone({ surface: 'left', u: 0.15, v: 0.15 })).toBe('中中');
    expect(anchorZone({ surface: 'left', u: 0.151, v: 0.151 })).toBe('前上');
  });

  it('位置描述带面名与数值，方便店家核对', () => {
    expect(describeAnchor({ surface: 'left', u: 0.312, v: -0.204 }, '左侧身')).toBe('左侧身 · 前下（u 0.312 / v -0.204）');
  });

  it('非法锚点被拒：缺面、未知面、越界、NaN', () => {
    expect(isValidAnchor({ surface: 'left', u: 0.1, v: 0.1 })).toBe(true);
    expect(isValidAnchor({ surface: 'left', u: 0.7, v: 0 })).toBe(false);
    expect(isValidAnchor({ surface: 'spoiler', u: 0, v: 0 })).toBe(false);
    expect(isValidAnchor({ u: 0, v: 0 })).toBe(false);
    expect(isValidAnchor({ surface: 'left', u: Number.NaN, v: 0 })).toBe(false);
    expect(isValidAnchor(null)).toBe(false);
    expect(isValidAnchor('left')).toBe(false);
  });

  it('同面批注按 v 从上到下排序，无锚点的按时间垫底', () => {
    const items = [
      { id: 'a', createdAt: '2026-01-01T00:00:00Z', anchor: { surface: 'left' as const, u: 0, v: -0.3 } },
      { id: 'b', createdAt: '2026-01-01T01:00:00Z', anchor: { surface: 'left' as const, u: 0.2, v: 0.3 } },
      { id: 'c', createdAt: '2026-01-01T02:00:00Z' },
      { id: 'd', createdAt: '2026-01-01T03:00:00Z', anchor: { surface: 'hood' as const, u: 0, v: 0 } },
    ];
    const ids = sortAnchored(items).map((i) => i.id);
    // 有锚点在前：hood(d) → left 从上到下(b 0.3, a -0.3) → 无锚点(c) 垫底
    expect(ids).toEqual(['d', 'b', 'a', 'c']);
  });
});
