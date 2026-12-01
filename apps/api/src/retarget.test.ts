import { describe, expect, it } from 'vitest';
import { getVehicle, retargetDesign, summarizeRetarget, type Decal, type DesignDoc } from '@tokusya/shared';

const g6 = getVehicle('g6-official');
const toy = getVehicle('toycar');

function decal(overrides: Partial<Decal>): Decal {
  return {
    id: 'd1',
    name: '贴花',
    url: '/files/builtin/sakura.svg',
    surface: 'left',
    u: 0,
    v: 0,
    width: 0.3,
    height: 0.4,
    rotation: 0,
    opacity: 1,
    blend: 'normal',
    flipX: false,
    visible: true,
    ...overrides,
  } as Decal;
}

function design(decals: Decal[], overrides: Partial<DesignDoc> = {}): DesignDoc {
  return {
    id: 'dsg_src',
    name: '源稿',
    vehicleId: g6.id,
    paint: { color: '#ffffff', metalness: 0.2, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.1 },
    decals,
    anchors: [],
    camera: { yaw: 0, pitch: 0, distance: 8 },
    panelChecks: [],
    print: {
      paper: 'A0',
      orientation: 'landscape',
      anchorMarginMm: 14,
      calibrationMm: 100,
      scaleFactor: 1,
      bleedMm: 10,
      materialStretchPct: 0,
    },
    wrap: { enabled: false, url: '', scale: 1, offsetX: 0, offsetY: 0, rotation: 0, opacity: 1 },
    surfaceSizes: {},
    surfaceCurvature: {},
    paintLayers: [],
    cutPaths: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as DesignDoc;
}

describe('换车适配 retargetDesign', () => {
  it('固定毫米元素保宽：签名在两车上都是 120mm', () => {
    const g6LeftMm = g6.surfaces.left.extent[0] * 1000;
    // 源稿上的比例字段与 120mm 自洽（fixed-mm 以毫米为准，比例只是渲染用）
    const src = design([
      decal({ name: '签名', sizing: 'fixed-mm', widthMm: 120, heightMm: 34, width: 120 / g6LeftMm, height: 34 / 800 }),
    ]);
    const { design: out, report } = retargetDesign(src, g6, toy);
    const sign = out.decals[0];

    const toyLeftMm = toy.surfaces.left.extent[0] * 1000;
    const before = src.decals[0].width * g6LeftMm;
    const after = sign.width * toyLeftMm;

    expect(Math.round(before)).toBe(120);
    expect(Math.round(after)).toBe(120);
    expect(sign.widthMm).toBe(120);
    expect(sign.width).toBeCloseTo(120 / toyLeftMm, 4);
    expect(report.resizedFixedMm.map((r) => r.decal)).toEqual(['签名']);
  });

  it('跟随面元素保留相对位置与占比', () => {
    const src = design([decal({ name: '角色', u: 0.2, v: -0.1, width: 0.3, height: 0.5, sizing: 'proportional' })]);
    const { design: out, report } = retargetDesign(src, g6, toy);
    const hero = out.decals[0];

    expect(hero.u).toBe(0.2);
    expect(hero.v).toBe(-0.1);
    expect(hero.width).toBe(0.3);
    expect(hero.height).toBe(0.5);
    expect(report.scaled).toEqual(['角色']);
  });

  it('目标车没有对应板件时标 needsAttention，而不是硬塞位置', () => {
    const src = design([decal({ name: '后门编号', panelId: 'rear-door-l', u: 0.59, v: 0.5, width: 0.18, height: 0.34 })]);
    const { design: out, report } = retargetDesign(src, g6, toy);

    expect(out.decals[0].needsAttention).toBe(true);
    expect(out.decals[0].u).toBe(0.59);
    expect(report.missingPanels).toHaveLength(1);
    expect(report.missingPanels[0].panelId).toBe('rear-door-l');
    expect(report.missingPanels[0].reason).toContain('没有 rear-door-l 板件');
    expect(summarizeRetarget(report)).toContain('待人工定位 1 项');
  });

  it('有同名板件时换到该板件中心并清除待定标记', () => {
    const src = design([decal({ name: '门主角', panelId: 'front-door-l', u: 0.2, v: 0.2, width: 0.26, height: 0.62 })]);
    const { design: out, report } = retargetDesign(src, g6, toy);

    const panel = toy.panels!.find((p) => p.id === 'front-door-l')!;
    const centerU = (panel.uRange[0] + panel.uRange[1]) / 2;
    const centerV = (panel.vRange[0] + panel.vRange[1]) / 2;

    expect(out.decals[0].u).toBeCloseTo(centerU, 4);
    expect(out.decals[0].v).toBeCloseTo(centerV, 4);
    expect(out.decals[0].needsAttention).toBe(false);
    expect(out.decals[0].surface).toBe('left');
    expect(report.remappedPanels).toEqual([{ decal: '门主角', panelId: 'front-door-l' }]);
    // 内切后不超出门框
    expect(out.decals[0].width).toBeLessThanOrEqual(panel.uRange[1] - panel.uRange[0]);
  });

  it('换车会清掉原车实测尺寸与试贴回填，并提示重测', () => {
    const src = design([decal({ name: '角色' })], {
      surfaceSizes: { left: { widthMm: 2600, heightMm: 800 } },
      panelChecks: [
        {
          panelId: 'front-door-l',
          offsetXMm: 12,
          offsetYMm: -3.5,
          marginMm: 15,
          checkedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    });
    const { design: out, report } = retargetDesign(src, g6, toy);

    expect(out.vehicleId).toBe('toycar');
    expect(out.surfaceSizes).toEqual({});
    expect(out.panelChecks).toEqual([]);
    expect(report.warnings.join()).toContain('重新量');
    expect(report.warnings.join()).toContain('重新试贴');
  });
});