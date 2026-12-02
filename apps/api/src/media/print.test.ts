import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { jpegComponentCount, panelCompensation, panelPlacement, type DesignDoc, type VehicleSpec } from '@tokusya/shared';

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
    panelChecks: [],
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
    panels: [
      {
        id: 'front-door-l',
        name: '左前门',
        surface: 'left',
        uRange: [0.03, 0.41],
        vRange: [0.14, 0.86],
        sizeMm: { widthMm: 980, heightMm: 620 },
        referencePoints: [
          { label: '上后角', u: 0.03, v: 0.14 },
          { label: '把手孔', u: 0.24, v: 0.42 },
        ],
      },
    ],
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

describe('板件（车门）出图', () => {
  it('板件范围换算成贴花参数：中心与尺寸', () => {
    const panel = vehicle.panels![0];
    const placement = panelPlacement(panel);

    expect(placement.surface).toBe('left');
    expect(placement.u).toBeCloseTo(-0.28, 6); // (0.03+0.41)/2 - 0.5
    expect(placement.v).toBeCloseTo(0, 6); // 0.5 - (0.14+0.86)/2
    expect(placement.width).toBeCloseTo(0.38, 6);
    expect(placement.height).toBeCloseTo(0.72, 6);
  });

  it('按实测板件尺寸出 1:1，且带 P1–P4 与参考点', async () => {
    const design = baseDesign({ decals: [] });
    design.decals = [
      {
        id: 'd1', name: '角色', url: '/files/builtin/sakura.svg', surface: 'left',
        u: -0.28, v: 0, width: 0.3, height: 0.6, rotation: 0, opacity: 1,
        blend: 'normal', flipX: false, visible: true,
      },
    ];

    const manifest = await mod.exportPanelSheets(design, vehicle);
    const sheet = manifest.panels[0];

    expect(sheet.panelId).toBe('front-door-l');
    expect(sheet.widthMm).toBe(980); // 实测值优先，不按面推算
    expect(sheet.heightMm).toBe(620);
    expect(sheet.scale).toBe(1); // A0 放得下就 1:1
    expect(sheet.paperKey).toContain('A0');

    const svg = fs.readFileSync(
      path.join(process.env.TOKUSYA_DATA_DIR!, 'prints', path.basename(sheet.url)),
      'utf8',
    );
    expect(svg).toContain('P1');
    expect(svg).toContain('P4');
    expect(svg).toContain('上后角');
    expect(svg).toContain('把手孔');
    expect(svg).toContain(`${sheet.widthMm} × ${sheet.heightMm} mm（实测）`);
  });
});


describe('板件试贴回填', () => {
  it('没有回填时用全局出血，有回填时用板件余量并返回偏移', () => {
    const design = baseDesign();
    design.print.bleedMm = 10;
    expect(panelCompensation(design, 'front-door-l')).toMatchObject({
      checked: false,
      bleedMm: 10,
      offsetXMm: 0,
      offsetYMm: 0,
    });

    design.panelChecks = [
      {
        panelId: 'front-door-l',
        offsetXMm: 12,
        offsetYMm: -3.5,
        marginMm: 15,
        photoUrl: '/files/uploads/trial.png',
        checkedAt: '2026-12-01T00:00:00.000Z',
      },
    ];
    expect(panelCompensation(design, 'front-door-l')).toMatchObject({
      checked: true,
      bleedMm: 15,
      offsetXMm: 12,
      offsetYMm: -3.5,
      photoUrl: '/files/uploads/trial.png',
    });
  });

  it('回填进入出图：余量、偏移写进 manifest 与图面文字', async () => {
    const design = baseDesign();
    design.print.bleedMm = 10;
    design.panelChecks = [
      { panelId: 'front-door-l', offsetXMm: 12, offsetYMm: -3.5, marginMm: 15, checkedAt: '2026-12-01T00:00:00.000Z' },
    ];

    const manifest = await mod.exportPanelSheets(design, vehicle);
    const sheet = manifest.panels[0];

    expect(sheet.checked).toBe(true);
    expect(sheet.bleedMm).toBe(15);
    expect(sheet.offsetXMm).toBe(12);
    expect(sheet.offsetYMm).toBe(-3.5);

    const svg = fs.readFileSync(
      path.join(process.env.TOKUSYA_DATA_DIR!, 'prints', path.basename(sheet.url)),
      'utf8',
    );
    expect(svg).toContain('已试贴回填');
    expect(svg).toContain('+12.0');
    expect(svg).toContain('-3.5');
  });
});

