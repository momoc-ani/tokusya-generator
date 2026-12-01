import { describe, expect, it } from 'vitest';
import type { PanelSpec } from '@tokusya/shared';
import { applyHomography, mapPhotoPoint, panelCorners, quadCenter, solveHomography, type Pt } from './frame';

const panel: PanelSpec = {
  id: 'front-door-l',
  name: '左前门',
  surface: 'left',
  uRange: [0.03, 0.41],
  vRange: [0.14, 0.86],
  sizeMm: { widthMm: 980, heightMm: 620 },
  referencePoints: [],
};

const size = { widthMm: 980, heightMm: 620 };

describe('实车照片标定 frame', () => {
  it('正对矩形：四角互相对应，中心落到板件中心', () => {
    const corners: Pt[] = [
      [0.2, 0.3],
      [0.8, 0.3],
      [0.8, 0.7],
      [0.2, 0.7],
    ];
    const mapping = mapPhotoPoint(corners, panel, size, [0.5, 0.5], 1);

    expect(mapping.u).toBeCloseTo(0.22, 3);
    expect(mapping.v).toBeCloseTo(0.5, 3);
    expect(mapping.inside).toBe(true);
    // 980mm / 0.6 宽 = 1633mm/单位；照片宽 0.6，即 980/0.6
    expect(mapping.mmPerUnitX).toBeCloseTo(980 / 0.6, 1);
    expect(mapping.mmPerUnitY).toBeCloseTo(620 / 0.4, 1);
  });

  it('四角平均在透视下会偏，对角线交点才对应正中', () => {
    const corners: Pt[] = [
      [0.12, 0.3],
      [0.62, 0.22],
      [0.66, 0.62],
      [0.1, 0.72],
    ];
    const naive: Pt = [
      corners.reduce((sum, p) => sum + p[0], 0) / 4,
      corners.reduce((sum, p) => sum + p[1], 0) / 4,
    ];
    const midV = (panel.vRange[0] + panel.vRange[1]) / 2;
    expect(mapPhotoPoint(corners, panel, size, naive, 1).v).not.toBeCloseTo(midV, 3);
    expect(mapPhotoPoint(corners, panel, size, quadCenter(corners), 1).v).toBeCloseTo(midV, 6);
  });

  it('四角映射回自身（单应矩阵往返一致）', () => {
    const corners: Pt[] = [
      [0.18, 0.24],
      [0.79, 0.19],
      [0.86, 0.68],
      [0.12, 0.73],
    ];
    const h = solveHomography(corners, panelCorners(panel));
    panelCorners(panel).forEach((target, i) => {
      const back = applyHomography(h, corners[i]);
      expect(back[0]).toBeCloseTo(target[0], 6);
      expect(back[1]).toBeCloseTo(target[1], 6);
    });
  });

  it('透视：斜拍时中心仍然压在板件中线上', () => {
    // 右边被压短，模拟斜着拍侧身
    const corners: Pt[] = [
      [0.12, 0.3],
      [0.62, 0.22],
      [0.66, 0.62],
      [0.1, 0.72],
    ];
    const center = quadCenter(corners);
    const mapping = mapPhotoPoint(corners, panel, size, center, 1.5);

    const midU = (panel.uRange[0] + panel.uRange[1]) / 2;
    const midV = (panel.vRange[0] + panel.vRange[1]) / 2;
    // 对角线交点是透视下的“真中心”，必须精确落在板件中心
    expect(mapping.u).toBeCloseTo(midU, 6);
    expect(mapping.v).toBeCloseTo(midV, 6);
  });

  it('点在板件外时 inside=false，但仍给出坐标', () => {
    const corners: Pt[] = [
      [0.2, 0.3],
      [0.8, 0.3],
      [0.8, 0.7],
      [0.2, 0.7],
    ];
    const mapping = mapPhotoPoint(corners, panel, size, [0.5, 0.9], 1);
    expect(mapping.inside).toBe(false);
    expect(mapping.v).toBeGreaterThan(panel.vRange[1]);
  });

  it('四点共线直接报错，不返回瞎猜的结果', () => {
    const corners: Pt[] = [
      [0.1, 0.1],
      [0.2, 0.2],
      [0.3, 0.3],
      [0.4, 0.4],
    ];
    expect(() => mapPhotoPoint(corners, panel, size, [0.2, 0.2], 1)).toThrow(/共线|重合/);
  });

  it('照片宽高比进入比例换算：横向像素按 aspect 拉伸', () => {
    const corners: Pt[] = [
      [0.5, 0.4],
      [0.9, 0.4],
      [0.9, 0.6],
      [0.5, 0.6],
    ];
    const wide = mapPhotoPoint(corners, panel, size, [0.7, 0.5], 2);
    const square = mapPhotoPoint(corners, panel, size, [0.7, 0.5], 1);
    // 横向像素被拉长一倍，因此每像素对应毫米数减半
    expect(wide.mmPerUnitX).toBeCloseTo(square.mmPerUnitX / 2, 3);
    expect(wide.mmPerUnitY).toBeCloseTo(square.mmPerUnitY, 3);
  });
});