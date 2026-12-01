import { describe, expect, it } from 'vitest';
import { nestOnRoll, rollLengthMeters, type NestPiece } from '@tokusya/shared';

const piece = (id: string, w: number, h: number, allowRotate = true): NestPiece => ({
  id,
  label: id,
  widthMm: w,
  heightMm: h,
  allowRotate,
});

describe('卷材排版', () => {
  it('单片：贴着左边距放置，卷长 = 片高 + 边距 + 卷尾', () => {
    const r = nestOnRoll([piece('门', 900, 600)], { rollWidthMm: 1520, marginMm: 15, tailMm: 30, gapMm: 20 });
    expect(r.pieces).toHaveLength(1);
    const p = r.pieces[0];
    expect(p.x).toBe(15);
    expect(p.y).toBe(15);
    expect(p.rotated).toBe(false);
    expect(r.rollLengthMm).toBe(15 + 600 + 30);
    expect(rollLengthMeters(r)).toBeCloseTo(0.645, 3);
  });

  it('两片并排：间隙 20mm，同一行 y 相同', () => {
    const r = nestOnRoll([piece('A', 700, 600), piece('B', 700, 600)], {
      rollWidthMm: 1520,
      marginMm: 15,
      gapMm: 20,
      tailMm: 0,
    });
    expect(r.pieces).toHaveLength(2);
    const [a, b] = r.pieces;
    expect(a.y).toBe(b.y);
    expect(b.x).toBe(a.x + a.width + 20);
    expect(r.rollLengthMm).toBe(15 + 600);
  });

  it('一行放不下就换行，行高取该行最高者', () => {
    const r = nestOnRoll([piece('大', 900, 700), piece('中', 600, 500), piece('小', 600, 400)], {
      rollWidthMm: 1520,
      marginMm: 15,
      gapMm: 20,
      tailMm: 0,
    });
    const byLabel = Object.fromEntries(r.pieces.map((p) => [p.label, p]));
    // 可用宽度 1490：900 + 20 + 600 = 1520 放不下，「中」换行；「小」与「中」同行
    expect(byLabel['大'].y).toBe(15);
    expect(byLabel['中'].y).toBe(15 + 700 + 20);
    expect(byLabel['小'].y).toBe(15 + 700 + 20);
    expect(byLabel['小'].x).toBe(byLabel['中'].x + 600 + 20);
  });

  it('比卷宽还宽的片：允许旋转时转 90°', () => {
    const r = nestOnRoll([piece('长条', 2000, 600)], { rollWidthMm: 1520, marginMm: 15, gapMm: 20 });
    const p = r.pieces[0];
    expect(p.rotated).toBe(true);
    expect(p.width).toBe(600);
    expect(p.height).toBe(2000);
    expect(r.warnings).toHaveLength(0);
  });

  it('不允许旋转且超宽的片：保留原尺寸并给出警告', () => {
    const r = nestOnRoll([piece('带方向', 2000, 600, false)], { rollWidthMm: 1520, marginMm: 15 });
    const p = r.pieces[0];
    expect(p.rotated).toBe(false);
    expect(p.width).toBe(2000);
    expect(r.warnings.join()).toContain('超过可用卷宽');
  });

  it('按高度降序落版，先放大件', () => {
    const r = nestOnRoll([piece('矮', 400, 200), piece('高', 400, 900)], {
      rollWidthMm: 1520,
      marginMm: 15,
      gapMm: 20,
    });
    expect(r.pieces[0].label).toBe('高');
    expect(r.pieces[1].label).toBe('矮');
  });

  it('利用率 = 板件面积 / 卷材面积', () => {
    const r = nestOnRoll([piece('门', 980, 710)], {
      rollWidthMm: 1520,
      marginMm: 15,
      gapMm: 20,
      tailMm: 0,
    });
    const used = 980 * 710;
    const roll = 1520 * (15 + 710);
    expect(r.utilization).toBeCloseTo(used / roll, 4);
  });

  it('空输入返回零长度，不崩', () => {
    const r = nestOnRoll([], { rollWidthMm: 1520 });
    expect(r.pieces).toHaveLength(0);
    expect(r.rollLengthMm).toBe(0);
    expect(r.utilization).toBe(0);
  });
});
