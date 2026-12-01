import { describe, expect, it } from 'vitest';
import {
  decalSpan,
  findSeamCrossings,
  panelSeamEdges,
  resolveSeamOverlap,
  seamSide,
  seamsForPanel,
  type Decal,
  type DesignDoc,
  type VehicleSpec,
} from '@tokusya/shared';

const vehicle: VehicleSpec = {
  id: 'v1',
  name: '测试车',
  subtitle: '',
  license: 'test',
  kind: 'procedural',
  dimensions: { length: 4753, width: 1920, height: 1650, wheelbase: 2890 },
  surfaces: {
    hood: { normal: [0, 1, 0], extent: [1.2, 1.1], probe: { origin: [0.5, 0.4, 0.8], dir: [0, -1, 0] } },
    roof: { normal: [0, 1, 0], extent: [1, 1.2], probe: { origin: [0.5, 0.6, 0.4], dir: [0, -1, 0] } },
    left: { normal: [-1, 0, 0], extent: [2.6, 0.8], probe: { origin: [-0.53, 0.45, 0.5], dir: [1, 0, 0] } },
    right: { normal: [1, 0, 0], extent: [2.6, 0.8], probe: { origin: [0.53, 0.45, 0.5], dir: [-1, 0, 0] } },
    front: { normal: [0, 0, 1], extent: [1.45, 0.42], probe: { origin: [0.5, 0.42, 0.85], dir: [0, 0, -1] } },
    rear: { normal: [0, 0, -1], extent: [1.35, 0.5], probe: { origin: [0.5, 0.48, -0.7], dir: [0, 0, 1] } },
  },
  panels: [
    { id: 'front-door-l', name: '左前门', surface: 'left', uRange: [0.59, 0.97], vRange: [0.14, 0.86], referencePoints: [] },
    { id: 'rear-door-l', name: '左后门', surface: 'left', uRange: [0.26, 0.56], vRange: [0.14, 0.86], referencePoints: [] },
    { id: 'front-door-r', name: '右前门', surface: 'right', uRange: [0.03, 0.41], vRange: [0.14, 0.86], referencePoints: [] },
  ],
} as unknown as VehicleSpec;

function design(decals: Decal[]): DesignDoc {
  return {
    id: 'd',
    name: '测试稿',
    vehicleId: 'v1',
    paint: { color: '#fff' },
    decals,
    anchors: [],
    camera: { yaw: 0, pitch: 0, distance: 8 },
    print: {},
    wrap: { enabled: false, url: '', scale: 1, offsetX: 0, offsetY: 0, rotation: 0, opacity: 1 },
    surfaceSizes: {},
    surfaceCurvature: {},
    paintLayers: [],
    cutPaths: [],
    panelChecks: [],
    createdAt: '',
    updatedAt: '',
  } as unknown as DesignDoc;
}

function decal(overrides: Partial<Decal> = {}): Decal {
  return {
    id: 'd1',
    name: '角色',
    url: '/x.png',
    surface: 'left',
    u: 0,
    v: 0,
    width: 0.2,
    height: 0.5,
    rotation: 0,
    opacity: 1,
    blend: 'normal',
    flipX: false,
    visible: true,
    ...overrides,
  } as Decal;
}

