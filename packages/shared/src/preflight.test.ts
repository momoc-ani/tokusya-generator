import { describe, expect, it } from 'vitest';
import {
  bPillarZones,
  pureProcessColorName,
  rgbToCmyk,
  totalInk,
  colorDistance,
  crossedSeams,
  decalFootprint,
  inkCoverage,
  runPreflight,
  seamLines,
  surfaceWeights,
} from './preflight';
import type { Decal, PanelSpec, PrintSettings } from './types';
import { VEHICLES, listVehiclePanels } from './vehicles';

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

describe('B 柱与跨面构图', () => {
  const doors = [panel([0.26, 0.56]), panel([0.59, 0.97])];
  const named = (uRange: [number, number], name: string): PanelSpec => ({ ...panel(uRange), name });

  it('B 柱 = 前门与后门之间的缝：G6 左侧 [0.56, 0.59]', () => {
    expect(bPillarZones([named([0.26, 0.56], '左后门'), named([0.59, 0.97], '左前门')], 'left')).toEqual([[0.56, 0.59]]);
  });

  it('缺后门板件时拿不到 B 柱位置', () => {
    expect(bPillarZones([named([0.59, 0.97], '左前门')], 'left')).toEqual([]);
  });

  it('角色横向跨过 B 柱 → fail', () => {
    const report = runPreflight(
      base({
        panels: [named([0.26, 0.56], '左后门'), named([0.59, 0.97], '左前门')],
        decals: [decal({ name: '遐蝶 · 角色立绘', u: 0.08, width: 0.3 })],
      }),
    );
    const item = pick(report, 'composition-pillar');
    expect(item.level).toBe('fail');
    expect(item.detail).toContain('遐蝶 · 角色立绘');
    expect(report.ok).toBe(false);
  });

  it('角色留在前门内（不碰缝）→ pass', () => {
    const report = runPreflight(
      base({
        panels: [named([0.26, 0.56], '左后门'), named([0.59, 0.97], '左前门')],
        decals: [decal({ name: '遐蝶 · 角色立绘', u: 0.3, width: 0.2 })],
      }),
    );
    expect(pick(report, 'composition-pillar').level).toBe('pass');
  });

  it('侧面没有后门板件 → 提示 B 柱位置未知（warn，不误判 fail）', () => {
    const report = runPreflight(
      base({
        panels: [named([0.59, 0.97], '左前门')],
        decals: [decal({ name: '角色立绘', u: 0.1, width: 0.4 })],
      }),
    );
    const item = pick(report, 'composition-pillar');
    expect(item.level).toBe('warn');
    expect(item.detail).toContain('后门板件');
  });

  it('名字里没有角色字样就不检查构图，且提示命名建议', () => {
    const report = runPreflight(base({ decals: [decal({ name: '紫色弧带' })] }));
    const item = pick(report, 'composition-pillar');
    expect(item.level).toBe('pass');
    expect(item.detail).toContain('命名');
  });
});

