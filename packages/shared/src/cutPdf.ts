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
};

export const SPOT_COLOR_NAME = 'CutContour';
const MM_TO_PT = 72 / 25.4;

const num = (v: number) => (Math.round(v * 1000) / 1000).toString();
/** 内容流只有 ASCII（路径数字与操作符），latin1 字节数即字符数 */
const latin1Length = (text: string) => text.length;
const pt = (mm: number) => num(mm * MM_TO_PT);

/** 左上原点的毫米坐标 → PDF 左下原点的点坐标 */
const toPdf = (xMm: number, yMm: number, pageHeightMm: number): [string, string] => [
  pt(xMm),
  pt(pageHeightMm - yMm),
];

function pageContent(page: CutPage): string {
  const ops: string[] = [
    // stroking 颜色设为专色 CS0 的 100% 网点
    'q',
    '0.6 w',
    '1 J',
    '1 j',
    `/CS0 cs`,
    '1 SCN',
  ];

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

export function buildCutPdf(pages: CutPage[]): string {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length; // 1-based 对象号
  };

  // 先占位：1 目录、2 页树，之后每页两个对象，最后两个是色彩空间与色调转换函数
  const catalogId = add(''); // 1
  const pagesId = add(''); // 2

  const pageIds: number[] = [];
  for (const page of pages) {
    const content = pageContent(page);
    const contentId = add(`<< /Length ${latin1Length(content)} >>\nstream\n${content}\nendstream`);
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pt(page.widthMm)} ${pt(page.heightMm)}] ` +
        `/Resources << /ColorSpace << /CS0 ${0} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  // 专色：Separation /CutContour，DeviceCMYK 替代色，100% = 洋红
  const fnId = add(
    '<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 1 0 0] /N 1 >>',
  );
  const csId = add(`[ /Separation /${SPOT_COLOR_NAME} /DeviceCMYK ${fnId} 0 R ]`);

  // 回填 CS0 的真实对象号
  for (let i = 0; i < pageIds.length; i++) {
    objects[pageIds[i] - 1] = objects[pageIds[i] - 1].replace('/CS0 0 0 R', `/CS0 ${csId} 0 R`);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(latin1Length(out));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefAt = latin1Length(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return out;
}

/** 自检：从生成的字节里读出专色名、页数与页面尺寸，用来证明刀线真的进了专色通道 */
export function inspectCutPdf(pdf: string): {
  separation: boolean;
  spotName: string | null;
  pages: number;
  mediaBoxMm: Array<[number, number]>;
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
  return { separation: !!spot, spotName: spot?.[1] ?? null, pages: pageCount, mediaBoxMm };
}
