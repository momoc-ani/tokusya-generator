import { describe, expect, it } from 'vitest';
import { applyMaskToAlpha, buildEditMask, maskCoverage } from './maskMath';

/** 造一张矩形“剪影”：在白底上画一个 filled 区域 */
function rectMask(w: number, h: number, x0: number, y0: number, x1: number, y1: number) {
  const m = new Uint8ClampedArray(w * h);
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) m[y * w + x] = 255;
  return m;
}

describe('局部重绘遮罩', () => {
  const W = 100;
  const H = 80;

  it('只在车漆剪影内重画，车外全部保留', () => {
    const silhouette = rectMask(W, H, 20, 20, 80, 60);
    const decals = new Uint8ClampedArray(W * H);
    const mask = buildEditMask({ silhouette, decals, width: W, height: H, erodePx: 0, dilatePx: 0 });

    // 剪影内为 255，剪影外为 0
    expect(mask[40 * W + 50]).toBe(255);
    expect(mask[5 * W + 5]).toBe(0);
    expect(mask[70 * W + 90]).toBe(0);
    // 覆盖率 = 矩形面积占比
    expect(maskCoverage(mask)).toBeCloseTo((60 * 40) / (W * H), 5);
  });

  it('腐蚀把轮廓留在保留区：外圈 erodePx 宽的像素不再重画', () => {
    const silhouette = rectMask(W, H, 20, 20, 80, 60);
    const decals = new Uint8ClampedArray(W * H);
    const mask = buildEditMask({ silhouette, decals, width: W, height: H, erodePx: 4, dilatePx: 0 });

    // 原矩形边界向内 4px 的位置
    expect(mask[40 * W + 20]).toBe(0); // 左边界
    expect(mask[40 * W + 23]).toBe(0); // 仍在 4px 带内
    expect(mask[40 * W + 24]).toBe(255); // 进入内部
    expect(mask[20 * W + 50]).toBe(0); // 上边界
    expect(mask[23 * W + 50]).toBe(0);
    expect(mask[24 * W + 50]).toBe(255);
  });

  it('贴花区域被保留，并向外多留 dilatePx 一圈', () => {
    const silhouette = rectMask(W, H, 20, 20, 80, 60);
    const decals = rectMask(W, H, 45, 35, 55, 45);
    const mask = buildEditMask({ silhouette, decals, width: W, height: H, erodePx: 0, dilatePx: 3 });

    expect(mask[40 * W + 50]).toBe(0); // 贴花中心不重画
    expect(mask[40 * W + 42]).toBe(0); // 贴花外 3px 仍保留
    expect(mask[40 * W + 38]).toBe(255); // 再往外才开始重画
  });

  it('贴花在剪影外时不应扩大保留范围（只在车漆内生效）', () => {
    const silhouette = rectMask(W, H, 20, 20, 80, 60);
    const decals = rectMask(W, H, 0, 0, 10, 10); // 画在车外
    const mask = buildEditMask({ silhouette, decals, width: W, height: H, erodePx: 2, dilatePx: 8 });
    expect(mask[40 * W + 50]).toBe(255);
    expect(mask[5 * W + 5]).toBe(0);
  });

  it('把遮罩写进 alpha：要重画的地方变透明，其余不透明', () => {
    const data = new Uint8ClampedArray(4 * 4); // 4 个像素
    for (let i = 0; i < 4; i += 1) data[i * 4 + 3] = 255;
    const mask = new Uint8Array([255, 0, 255, 0]);
    applyMaskToAlpha(data, mask);
    expect([data[3], data[7], data[11], data[15]]).toEqual([0, 255, 0, 255]);
  });
});