describe('白底留白估算', () => {
  it('单面满幅贴花覆盖约 100%，留白接近 0', () => {
    const ratio = inkCoverage([decal({ u: 0, v: 0, width: 1, height: 1 })], { left: 1000 });
    expect(ratio).toBeGreaterThan(0.95);
  });

  it('两个 20%×20% 贴花覆盖约 8%（叠加重合只算一次）', () => {
    const ratio = inkCoverage(
      [decal({ u: 0, v: 0, width: 0.2, height: 0.2 }), decal({ id: 'd2', u: 0, v: 0, width: 0.2, height: 0.2 })],
      { left: 1000 },
    );
    expect(ratio).toBeCloseTo(0.04, 2);
  });

  it('按面面积加权：大面上的图案占比更重', () => {
    const decals = [
      decal({ u: 0, v: 0, width: 0.5, height: 0.5, surface: 'left' }),
      decal({ id: 'd2', u: 0, v: 0, width: 0.1, height: 0.1, surface: 'hood' }),
    ];
    const bigLeft = inkCoverage(decals, { left: 5000, hood: 1000 });
    const bigHood = inkCoverage(decals, { left: 1000, hood: 5000 });
    expect(bigLeft).toBeGreaterThan(bigHood);
  });

  it('面权重：实测尺寸优先，其次板件尺寸', () => {
    const weights = surfaceWeights({
      surfaceSizes: { left: { widthMm: 4000, heightMm: 1000 } },
      panels: [panel([0, 1])],
    });
    expect(weights.left).toBe(4_000_000);
    expect(weights.hood).toBeUndefined();
  });

  it('留白 ≥60% → pass；45% → warn', () => {
    const sparse = runPreflight(base({ decals: [decal({ u: 0, v: 0, width: 0.4, height: 0.4 })] }));
    expect(pick(sparse, 'white-space').level).toBe('pass');

    const busy = runPreflight(
      base({
        decals: [
          decal({ u: 0.2, v: 0.2, width: 0.8, height: 0.5 }),
          decal({ id: 'd2', u: -0.2, v: -0.2, width: 0.8, height: 0.5 }),
        ],
      }),
    );
    const item = pick(busy, 'white-space');
    expect(item.level).toBe('warn');
    expect(item.title).toMatch(/不足 60%|只剩/);
  });

  it('满版/带背景风格：留白检查自动跳过，不报不足', () => {
    const busy = base({
      liveryStyle: 'full-wrap',
      decals: [
        decal({ u: 0.2, v: 0.2, width: 0.8, height: 0.5 }),
        decal({ id: 'd2', u: -0.2, v: -0.2, width: 0.8, height: 0.5 }),
      ],
    });
    const item = pick(runPreflight(busy), 'white-space');
    expect(item.level).toBe('pass');
    expect(item.title).toMatch(/满版/);
    expect(item.detail).toMatch(/留白目标只对大留白风格成立/);
  });

  it('大留白风格下同样的稿子仍会提示留白不足（风格是开关，不是忽略项）', () => {
    const busy = base({
      decals: [
        decal({ u: 0.2, v: 0.2, width: 0.8, height: 0.5 }),
        decal({ id: 'd2', u: -0.2, v: -0.2, width: 0.8, height: 0.5 }),
      ],
    });
    expect(pick(runPreflight(busy), 'white-space').level).toBe('warn');
  });
});

describe('G6 官方模型的板件数据（B 柱可判定）', () => {
  const g6 = VEHICLES.find((v) => v.id === 'g6-official')!;
  const panels = listVehiclePanels(g6);

  it('左右两侧都有前门与后门，共 4 块', () => {
    expect(panels.map((p) => p.name)).toEqual(['左前门', '左后门', '右前门', '右后门']);
  });

  it('左侧 B 柱 [0.56,0.59]、右侧 [0.41,0.44]（左右镜像对称）', () => {
    expect(bPillarZones(panels, 'left')).toEqual([[0.56, 0.59]]);
    expect(bPillarZones(panels, 'right')).toEqual([[0.41, 0.44]]);
  });

  it('后门宽度与左侧一致：900mm 口径', () => {
    const right = panels.find((p) => p.id === 'rear-door-r')!;
    expect(right.sizeMm).toEqual({ widthMm: 900, heightMm: 600 });
    expect(right.uRange[1] - right.uRange[0]).toBeCloseTo(0.3, 2);
  });

  it('右侧角色压到 0.42 位置 → fail（右侧检查真的生效）', () => {
    const report = runPreflight(
      base({
        panels,
        decals: [decal({ name: '遐蝶 · 角色立绘', surface: 'right', u: -0.08, width: 0.3 })],
      }),
    );
    expect(pick(report, 'composition-pillar').level).toBe('fail');
  });

  it('演示稿里的右侧立绘（u 0.087–0.353）落在右前门内 → pass', () => {
    const report = runPreflight(
      base({
        panels,
        decals: [decal({ name: '遐蝶 · 官方立绘（仅本地演示）（镜像）', surface: 'right', u: -0.28, width: 0.216 })],
      }),
    );
    expect(pick(report, 'composition-pillar').level).toBe('pass');
  });
});

