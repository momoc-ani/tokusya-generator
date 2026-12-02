/**
 * 刀线 PDF：把刀线写成真正的专色通道（Separation /CutContour），
 * 而不是画面上一条粉色的线——印厂的割字机只认专色通道。
 *
 * 只用手写 PDF 语法，不引第三方库：版面是纯矢量路径，够用且可逐字节验证。
 */

export type CutPage = {
  /** 纸张宽高（毫米） */
  widthMm: number;
  heightMm: number;
  /** 刀线矩形（毫米，左上原点）：板件裁切范围 */
  rects: Array<{ x: number; y: number; w: number; h: number }>;
  /** 手画刀线折线（毫米，左上原点） */
  polylines: Array<Array<[number, number]>>;
  /**
   * 图案底图（JPEG 字节），铺满整页；缺省则只出刀线。
   * colorSpace 决定图像 XObject 的色彩空间：
   * 印刷链路用 DeviceCMYK（业界惯例，Acrobat / RIP 都这么嵌），
   * DeviceRGB 只用于屏幕预览稿。
   */
  image?: {
    jpeg: Uint8Array;
    pxW: number;
    pxH: number;
    colorSpace?: 'DeviceRGB' | 'DeviceCMYK';
  };
  /** 刀线描边宽度（pt，默认 1.2 ≈ 0.42mm）；割字机认路径几何，线宽只影响观感 */
  strokeWidthPt?: number;
};

export const SPOT_COLOR_NAME = 'CutContour';
/**
 * CMYK 位图在 PDF 里的 Decode 数组。
 *
 * JPEG 的 CMYK 数据按 Adobe 约定存储（0 = 满墨），而 PDF 的 DeviceCMYK 语义是
 * 0 = 无墨，两者相反，必须用这个数组翻过来。
 * 实测：不加这个数组，CoreGraphics 与 PDFium 都会把整幅图渲染成黑色；
 * 加上之后两个引擎的取色都正确。
 */
export const CMYK_JPEG_DECODE = '[1 0 1 0 1 0 1 0]';
const MM_TO_PT = 72 / 25.4;

const num = (v: number) => (Math.round(v * 1000) / 1000).toString();
/** 内容流只有 ASCII（路径数字与操作符），latin1 字节数即字符数 */
const latin1Length = (text: string) => text.length;

/** 字符串 → 单字节数组（shared 同时给浏览器用，不能用 Node 的 Buffer） */
function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
const pt = (mm: number) => num(mm * MM_TO_PT);

/** 左上原点的毫米坐标 → PDF 左下原点的点坐标 */
const toPdf = (xMm: number, yMm: number, pageHeightMm: number): [string, string] => [
  pt(xMm),
  pt(pageHeightMm - yMm),
];

function pageContent(page: CutPage): string {
  const ops: string[] = ['q'];
  if (page.image) {
    // 底图铺满整页：图像用户单位 = 页面 pt
    ops.push(`${pt(page.widthMm)} 0 0 ${pt(page.heightMm)} 0 0 cm`, '/Im0 Do', 'Q', 'q');
  }
  // 1.2pt ≈ 0.42mm：屏幕上能看见，作为裁切路径也不影响割字机（认的是路径几何）
  ops.push(`${num(page.strokeWidthPt ?? 1.2)} w`, '1 J', '1 j', '/CS0 cs', '1 SCN');

  for (const rect of page.rects) {
    const [x, y] = toPdf(rect.x, rect.y + rect.h, page.heightMm); // 左下角
    ops.push(`${x} ${y} ${pt(rect.w)} ${pt(rect.h)} re`);
  }

  for (const line of page.polylines) {
    if (line.length < 2) continue;
    const [x0, y0] = toPdf(line[0][0], line[0][1], page.heightMm);
    ops.push(`${x0} ${y0} m`);
    for (const [x, y] of line.slice(1)) {
      const [px, py] = toPdf(x, y, page.heightMm);
      ops.push(`${px} ${py} l`);
    }
    ops.push('h');
  }

  ops.push('S', 'Q');
  return ops.join('\n');
}

