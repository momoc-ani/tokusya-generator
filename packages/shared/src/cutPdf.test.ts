import { describe, expect, it } from 'vitest';
import { buildCutPdf, CMYK_JPEG_DECODE, inspectCutPdf, SPOT_COLOR_NAME, type CutPage } from './cutPdf';

// 一张 1×1 的假 JPEG（只需要字节存在，写进 PDF 的图像流）
const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]);

const page = (patch: Partial<CutPage> = {}): CutPage => ({
  widthMm: 420,
  heightMm: 297,
  rects: [{ x: 20, y: 40, w: 380, h: 200 }],
  polylines: [],
  ...patch,
});

describe('刀线 PDF 专色通道', () => {
  it('写进 Separation /CutContour，而不是普通 RGB 描边', () => {
    const pdf = buildCutPdf([page()]);
    const info = inspectCutPdf(pdf);
    expect(info.separation).toBe(true);
    expect(info.spotName).toBe('CutContour');
    expect(SPOT_COLOR_NAME).toBe('CutContour');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('内容流用 CS0 专色 + 100% 网点（1 SCN），不含 RGB 颜色操作符', () => {
    const pdf = buildCutPdf([page()]);
    expect(pdf).toContain('/CS0 cs');
    expect(pdf).toContain('1 SCN');
    expect(pdf).not.toMatch(/\bRG\b|\brg\b/);
  });

  it('专色替代色是 100% 洋红（C0 白、C1 M100）', () => {
    const pdf = buildCutPdf([page()]);
    expect(pdf).toContain('/C0 [0 0 0 0]');
    expect(pdf).toContain('/C1 [0 1 0 0]');
    expect(pdf).toContain('/FunctionType 2');
  });

  it('每页一个 Page 对象，MediaBox 与纸张毫米数一致', () => {
    const pdf = buildCutPdf([page(), page({ widthMm: 297, heightMm: 210 })]);
    const info = inspectCutPdf(pdf);
    expect(info.pages).toBe(2);
    expect(info.mediaBoxMm).toEqual([
      [420, 297],
      [297, 210],
    ]);
  });

  it('坐标换算：左上原点的毫米矩形翻到 PDF 左下原点', () => {
    const pdf = buildCutPdf([page({ rects: [{ x: 10, y: 20, w: 100, h: 50 }] })]);
    // 420mm = 1190.551pt，297mm = 841.890pt
    // 矩形左下角 y = 297 - (20 + 50) = 227mm = 643.465pt
    expect(pdf).toContain('28.346 643.465 283.465 141.732 re');
  });

  it('手画刀线转成 m/l 折线并闭合', () => {
    const pdf = buildCutPdf([page({ polylines: [[[0, 0], [10, 0], [10, 10]]] })]);
    expect(pdf).toContain('m\n');
    expect(pdf).toContain(' l\n');
    expect(pdf).toContain('h\nS');
  });

  it('没有页面时也能生成合法空壳，页数为 0', () => {
    const info = inspectCutPdf(buildCutPdf([]));
    expect(info.pages).toBe(0);
    expect(info.separation).toBe(true);
  });

  it('图案声明 DeviceCMYK 时，图像 XObject 写 /ColorSpace /DeviceCMYK', () => {
    const pdf = buildCutPdf([
      page({ image: { jpeg: fakeJpeg, pxW: 10, pxH: 10, colorSpace: 'DeviceCMYK' } }),
    ]);
    expect(pdf).toContain('/ColorSpace /DeviceCMYK');
    expect(pdf).not.toContain('/ColorSpace /DeviceRGB');
    const info = inspectCutPdf(pdf);
    expect(info.imageColorSpaces).toEqual(['DeviceCMYK']);
    expect(info.hasDeviceRgb).toBe(false);
  });

  it('CMYK 位图必须带翻转墨值的 Decode 数组（否则渲染成全黑）', () => {
    const pdf = buildCutPdf([
      page({ image: { jpeg: fakeJpeg, pxW: 10, pxH: 10, colorSpace: 'DeviceCMYK' } }),
    ]);
    expect(pdf).toContain(`/Decode ${CMYK_JPEG_DECODE}`);
    // RGB 位图不需要
    const rgb = buildCutPdf([page({ image: { jpeg: fakeJpeg, pxW: 10, pxH: 10 } })]);
    expect(rgb).not.toContain('/Decode');
  });

  it('没指定色彩空间时保持 DeviceRGB（屏幕预览稿的老行为不变）', () => {
    const pdf = buildCutPdf([page({ image: { jpeg: fakeJpeg, pxW: 10, pxH: 10 } })]);
    const info = inspectCutPdf(pdf);
    expect(info.imageColorSpaces).toEqual(['DeviceRGB']);
    expect(info.hasDeviceRgb).toBe(true);
  });

  it('xref 偏移量能对上对象起始位置（PDF 阅读器不报错的前提）', () => {
    const pdf = buildCutPdf([page()]);
    const startxref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(startxref, startxref + 4)).toBe('xref');
    const firstOffset = Number(/xref\n0 \d+\n0000000000 65535 f \n(\d{10})/.exec(pdf)![1]);
    expect(pdf.slice(firstOffset, firstOffset + 7)).toBe('1 0 obj');
  });
});
