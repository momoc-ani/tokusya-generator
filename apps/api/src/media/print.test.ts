import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DesignDoc, VehicleSpec } from '@tokusya/shared';

// 必须在导入 print 之前指向临时数据目录，避免污染项目 data/
process.env.TOKUSYA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tokusya-print-test-'));

let mod: typeof import('./print');
let vehicle: VehicleSpec;

function baseDesign(overrides: Partial<DesignDoc> = {}): DesignDoc {
  return {
    id: 'dsg_test',
    name: '测试稿',
    vehicleId: vehicle?.id ?? 'test-vehicle',
    paint: { color: '#ffffff', metalness: 0.2, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.1 },
    decals: [],
    anchors: [],
    camera: { yaw: 0, pitch: 0, distance: 8 },
    print: {
      paper: 'A1',
      orientation: 'landscape',
      anchorMarginMm: 14,
      calibrationMm: 100,
      scaleFactor: 1,
      bleedMm: 0,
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

beforeAll(async () => {
  mod = await import('./print');
  vehicle = {
    id: 'test-vehicle',
    name: '测试车',
    subtitle: 'unit test',
    license: 'test',
    kind: 'procedural',
    targetLength: 4.4,
    rotationY: 0,
    bodyMeshes: ['body'],
    dimensions: { length: 4400, width: 2000, height: 1500, wheelbase: 2800 },
    surfaces: {
      hood: { normal: [0, 1, 0], extent: [1.26, 1.23], probe: { origin: [0.5, 1.2, 0.8], dir: [0, -1, 0] } },
      roof: { normal: [0, 1, 0], extent: [1.09, 1.42], probe: { origin: [0.5, 1.6, 0.46], dir: [0, -1, 0] } },
      left: { normal: [-1, 0, 0], extent: [2.66, 0.75], probe: { origin: [-0.5, 0.45, 0.5], dir: [1, 0, 0] } },
      right: { normal: [1, 0, 0], extent: [2.66, 0.75], probe: { origin: [1.5, 0.45, 0.5], dir: [-1, 0, 0] } },
      front: { normal: [0, 0, 1], extent: [1.57, 0.45], probe: { origin: [0.5, 0.42, 1.6], dir: [0, 0, -1] } },
      rear: { normal: [0, 0, -1], extent: [1.57, 0.42], probe: { origin: [0.5, 0.46, -0.5], dir: [0, 0, 1] } },
    },
    views: { front: [0, 0.14, 1], side: [1, 0.1, 0], top: [0, 1, 0.0001], rear: [0, 0.14, -1] },
  } as VehicleSpec;
});

describe('可印面收集', () => {
  it('只有笔画时也要出该面的图（此前只收集贴花，导出的是机盖）', () => {
    const design = baseDesign({
      paintLayers: [
        {
          id: 'lyr_left',
          surface: 'left',
          visible: true,
          opacity: 1,
          strokes: [{ id: 's1', tool: 'brush', color: '#ff4fa3', width: 0.03, opacity: 1, points: [[0.3, 0.4], [0.5, 0.5]] }],
        },
      ],
    });

    expect(mod.printableSurfaces(design)).toEqual(['left']);
  });

  it('贴花、笔画、刀线取并集，隐藏层与空笔画不计入', () => {
    const design = baseDesign({
      decals: [
        {
          id: 'd1', name: '贴花', url: '/files/x.png', surface: 'hood',
          u: 0, v: 0, width: 0.5, height: 0.5, rotation: 0, opacity: 1,
          blend: 'normal', flipX: false, visible: true,
        },
      ],
      paintLayers: [
        { id: 'l1', surface: 'left', visible: true, opacity: 1, strokes: [{ id: 's', tool: 'brush', color: '#000', width: 0.02, opacity: 1, points: [[0.1, 0.1]] }] },
        { id: 'l2', surface: 'right', visible: true, opacity: 1, strokes: [] },
        { id: 'l3', surface: 'roof', visible: false, opacity: 1, strokes: [{ id: 's', tool: 'brush', color: '#000', width: 0.02, opacity: 1, points: [[0.1, 0.1]] }] },
      ],
      cutPaths: [{ id: 'c1', surface: 'rear', label: '', closed: false, points: [[0.1, 0.1], [0.2, 0.2]], color: '#e5322d' }],
    });

    expect(new Set(mod.printableSurfaces(design))).toEqual(new Set(['hood', 'left', 'rear']));
  });
});

describe('面尺寸与设备补偿', () => {
  it('实测尺寸 × 曲面系数 ÷ 拉伸系数', () => {
    const design = baseDesign({ surfaceSizes: { left: { widthMm: 2680, heightMm: 840 } }, surfaceCurvature: { left: 6 } });
    design.print.materialStretchPct = 3;

    const size = mod.surfaceSize(design, vehicle, 'left');
    expect(size.widthMm).toBeCloseTo((2680 * 1.06) / 1.03, 1);
    expect(size.heightMm).toBeCloseTo((840 * 1.06) / 1.03, 1);
    expect(size.curvaturePct).toBe(6);
    expect(size.measured).toBe(true);
  });

  it('设备补偿（scaleFactor）要落到 1:1 分块的实际出图尺寸', async () => {
    const design = baseDesign({
      surfaceSizes: { left: { widthMm: 2680, heightMm: 840 } },
      paintLayers: [
        { id: 'l1', surface: 'left', visible: true, opacity: 1, strokes: [{ id: 's', tool: 'brush', color: '#000', width: 0.02, opacity: 1, points: [[0.2, 0.2], [0.4, 0.4]] }] },
      ],
    });
    design.print.scaleFactor = 1.1;

    const manifest = await mod.exportTiledSheets(design, vehicle, 'A1');
    const sheet = manifest.surfaces[0];

    expect(sheet.surface).toBe('left');
    expect(sheet.realWidthMm).toBe(2680);
    expect(sheet.outputWidthMm).toBe(Math.round(2680 * 1.1));
    expect(sheet.deviceScale).toBe(1.1);
    expect(sheet.tiles.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(process.env.TOKUSYA_DATA_DIR!, 'prints')));
  });
});