/** 生成 PDF 字节：图案（若有）+ 专色刀线同页 */
export function buildCutPdfBuffer(pages: CutPage[]): Uint8Array {
  // 先排对象号：1 目录、2 页树，每页 [内容, 页面, 图像?]，最后是色彩空间与色调函数
  let nextId = 3;
  const plan = pages.map((page) => {
    const contentId = nextId++;
    const pageId = nextId++;
    const imageId = page.image ? nextId++ : null;
    return { contentId, pageId, imageId };
  });
  const csId = nextId++;
  const fnId = nextId++;
  const total = nextId - 1;

  const objects: Uint8Array[] = new Array(total);
  const put = (id: number, body: Uint8Array | string) => {
    objects[id - 1] = typeof body === 'string' ? latin1Bytes(body) : body;
  };

  put(1, '<< /Type /Catalog /Pages 2 0 R >>');
  put(
    2,
    `<< /Type /Pages /Kids [${plan.map((p) => `${p.pageId} 0 R`).join(' ')}] /Count ${plan.length} >>`,
  );

  pages.forEach((page, index) => {
    const { contentId, pageId, imageId } = plan[index];
    const content = latin1Bytes(pageContent(page));
    put(contentId, concatBytes([latin1Bytes(`<< /Length ${content.length} >>\nstream\n`), content, latin1Bytes('\nendstream')]));

    const xobject = imageId ? ` /XObject << /Im0 ${imageId} 0 R >>` : '';
    put(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(page.widthMm)} ${pt(page.heightMm)}] ` +
        `/Resources << /ColorSpace << /CS0 ${csId} 0 R >>${xobject} >> /Contents ${contentId} 0 R >>`,
    );

    if (imageId && page.image) {
      // 图像的色彩空间写在 XObject 上，与页面资源里的专色无关
      const imageSpace = page.image.colorSpace ?? 'DeviceRGB';
      // CMYK 位图必须配 Decode 翻转 Adobe 约定的墨值，否则整幅图渲染成黑色
      const decode = imageSpace === 'DeviceCMYK' ? ` /Decode ${CMYK_JPEG_DECODE}` : '';
      const head = latin1Bytes(
        `<< /Type /XObject /Subtype /Image /Width ${page.image.pxW} /Height ${page.image.pxH} ` +
          `/ColorSpace /${imageSpace} /BitsPerComponent 8 /Filter /DCTDecode${decode} /Length ${page.image.jpeg.length} >>\nstream\n`,
      );
      put(imageId, concatBytes([head, page.image.jpeg, latin1Bytes('\nendstream')]));
    }
  });

  // 专色：Separation /CutContour，DeviceCMYK 替代色，100% = 洋红
  put(fnId, '<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 1 0 0] /N 1 >>');
  put(csId, `[ /Separation /${SPOT_COLOR_NAME} /DeviceCMYK ${fnId} 0 R ]`);

  const chunks: Uint8Array[] = [latin1Bytes('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n')];
  let offset = chunks[0].length;
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const obj = concatBytes([latin1Bytes(`${index + 1} 0 obj\n`), body, latin1Bytes('\nendobj\n')]);
    chunks.push(obj);
    offset += obj.length;
  });

  const xrefAt = offset;
  let xref = `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) xref += `${String(o).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  chunks.push(latin1Bytes(xref));

  return concatBytes(chunks);
}

/** 字符串视图（无图案时用；有 JPEG 二进制时请用 buildCutPdfBuffer） */
export function buildCutPdf(pages: CutPage[]): string {
  const bytes = buildCutPdfBuffer(pages);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** 自检：从生成的字节里读出专色名、页数、页面尺寸与图像色彩空间，用来证明刀线进了专色通道、图案是 CMYK */
export function inspectCutPdf(pdf: string): {
  separation: boolean;
  spotName: string | null;
  pages: number;
  mediaBoxMm: Array<[number, number]>;
  /** 图像 XObject 用到的色彩空间（按出现顺序） */
  imageColorSpaces: string[];
  /** 是否还残留 DeviceRGB 图像（印刷稿不该有） */
  hasDeviceRgb: boolean;
} {
  const spot = /\/Separation\s*\/([A-Za-z0-9_]+)/.exec(pdf);
  const pageCount = (pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  const mediaBoxMm: Array<[number, number]> = [];
  const boxRe = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g;
  let m: RegExpExecArray | null;
  while ((m = boxRe.exec(pdf))) {
    mediaBoxMm.push([
      Math.round((Number(m[1]) / MM_TO_PT) * 10) / 10,
      Math.round((Number(m[2]) / MM_TO_PT) * 10) / 10,
    ]);
  }
  const imageColorSpaces: string[] = [];
  const spaceRe = /\/ColorSpace\s*\/(Device[A-Za-z]+|ICCBased|CalRGB|Gray)/g;
  let s: RegExpExecArray | null;
  while ((s = spaceRe.exec(pdf))) {
    if (!imageColorSpaces.includes(s[1])) imageColorSpaces.push(s[1]);
  }
  return {
    separation: !!spot,
    spotName: spot?.[1] ?? null,
    pages: pageCount,
    mediaBoxMm,
    imageColorSpaces,
    hasDeviceRgb: imageColorSpaces.includes('DeviceRGB'),
  };
}
