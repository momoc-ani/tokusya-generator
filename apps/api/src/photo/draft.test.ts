import { describe, expect, it } from 'vitest';
import { getVehicle, panelPlacement, type MediaAsset, type PanelSpec } from '@tokusya/shared';
import { buildPhotoDraft, resolvePanelSize } from './draft';

const vehicle = getVehicle('g6-official');
const panel: PanelSpec = {
  id: 'front-door-l',
  name: '左前门',
  surface: 'left',
  uRange: [0.03, 0.41],
  vRange: [0.14, 0.86],
  sizeMm: { widthMm: 980, heightMm: 620 },
  referencePoints: [],
};

const photo: MediaAsset = {
  id: 'med_photo',
  name: '实车侧照',
  url: '/files/photo.jpg',
  width: 1600,
  height: 900,
  tags: [],
  source: 'upload',
  createdAt: '2026-12-01T00:00:00.000Z',
};

const pattern: MediaAsset = {
  id: 'med_builtin_floral-livery',
  name: '花柄整版',
  url: '/files/builtin/floral-livery.svg',
  width: 640,
  height: 640,
  tags: [],
  source: 'builtin',
  createdAt: '2026-12-01T00:00:00.000Z',
};

const corners: [number, number][] = [
  [0.2, 0.3],
  [0.8, 0.3],
  [0.8, 0.7],
  [0.2, 0.7],
];

describe('照片建稿 buildPhotoDraft', () => {
  it('图案按照片落点进板件，物理宽度按毫米锁定', () => {
    const built = buildPhotoDraft({ vehicle, panel, photo, corners, pattern, decalWidthMm: 300 });
    const decal = built.input.decals[0];

    expect(built.input.sizeSource).toBe('photo');
    expect(built.input.photo.corners).toEqual(corners);
    expect(built.input.photo.panelId).toBe('front-door-l');
    expect(decal.panelId).toBe('front-door-l');
    expect(decal.sizing).toBe('fixed-mm');
    expect(decal.widthMm).toBe(300);
    expect(decal.heightMm).toBe(300); // 正方形图案
    // 300mm 落在 2600mm 宽的左侧身上
    expect(decal.width).toBeCloseTo(300 / 2600, 4);
    // mapping 返回面板坐标（0..1），贴花存的是面内坐标（−0.5..0.5）
    expect(built.mapping.u).toBeCloseTo(0.22, 2);
    expect(decal.u).toBeCloseTo(-0.28, 4);
    expect(decal.v).toBeCloseTo(0, 4);
  });

  it('不给落点时落在板件中心，且与 panelPlacement 的换算完全一致', () => {
    const built = buildPhotoDraft({ vehicle, panel, photo, corners, pattern, decalWidthMm: 200 });
    const center = panelPlacement(panel);
    // 回归：曾经直接把面板坐标当贴花坐标写入，导致落点偏到面板右上方
    expect(built.input.decals[0].u).toBeCloseTo(center.u, 4);
    expect(built.input.decals[0].v).toBeCloseTo(center.v, 4);
    expect(built.input.decals[0].u).toBeCloseTo(-0.28, 4);
    expect(built.input.decals[0].v).toBeCloseTo(0, 4);
  });

  it('照片上偏左上的点换算出负 u、正 v（面内坐标方向不能反）', () => {
    const built = buildPhotoDraft({
      vehicle,
      panel,
      photo,
      corners,
      point: [0.3, 0.4], // 照片里靠左、偏上 → 面板左侧、面板上部
      pattern,
      decalWidthMm: 200,
    });
    const decal = built.input.decals[0];
    expect(decal.u).toBeLessThan(-0.28);
    expect(decal.v).toBeGreaterThan(0);
  });

  it('斜拍比例失真会提示，但照样出稿', () => {
    const skewed = buildPhotoDraft({
      vehicle,
      panel,
      photo,
      corners: [
        [0.3, 0.35],
        [0.9, 0.3],
        [0.9, 0.45],
        [0.3, 0.7],
      ],
      pattern,
      decalWidthMm: 200,
    });
    expect(skewed.notes.join()).toContain('斜拍');
    expect(skewed.input.decals).toHaveLength(1);
  });

  it('图案宽度不超过标定的板件宽度', () => {
    const built = buildPhotoDraft({ vehicle, panel, photo, corners, pattern, decalWidthMm: 2000 });
    expect(built.input.decals[0].widthMm).toBe(980);
    expect(built.notes.join()).toContain('门缝余量');
  });

  it('板件没写尺寸时按面尺寸和板件范围推算，不返回 undefined', () => {
    const noSize: PanelSpec = { ...panel, sizeMm: undefined };
    const size = resolvePanelSize(noSize, vehicle);
    expect(size.widthMm).toBe(Math.round((0.41 - 0.03) * 2600));
    expect(size.heightMm).toBe(Math.round((0.86 - 0.14) * 800));
  });
});