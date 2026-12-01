import { describe, expect, it } from 'vitest';
import { colorDistance, crossedSeams, decalFootprint, runPreflight, seamLines } from './preflight';
import type { Decal, PanelSpec, PrintSettings } from './types';

const print = (patch: Partial<PrintSettings> = {}): PrintSettings => ({
  paper: 'A3',
  orientation: 'landscape',
  anchorMarginMm: 14,
  calibrationMm: 100,
  scaleFactor: 1,
  bleedMm: 10,
  materialStretchPct: 0,
  seamOverlapMm: 12,
  cutLineColor: '#ff00ff',
  ...patch,
});

const decal = (patch: Partial<Decal> = {}): Decal => ({
  id: 'd1',
  name: '角色',
  url: '/files/x.png',
  surface: 'left',
  u: 0,
  v: 0,
  width: 0.4,
  height: 0.4,
  rotation: 0,
  opacity: 1,
  blend: 'normal',
  flipX: false,
  visible: true,
  ...patch,
});

const panel = (uRange: [number, number], vRange: [number, number] = [0, 1]): PanelSpec => ({
  id: `p_${uRange[0]}`,
  name: '门板',
  surface: 'left',
  uRange,
  vRange,
  referencePoints: [],
});

const base = (patch: Partial<Parameters<typeof runPreflight>[0]> = {}) => ({
  print: print(),
  paint: { color: '#101018' },
  decals: [decal()],
  panels: [panel([0, 0.5]), panel([0.5, 1])],
  surfaceSizes: { left: { widthMm: 4400, heightMm: 1200 } } as Partial<
    Record<'hood' | 'front' | 'rear' | 'left' | 'right' | 'roof', { widthMm: number; heightMm: number }>
  >,
  surfaceCurvature: {} as Record<string, number>,
  paintLayerCount: 0,
  ...patch,
});

const pick = (report: ReturnType<typeof runPreflight>, id: string) => report.items.find((i) => i.id === id)!;

describe('贴花占位与分缝', () => {
  it('居中贴花换算到 0..1 坐标：占位对称、v 方向翻转', () => {
    const f = decalFootprint(decal({ u: 0, v: 0.25, width: 0.4, height: 0.2 }));
    expect(f.u0).toBeCloseTo(0.3, 3);
    expect(f.u1).toBeCloseTo(0.7, 3);
    expect(f.v0).toBeCloseTo(0.15, 3);
    expect(f.v1).toBeCloseTo(0.35, 3);
  });

  it('旋转 90° 后宽高互换，外接框跟着变', () => {
    const f = decalFootprint(decal({ width: 0.5, height: 0.2, rotation: 90 }));
    expect(f.u1 - f.u0).toBeCloseTo(0.2, 3);
    expect(f.v1 - f.v0).toBeCloseTo(0.5, 3);
  });

  it('板件分缝只取内部边界，0 和 1 不算缝', () => {
    const seams = seamLines([panel([0, 0.5]), panel([0.5, 1])], 'left');
    expect(seams.us).toEqual([0.5]);
    expect(seams.vs).toEqual([]);
  });

  it('跨缝计数：横跨 u=0.5 的图案算 1 条缝', () => {
    const seams = seamLines([panel([0, 0.5]), panel([0.5, 1])], 'left');
    const crossing = crossedSeams(decalFootprint(decal({ u: 0.2, width: 0.5 })), seams);
    expect(crossing.count).toBe(1);
    expect(crossing.us).toEqual([0.5]);
  });

  it('不跨缝的图案计数为 0', () => {
    const seams = seamLines([panel([0, 0.5]), panel([0.5, 1])], 'left');
    expect(crossedSeams(decalFootprint(decal({ u: -0.2, width: 0.3 })), seams).count).toBe(0);
  });

  it('色差：同色 0，黑白约 360', () => {
    expect(colorDistance('#000000', '#000000')).toBe(0);
    expect(colorDistance('#000', '#fff')).toBe(442);
    expect(colorDistance('#ff00ff', '#101018')).toBeGreaterThan(200);
  });
});

describe('印前检查结论', () => {
  it('默认这份稿子没有 fail，条目齐全', () => {
    const report = runPreflight(base());
    expect(report.summary.fail).toBe(0);
    expect(report.ok).toBe(true);
    expect(pick(report, 'bleed').level).toBe('pass');
    expect(pick(report, 'sizes').level).toBe('pass');
    expect(pick(report, 'seam').level).toBe('pass');
  });

  it('出血 3mm 直接 fail，6mm 只 warn', () => {
    expect(pick(runPreflight(base({ print: print({ bleedMm: 3 }) })), 'bleed').level).toBe('fail');
    expect(pick(runPreflight(base({ print: print({ bleedMm: 6 }) })), 'bleed').level).toBe('warn');
  });

  it('跨缝但搭接 3mm → warn，并点名是哪个图案', () => {
    const report = runPreflight(
      base({ print: print({ seamOverlapMm: 3 }), decals: [decal({ u: 0.2, width: 0.5, name: '遐蝶立绘' })] }),
    );
    const item = pick(report, 'seam');
    expect(item.level).toBe('warn');
    expect(item.detail).toContain('遐蝶立绘');
  });

  it('没填实测尺寸的面会被点名', () => {
    const report = runPreflight(base({ surfaceSizes: {} }));
    const item = pick(report, 'sizes');
    expect(item.level).toBe('warn');
    expect(item.detail).toContain('left');
  });

  it('引擎盖有图案但展开量为 0 → warn', () => {
    const report = runPreflight(base({ decals: [decal({ surface: 'hood' })] }));
    expect(pick(report, 'curvature').level).toBe('warn');
  });

  it('引擎盖填了 6% 展开量 → pass', () => {
    const report = runPreflight(
      base({ decals: [decal({ surface: 'hood' })], surfaceCurvature: { hood: 6 } }),
    );
    expect(pick(report, 'curvature').level).toBe('pass');
  });

  it('图案超出面边缘会被提示可能被裁', () => {
    const report = runPreflight(base({ decals: [decal({ u: 0.45, width: 0.4 })] }));
    const item = pick(report, 'overflow');
    expect(item.level).toBe('warn');
    expect(item.detail).toContain('角色');
  });

  it('刀线与车身同色 → warn', () => {
    const report = runPreflight(base({ print: print({ cutLineColor: '#101018' }) }));
    expect(pick(report, 'cutline').level).toBe('warn');
  });

  it('有手绘层 → 提示手绘不进打印包', () => {
    expect(pick(runPreflight(base({ paintLayerCount: 2 })), 'paint-layers').level).toBe('warn');
  });

  it('没有可见图案 → fail 且 ok=false', () => {
    const report = runPreflight(base({ decals: [decal({ visible: false })] }));
    expect(report.ok).toBe(false);
    expect(pick(report, 'empty').level).toBe('fail');
  });

  it('隐藏的贴花不参与跨缝与越界判断', () => {
    const report = runPreflight(
      base({ decals: [decal({ u: 0.2, width: 0.6, visible: false }), decal({ id: 'd2', u: -0.3, width: 0.2 })] }),
    );
    expect(pick(report, 'seam').level).toBe('pass');
    expect(pick(report, 'overflow').level).toBe('pass');
  });
});
