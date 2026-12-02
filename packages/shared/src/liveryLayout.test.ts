import { describe, expect, it } from 'vitest';
import type { PanelSpec } from './types';
import {
  assessPillar,
  boxToFace,
  panelBox,
  planBand,
  planCharacterPlacement,
  planScatter,
} from './liveryLayout';

const panel = (over: Partial<PanelSpec> = {}): PanelSpec => ({
  id: 'front-door-l',
  name: '左前门',
  surface: 'left',
  uRange: [0.59, 0.97],
  vRange: [0.14, 0.86],
  sizeMm: { widthMm: 980, heightMm: 710 },
  referencePoints: [],
  ...over,
});

const g6Panels: PanelSpec[] = [
  panel(),
  panel({ id: 'rear-door-l', name: '左后门', uRange: [0.26, 0.56] }),
  panel({ id: 'front-door-r', name: '右前门', surface: 'right', uRange: [0.03, 0.41] }),
  panel({ id: 'rear-door-r', name: '右后门', surface: 'right', uRange: [0.44, 0.74] }),
];

describe('板件 → 面内坐标换算', () => {
  it('板件框的 s/t 边界取自 uRange/vRange，且不依赖输入顺序', () => {
    const box = panelBox(panel({ uRange: [0.97, 0.59], vRange: [0.86, 0.14] }));
    expect(box.s0).toBeCloseTo(0.59);
    expect(box.s1).toBeCloseTo(0.97);
    expect(box.t0).toBeCloseTo(0.14);
    expect(box.t1).toBeCloseTo(0.86);
  });

  it('面内参数与 panelPlacement 同口径：u=(s0+s1)/2-0.5、v=0.5-(t0+t1)/2', () => {
    const face = boxToFace(panelBox(panel()));
    expect(face.u).toBeCloseTo(0.78 - 0.5);
    expect(face.v).toBeCloseTo(0);
    expect(face.width).toBeCloseTo(0.38);
    expect(face.height).toBeCloseTo(0.72);
  });
});

describe('角色落位：避 B 柱优先于尽量大', () => {
  it('落在前门板件内，不越出板件边界', () => {
    const plan = planCharacterPlacement({ panel: panel(), aspect: 0.6, size: 'large', panels: g6Panels });
    const box = panelBox(panel());
    // 面内宽度换算回 s 空间
    const s0 = plan.face.u - plan.face.width / 2 + 0.5;
    const s1 = plan.face.u + plan.face.width / 2 + 0.5;
    expect(s0).toBeGreaterThanOrEqual(box.s0 - 1e-6);
    expect(s1).toBeLessThanOrEqual(box.s1 + 1e-6);
    expect(plan.pillar.risk).toBe('none');
  });

  it('素材偏高时按板件高度收窄，fit 小于 1 并给出提示', () => {
    const plan = planCharacterPlacement({ panel: panel(), aspect: 0.15, size: 'large', panels: g6Panels });
    expect(plan.fit).toBeLessThan(1);
    expect(plan.notes.join()).toContain('按板件高度收窄');
  });

  it('强行压到 B 柱上会被判定为 over，并给出必须处理的提示', () => {
    const box = { s0: 0.52, s1: 0.68, t0: 0.2, t1: 0.8 };
    const risk = assessPillar(box, g6Panels, 'left');
    expect(risk.risk).toBe('over');
    expect(risk.gap).toBe(0);
  });

  it('贴近缝（净距 < 0.03）判 near，但没压到', () => {
    // 左前门 uRange [0.59,0.97]，B 柱缝区 [0.56,0.59]
    // 从 0.60 起（净距 0.01）但没有压进缝里
    const box = { s0: 0.6, s1: 0.66, t0: 0.2, t1: 0.8 };
    const risk = assessPillar(box, g6Panels, 'left');
    expect(risk.risk).toBe('near');
    expect(risk.gap).toBeGreaterThan(0);
    expect(risk.gap).toBeLessThan(0.03);
  });

  it('vertical=upper 时角色重心比 lower 更靠上', () => {
    const upper = planCharacterPlacement({ panel: panel(), aspect: 1, vertical: 'upper', panels: g6Panels });
    const lower = planCharacterPlacement({ panel: panel(), aspect: 1, vertical: 'lower', panels: g6Panels });
    expect(upper.face.v).toBeGreaterThan(lower.face.v);
  });
});

describe('主色带：跨缝检测与搭接', () => {
  it('从后门扫到前脸会跨 1 条缝，并提示按跨缝拆片', () => {
    const plan = planBand({ surface: 'left', from: 0.2, to: 0.95, panels: g6Panels });
    expect(plan.seamCount).toBe(1);
    // 缝是左后门 [0.26,0.56] 与左前门 [0.59,0.97] 之间的真实空隙 [0.56,0.59]，中点 0.575
    expect(plan.seamPositions[0]).toBeCloseTo(0.575);
    expect(plan.notes.join()).toContain('跨缝拆片');
    // 跨缝时两侧各留 0.02 搭接
    expect(plan.face.width).toBeCloseTo(0.75 + 0.04);
  });

  it('只到板件边界不算跨缝（真实空隙才算）', () => {
    // 0.26 是左后门的板件边界，但那里没有缝
    const plan = planBand({ surface: 'left', from: 0.26, to: 0.9, panels: g6Panels });
    expect(plan.seamCount).toBe(1);
    expect(plan.seamPositions).not.toContain(0.26);
  });

  it('不跨缝时宽度就是起止差，且提示可直接出图', () => {
    const plan = planBand({ surface: 'left', from: 0.62, to: 0.94, panels: g6Panels });
    expect(plan.seamCount).toBe(0);
    expect(plan.face.width).toBeCloseTo(0.32);
    expect(plan.notes.join()).toContain('未跨缝');
  });

  it('带宽中心默认在腰线以下（v 为负）', () => {
    const plan = planBand({ surface: 'left', from: 0.1, to: 0.9, panels: g6Panels });
    expect(plan.face.v).toBeLessThan(0);
  });
});

describe('散点底纹：可复现', () => {
  it('同一 seed 两次生成完全一致', () => {
    const a = planScatter({ count: 8, seed: 42 });
    const b = planScatter({ count: 8, seed: 42 });
    expect(a).toEqual(b);
  });

  it('不同 seed 生成不同落点', () => {
    const a = planScatter({ count: 8, seed: 1 });
    const b = planScatter({ count: 8, seed: 2 });
    expect(a).not.toEqual(b);
  });

  it('落点落在指定区域内，且满足最小间距', () => {
    const items = planScatter({
      count: 6,
      seed: 7,
      region: { s0: 0.2, s1: 0.8, t0: 0.6, t1: 0.9 },
      minDistance: 0.1,
    });
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      const s = item.u + 0.5;
      const t = 0.5 - item.v;
      expect(s).toBeGreaterThanOrEqual(0.2 - 1e-9);
      expect(s).toBeLessThanOrEqual(0.8 + 1e-9);
      expect(t).toBeGreaterThanOrEqual(0.6 - 1e-9);
      expect(t).toBeLessThanOrEqual(0.9 + 1e-9);
    }
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const du = items[i].u - items[j].u;
        const dv = items[i].v - items[j].v;
        expect(Math.hypot(du, dv)).toBeGreaterThanOrEqual(0.1 - 1e-9);
      }
    }
  });
});