describe('程序化车型 xpeng-g6 的板件数据', () => {
  const car = VEHICLES.find((v) => v.id === 'xpeng-g6')!;
  const panels = listVehiclePanels(car);

  it('四门齐全：左前/左后/右前/右后', () => {
    expect(panels.map((p) => p.name)).toEqual(['左前门', '左后门', '右前门', '右后门']);
    expect(panels.every((p) => p.id.startsWith('front-door') || p.id.startsWith('rear-door'))).toBe(true);
  });

  it('两侧 B 柱都能算出来', () => {
    expect(bPillarZones(panels, 'left')).toEqual([[0.56, 0.59]]);
    expect(bPillarZones(panels, 'right')).toEqual([[0.41, 0.44]]);
  });

  it('板件宽度与面宽一致：0.38×2550≈970、0.30×2550≈765', () => {
    const side = car.surfaces.left.extent[0] * 1000; // 2.55m → 2550mm
    const front = panels.find((p) => p.id === 'front-door-l')!;
    const rear = panels.find((p) => p.id === 'rear-door-l')!;
    const width = (p: typeof front) => Math.abs(p.uRange[1] - p.uRange[0]) * side;
    expect(Math.abs(width(front) - front.sizeMm!.widthMm)).toBeLessThan(5);
    expect(Math.abs(width(rear) - rear.sizeMm!.widthMm)).toBeLessThan(5);
  });

  it('右侧角色压到 0.42 → fail；留在右前门内 → pass', () => {
    const crossing = runPreflight(
      base({ panels, decals: [decal({ name: '角色立绘', surface: 'right', u: -0.08, width: 0.3 })] }),
    );
    expect(pick(crossing, 'composition-pillar').level).toBe('fail');

    const inside = runPreflight(
      base({ panels, decals: [decal({ name: '角色立绘', surface: 'right', u: -0.28, width: 0.2 })] }),
    );
    expect(pick(inside, 'composition-pillar').level).toBe('pass');
  });
});

describe('CMYK 与总墨量', () => {
  it('基础折算：黑=K100、白=0、纯红=M100 Y100', () => {
    expect(rgbToCmyk('#000000')).toEqual({ c: 0, m: 0, y: 0, k: 100 });
    expect(rgbToCmyk('#ffffff')).toEqual({ c: 0, m: 0, y: 0, k: 0 });
    expect(rgbToCmyk('#ff0000')).toEqual({ c: 0, m: 100, y: 100, k: 0 });
  });

  it('浅灰车身略黑：C4 M3 Y0 K6（与接口显示一致）', () => {
    expect(rgbToCmyk('#e6e8ef')).toEqual({ c: 4, m: 3, y: 0, k: 6 });
  });

  it('墨量按不做减黑估算，黑=300%、白=0%、红=200%', () => {
    expect(totalInk('#000000')).toBe(300);
    expect(totalInk('#ffffff')).toBe(0);
    expect(totalInk('#ff0000')).toBe(200);
  });

  it('深色 #101018 墨量 278%（落在 warn 区），浅灰 25%', () => {
    expect(totalInk('#101018')).toBe(278);
    expect(totalInk('#e6e8ef')).toBe(25);
  });

  it('墨量分档：≥290 fail、260–289 warn、更低 pass', () => {
    expect(pick(runPreflight(base({ paint: { color: '#000000' } })), 'color-space').level).toBe('fail');
    const mid = pick(runPreflight(base({ paint: { color: '#101018' } })), 'color-space');
    expect(mid.level).toBe('warn');
    expect(mid.title).toContain('278');
    expect(pick(runPreflight(base({ paint: { color: '#e6e8ef' } })), 'color-space').level).toBe('pass');
  });

  it('pass 时也说明出图链仍是 sRGB', () => {
    const item = pick(runPreflight(base({ paint: { color: '#e6e8ef' } })), 'color-space');
    expect(item.detail).toContain('sRGB');
  });
});

describe('专色刀线', () => {
  it('认 100% 单色：洋红/青/黄/黑，大小写与三位缩写都认', () => {
    expect(pureProcessColorName('#ff00ff')).toBe('M100（洋红）');
    expect(pureProcessColorName('#FF00FF')).toBe('M100（洋红）');
    expect(pureProcessColorName('#f0f')).toBe('M100（洋红）');
    expect(pureProcessColorName('#00ffff')).toBe('C100（青）');
    expect(pureProcessColorName('#000000')).toBe('K100（黑）');
  });

  it('杂色不算专色刀线', () => {
    expect(pureProcessColorName('#1abc9c')).toBeNull();
    expect(pureProcessColorName('#ff00fe')).toBeNull();
  });

  it('默认刀线 #ff00ff → 提示建成专色 CutContour', () => {
    const item = pick(runPreflight(base()), 'cutline-spot');
    expect(item.level).toBe('pass');
    expect(item.detail).toContain('CutContour');
  });

  it('刀线改成杂色 → warn 并指向割字机识别不到', () => {
    const item = pick(runPreflight(base({ print: print({ cutLineColor: '#1abc9c' }) })), 'cutline-spot');
    expect(item.level).toBe('warn');
    expect(item.detail).toContain('割字机');
  });
});