describe('跨缝拆片', () => {
  it('贴花跨度换算：u=−0.5、宽 1.0 铺满整面', () => {
    // u 是中心坐标（−0.5..0.5），宽 1.0 表示与整面等宽：u=0 正好铺满 0..1
    expect(decalSpan({ u: 0, width: 1 })).toEqual([0, 1]);
    const [a, b] = decalSpan({ u: 0, width: 0.4 });
    expect(a).toBeCloseTo(0.3, 6);
    expect(b).toBeCloseTo(0.7, 6);
  });

  it('整面贴花跨过前后门缝，识别为 S1 并给出两侧板件', () => {
    const crossings = findSeamCrossings(design([decal({ u: 0, width: 1 })]), vehicle);
    expect(crossings).toHaveLength(1);
    expect(crossings[0].code).toBe('S1');
    expect(crossings[0].surface).toBe('left');
    // 缝在 0.56 与 0.59 之间
    expect(crossings[0].u).toBeCloseTo(0.575, 3);
    expect(crossings[0].panels).toEqual(['rear-door-l', 'front-door-l']);
  });

  it('只落在前门内的贴花不算跨缝', () => {
    // 面板坐标 0.78 → 面内 0.78，宽 0.2 → 0.68..0.88，完全落在 [0.59,0.97]
    const crossings = findSeamCrossings(design([decal({ u: 0.28, width: 0.2 })]), vehicle);
    expect(crossings).toHaveLength(0);
  });

  it('刚好压到缝上一点点（小于 epsilon）不算跨缝', () => {
    // 缝在 0.575；贴花占 0.55..0.5765，越过 0.0015 < epsilon(0.004)
    const justTouching = decal({ u: (0.55 + 0.5765) / 2 - 0.5, width: 0.0265 });
    expect(findSeamCrossings(design([justTouching]), vehicle)).toHaveLength(0);

    // 同样的位置但明显越过缝，就算跨缝
    const realCross = decal({ u: 0.075, width: 0.05 });
    expect(findSeamCrossings(design([realCross]), vehicle)).toHaveLength(1);
  });

  it('多条缝按顺序编号 S1、S2', () => {
    const v2 = {
      ...vehicle,
      panels: [
        ...(vehicle.panels ?? []),
        { id: 'rear-door-r', name: '右后门', surface: 'right', uRange: [0.44, 0.74], vRange: [0.14, 0.86], referencePoints: [] },
      ],
    } as unknown as VehicleSpec;
    // 左面整幅 + 右面整幅，各自跨一条缝
    const crossings = findSeamCrossings(
      design([decal({ id: 'a', surface: 'left', u: 0, width: 1 }), decal({ id: 'b', surface: 'right', u: 0, width: 1 })]),
      v2,
    );
    expect(crossings.map((c) => c.code)).toEqual(['S1', 'S2']);
    expect(crossings[1].panels).toEqual(['front-door-r', 'rear-door-r']);
  });

  it('隐藏贴花、其它面的贴花都不参与判定', () => {
    const crossings = findSeamCrossings(
      design([
        decal({ id: 'hidden', u: 0, width: 1, visible: false }),
        decal({ id: 'hood', surface: 'hood', u: 0, width: 1 }),
      ]),
      vehicle,
    );
    expect(crossings).toHaveLength(0);
  });

  it('seamsForPanel / seamSide：两块板件各拿到同一条缝，分属 A、B 侧', () => {
    const [seam] = findSeamCrossings(design([decal({ u: 0, width: 1 })]), vehicle);
    expect(seamsForPanel([seam], 'front-door-l')).toHaveLength(1);
    expect(seamsForPanel([seam], 'rear-door-l')).toHaveLength(1);
    expect(seamsForPanel([seam], 'front-door-r')).toHaveLength(0);
    expect(seamSide(seam, 'rear-door-l')).toBe('A');
    expect(seamSide(seam, 'front-door-l')).toBe('B');
    expect(seamSide(seam, 'front-door-r')).toBeUndefined();
  });
});

describe('跨缝搭接与刀线', () => {
  it('panelSeamEdges：A 侧板件的缝在右边缘，B 侧在左边缘', () => {
    const [seam] = findSeamCrossings(design([decal({ u: 0, width: 1 })]), vehicle);
    const rear = panelSeamEdges([seam], 'rear-door-l'); // A 侧
    const front = panelSeamEdges([seam], 'front-door-l'); // B 侧
    expect(rear.end).toBe(seam);
    expect(rear.start).toBeUndefined();
    expect(front.start).toBe(seam);
    expect(front.end).toBeUndefined();
    // 无关板件两端都没有缝
    expect(panelSeamEdges([seam], 'front-door-r')).toEqual({});
  });

  it('resolveSeamOverlap：缺省 12mm，超范围夹到 0–60', () => {
    expect(resolveSeamOverlap({})).toBe(12);
    expect(resolveSeamOverlap({ print: {} })).toBe(12);
    expect(resolveSeamOverlap({ print: { seamOverlapMm: 8 } })).toBe(8);
    expect(resolveSeamOverlap({ print: { seamOverlapMm: 0 } })).toBe(0);
    expect(resolveSeamOverlap({ print: { seamOverlapMm: 999 } })).toBe(60);
    expect(resolveSeamOverlap({ print: { seamOverlapMm: -5 } })).toBe(0);
  });
});