describe('照片实测尺寸优先于板件资料', () => {
  it('照片标定过该板件时，板件出图用照片实测宽高', async () => {
    const design = baseDesign({
      photo: {
        mediaId: 'med_photo',
        panelId: 'front-door-l',
        corners: [
          [0.31, 0.45],
          [0.51, 0.45],
          [0.51, 0.73],
          [0.31, 0.73],
        ],
        sizeMm: { widthMm: 980, heightMm: 710 },
      },
    });

    const manifest = await mod.exportPanelSheets(design, vehicle);
    const sheet = manifest.panels.find((p) => p.panelId === 'front-door-l')!;

    // 板件资料写的是 980×620，照片实测 980×710，出图必须跟实测
    expect(sheet.widthMm).toBe(980);
    expect(sheet.heightMm).toBe(710);
  });
});

describe('刀线专色 PDF', () => {
  it('默认图案分辨率 150dpi（远高于旧版 72dpi）', () => {
    expect(mod.PANEL_RASTER_DPI).toBe(150);
  });

  it('每块板件一页，专色名 CutContour，服务端回读自检通过', async () => {
    const manifest = await mod.exportCutPdf(baseDesign(), vehicle, { dpi: 40 });
    expect(manifest.url).toMatch(/\.pdf$/);
    expect(manifest.pages).toHaveLength(vehicle.panels!.length);
    expect(manifest.spot).toEqual({ name: 'CutContour', colorspace: 'Separation', tint: '100%' });
    expect(manifest.verified.separation).toBe(true);
    expect(manifest.verified.spotName).toBe('CutContour');
    expect(manifest.verified.pages).toBe(vehicle.panels!.length);

    const pdf = fs.readFileSync(
      path.join(process.env.TOKUSYA_DATA_DIR!, 'prints', path.basename(manifest.url)),
      'latin1',
    );
    expect(pdf).toContain('[ /Separation /CutContour /DeviceCMYK');
    expect(pdf).toContain('/CS0 cs');
    // 只在矢量内容流里查 RGB 算子：图案是二进制 JPEG，整份文件扫会误报
    const vectorStreams = (pdf.match(/stream\n[\s\S]*?\nendstream/g) ?? []).filter((chunk) =>
      chunk.includes('/CS0 cs'),
    );
    expect(vectorStreams.length).toBeGreaterThan(0);
    for (const chunk of vectorStreams) expect(chunk).not.toMatch(/\bRG\b|\brg\b/);
  });

  it('刀线矩形与板件 SVG 的刀线层完全重合（两张叠放能对齐）', async () => {
    const design = baseDesign();
    const panels = await mod.exportPanelSheets(design, vehicle);
    const cut = await mod.exportCutPdf(design, vehicle, { dpi: 40 });

    const svg = fs.readFileSync(
      path.join(process.env.TOKUSYA_DATA_DIR!, 'prints', path.basename(panels.panels[0].url)),
      'utf8',
    );
    const svgRect = /<g id="cutline"[^>]*>\s*<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg);
    expect(svgRect).not.toBeNull();

    const pdf = fs.readFileSync(
      path.join(process.env.TOKUSYA_DATA_DIR!, 'prints', path.basename(cut.url)),
      'latin1',
    );
    const stream = /stream\n([\s\S]*?)\nendstream/.exec(pdf)![1];
    const m = /([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re/.exec(stream)!;
    const pt2mm = 25.4 / 72;
    const pdfX = Number(m[1]) * pt2mm;
    const pdfY = Number(m[2]) * pt2mm;
    const pdfW = Number(m[3]) * pt2mm;
    const pdfH = Number(m[4]) * pt2mm;
    const pageHmm = cut.pages[0].paperMm[1];

    expect(pdfX).toBeCloseTo(Number(svgRect![1]), 1);
    expect(pageHmm - (pdfY + pdfH)).toBeCloseTo(Number(svgRect![2]), 1);
    expect(pdfW).toBeCloseTo(Number(svgRect![3]), 1);
    expect(pdfH).toBeCloseTo(Number(svgRect![4]), 1);
  });

  it('每页嵌了图案（DCTDecode 图像 XObject），且仍然只有一条专色刀线', async () => {
    const manifest = await mod.exportCutPdf(baseDesign(), vehicle, { dpi: 40 });
    const pdf = fs.readFileSync(
      path.join(process.env.TOKUSYA_DATA_DIR!, 'prints', path.basename(manifest.url)),
      'latin1',
    );
    expect(pdf).toMatch(/\/Subtype \/Image \/Width \d+ \/Height \d+ \/ColorSpace \/DeviceCMYK \/BitsPerComponent 8 \/Filter \/DCTDecode \/Decode \[1 0 1 0 1 0 1 0\]/);
    expect(pdf).not.toContain('/ColorSpace /DeviceRGB');
    expect(pdf).toContain('/XObject << /Im0');
    expect(pdf).toContain('/Im0 Do');
    // 图案里不再画粉色虚线，刀线只以专色存在
    expect(pdf.match(/\/Separation \/CutContour/g)).toHaveLength(1);
    expect(manifest.pages[0].px[0]).toBeGreaterThan(1000);
    expect(manifest.rasterDpi).toBe(40);
  });

  it('图案是真正的 4 通道 CMYK 位图，不是 RGB 改名', async () => {
    const manifest = await mod.exportCutPdf(baseDesign(), vehicle, { dpi: 40 });
    // latin1 是 1 字节 1 字符，字符串下标即字节偏移
    const pdf = fs.readFileSync(
      path.join(process.env.TOKUSYA_DATA_DIR!, 'prints', path.basename(manifest.url)),
      'latin1',
    );
    const head = /\/Filter \/DCTDecode(?: \/Decode \[[^\]]*\])? \/Length (\d+) >>\nstream\n/.exec(pdf);
    expect(head).not.toBeNull();
    const start = head!.index + head![0].length;
    const jpeg = pdf.slice(start, start + Number(head![1]));
    expect(jpegComponentCount(new Uint8Array(Buffer.from(jpeg, 'latin1')))).toBe(4);
  });

  it('manifest 报告色彩空间、ICC 路径与墨量统计', async () => {
    const manifest = await mod.exportCutPdf(baseDesign(), vehicle, { dpi: 40 });
    expect(manifest.imageColorSpace).toBe('DeviceCMYK');
    expect(['system', 'builtin', 'naive']).toContain(manifest.iccProfile);
    expect(manifest.verified.imageColorSpaces).toContain('DeviceCMYK');
    expect(manifest.verified.hasDeviceRgb).toBe(false);
    expect(manifest.ink.pixels).toBeGreaterThan(0);
    expect(manifest.ink.maxPct).toBeGreaterThan(0);
    expect(manifest.ink.maxPct).toBeLessThanOrEqual(400);
    expect(manifest.ink.limitPct).toBe(300);
  });

  it('没有板件资料时给出明确错误，而不是生成空 PDF', async () => {
    const bare = { ...vehicle, panels: [] } as VehicleSpec;
    await expect(mod.exportCutPdf(baseDesign(), bare, { dpi: 40 })).rejects.toThrow(/板件资料/);
  });
});
