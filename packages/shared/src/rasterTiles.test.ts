import { describe, expect, it } from 'vitest';
import { pagePixels, planTiles, sliceSvg } from './rasterTiles';

describe('栅格化瓦片规划', () => {
  it('150dpi 下 A0 页面 ≈ 7022×4967px', () => {
    expect(pagePixels(1189, 841, 150)).toEqual({ pxW: 7022, pxH: 4967 });
  });

  it('超过单块上限就切 2×2，且每块不超 4000px', () => {
    const { tiles, pxW, pxH } = planTiles(1189, 841, 150, 4000);
    expect(pxW).toBe(7022);
    expect(pxH).toBe(4967);
    expect(tiles).toHaveLength(4);
    expect(Math.max(...tiles.map((t) => t.pxW))).toBeLessThanOrEqual(4000);
    expect(Math.max(...tiles.map((t) => t.pxH))).toBeLessThanOrEqual(4000);
  });

  it('瓦片像素拼起来刚好铺满整页，无缝隙无重叠', () => {
    const { tiles, pxW, pxH } = planTiles(1189, 841, 150, 4000);
    const area = tiles.reduce((sum, t) => sum + t.pxW * t.pxH, 0);
    expect(area).toBe(pxW * pxH);
    const rights = new Set(tiles.map((t) => t.left + t.pxW));
    const bottoms = new Set(tiles.map((t) => t.top + t.pxH));
    expect(rights.has(pxW)).toBe(true);
    expect(bottoms.has(pxH)).toBe(true);
  });

  it('毫米坐标与像素偏移一致：第 1 块从 1/2 页宽开始', () => {
    const { tiles } = planTiles(1189, 841, 150, 4000);
    const second = tiles.find((t) => t.left > 0 && t.top === 0)!;
    expect(second.x).toBeCloseTo(1189 / 2, 3);
    expect(second.left).toBe(3511);
  });

  it('页面小时不切块', () => {
    const { tiles } = planTiles(297, 210, 150, 4000);
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toMatchObject({ x: 0, y: 0, left: 0, top: 0 });
  });

  it('sliceSvg 只换 viewBox 与像素尺寸，内容与命名空间保留', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="420mm" height="297mm" viewBox="0 0 420 297"><rect width="420" height="297" fill="#fff"/></svg>';
    const { tiles } = planTiles(420, 297, 150, 4000);
    const out = sliceSvg(svg, tiles[0]);
    expect(out).toContain('viewBox="0 0 420 297"');
    expect(out).toContain('width="2480px"');
    expect(out).toContain('height="1754px"');
    expect(out).toContain('xmlns:xlink');
    expect(out).toContain('<rect width="420" height="297" fill="#fff"/>');
    expect(out).not.toContain('width="420mm"');
  });
});
