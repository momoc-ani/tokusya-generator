import fs from 'node:fs';
import path from 'node:path';
import {
  type Decal,
  type DesignDoc,
  type PrintManifest,
  type PrintSheet,
  type SurfaceId,
  type VehicleSpec,
  SURFACE_LABELS,
} from '@tokusya/shared';
import { DATA_DIR, MEDIA_DIR, newId } from '../store';

const PRINT_DIR = path.join(DATA_DIR, 'prints');

const PAPER_MM: Record<string, { w: number; h: number }> = {
  'A3-landscape': { w: 420, h: 297 },
  'A3-portrait': { w: 297, h: 420 },
  'A4-landscape': { w: 297, h: 210 },
  'A4-portrait': { w: 210, h: 297 },
};

const MARGIN = 12;
const HEADER = 30;
const FOOTER = 26;

const FONT = "-apple-system, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

function esc(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function mimeFor(ext: string) {
  switch (ext) {
    case 'svg':
      return 'image/svg+xml';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    default:
      return 'image/png';
  }
}

async function embedImage(url: string): Promise<string | null> {
  try {
    let buf: Buffer;
    let ext: string;
    if (url.startsWith('/files/')) {
      const abs = path.resolve(MEDIA_DIR, url.replace('/files/', ''));
      if (!abs.startsWith(MEDIA_DIR) || !fs.existsSync(abs)) return null;
      buf = fs.readFileSync(abs);
      ext = path.extname(abs).slice(1).toLowerCase();
    } else if (url.startsWith('data:')) {
      return url;
    } else if (/^https?:\/\//i.test(url)) {
      const res = await fetch(url);
      if (!res.ok) return null;
      buf = Buffer.from(await res.arrayBuffer());
      ext = (url.split('.').pop() ?? 'png').split('?')[0].toLowerCase();
    } else {
      return null;
    }
    return `data:${mimeFor(ext)};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export function paperSize(design: DesignDoc) {
  const key = `${design.print.paper}-${design.print.orientation}`;
  return PAPER_MM[key] ?? PAPER_MM['A3-landscape'];
}

export function computeSheetFrame(
  design: DesignDoc,
  vehicle: VehicleSpec,
  surface: SurfaceId,
): { paperW: number; paperH: number; artW: number; artH: number; realWmm: number; realHmm: number; scale: number; anchorSpacingMm: number } {
  const paper = paperSize(design);
  const usableW = paper.w - MARGIN * 2;
  const usableH = paper.h - MARGIN * 2 - HEADER - FOOTER;
  const spec = vehicle.surfaces[surface];
  const realWmm = spec.extent[0] * 1000;
  const realHmm = spec.extent[1] * 1000;
  const raw = Math.min(1, usableW / realWmm, usableH / realHmm) * design.print.scaleFactor;
  const scale = Math.max(0.02, Math.min(1, raw));
  const anchorSpacingMm = 0.92 * realWmm * scale;
  return {
    paperW: paper.w,
    paperH: paper.h,
    artW: realWmm * scale,
    artH: realHmm * scale,
    realWmm,
    realHmm,
    scale,
    anchorSpacingMm,
  };
}

async function renderSheetSvg(
  design: DesignDoc,
  vehicle: VehicleSpec,
  surface: SurfaceId,
  code: string,
): Promise<string> {
  const frame = computeSheetFrame(design, vehicle, surface);
  const paper = paperSize(design);
  const artX = (paper.w - frame.artW) / 2;
  const artY = MARGIN + HEADER + (paper.h - MARGIN * 2 - HEADER - FOOTER - frame.artH) / 2;
  const decals = design.decals.filter((d) => d.surface === surface && d.visible);
  const anchors = design.anchors.filter((a) => a.surface === surface);
  const spacingLabel = `${frame.anchorSpacingMm.toFixed(1)} mm`;
  const scaleLabel = frame.scale >= 0.999 ? '1:1' : `1:${(1 / frame.scale).toFixed(1)}`;

  const decalMarkup: string[] = [];
  let index = 0;
  for (const decal of decals) {
    index += 1;
    const data = await embedImage(decal.url);
    const w = decal.width * frame.artW;
    const h = decal.height * frame.artH;
    const cx = artX + frame.artW / 2 + decal.u * frame.artW;
    const cy = artY + frame.artH / 2 - decal.v * frame.artH;
    const x = cx - w / 2;
    const y = cy - h / 2;
    const rot = -decal.rotation;
    const flip = decal.flipX ? ` scale(-1,1)` : '';
    if (data) {
      decalMarkup.push(
        `<g transform="rotate(${rot.toFixed(2)} ${cx.toFixed(2)} ${cy.toFixed(2)})" opacity="${decal.opacity}">
           <g transform="translate(${cx.toFixed(2)} ${cy.toFixed(2)})${flip} translate(${(-cx).toFixed(2)} ${(-cy).toFixed(2)})">
             <image x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}"
               preserveAspectRatio="none" href="${data}" xlink:href="${data}"/>
           </g>
           <rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}"
             fill="none" stroke="#8a8f98" stroke-width="0.25" stroke-dasharray="1.5 1.5"/>
           <g transform="translate(${x.toFixed(2)} ${y.toFixed(2)})">
             <circle cx="4" cy="4" r="4" fill="#111318" opacity="0.75"/>
             <text x="4" y="5.4" font-size="4.4" fill="#ffffff" text-anchor="middle" font-family="${FONT}">${index}</text>
           </g>
         </g>`,
      );
    } else {
      decalMarkup.push(
        `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}"
           fill="none" stroke="#c0392b" stroke-width="0.6" stroke-dasharray="3 2"/>
         <text x="${cx.toFixed(2)}" y="${cy.toFixed(2)}" font-size="4" fill="#c0392b" text-anchor="middle" font-family="${FONT}">
           图案缺失：${esc(decal.name)}
         </text>`,
      );
    }
  }

  const anchorMarkup = anchors
    .map((a) => {
      const x = artX + frame.artW / 2 + a.u * frame.artW;
      const y = artY + frame.artH / 2 - a.v * frame.artH;
      const r = 4;
      const arm = 7;
      return `<g>
        <circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r}" fill="none" stroke="#111318" stroke-width="0.4"/>
        <line x1="${(x - arm).toFixed(2)}" y1="${y.toFixed(2)}" x2="${(x + arm).toFixed(2)}" y2="${y.toFixed(2)}" stroke="#111318" stroke-width="0.4"/>
        <line x1="${x.toFixed(2)}" y1="${(y - arm).toFixed(2)}" x2="${x.toFixed(2)}" y2="${(y + arm).toFixed(2)}" stroke="#111318" stroke-width="0.4"/>
        <line x1="${(x - 2.2).toFixed(2)}" y1="${(y - 2.2).toFixed(2)}" x2="${(x + 2.2).toFixed(2)}" y2="${(y + 2.2).toFixed(2)}" stroke="#111318" stroke-width="0.4"/>
        <line x1="${(x - 2.2).toFixed(2)}" y1="${(y + 2.2).toFixed(2)}" x2="${(x + 2.2).toFixed(2)}" y2="${(y - 2.2).toFixed(2)}" stroke="#111318" stroke-width="0.4"/>
        <text x="${(x + 6).toFixed(2)}" y="${(y - 6).toFixed(2)}" font-size="5.6" font-weight="700" fill="#111318" font-family="${FONT}">${esc(a.label)}</text>
        <text x="${(x + 6).toFixed(2)}" y="${(y + 8).toFixed(2)}" font-size="3.2" fill="#4a5058" font-family="${FONT}">
          ${(a.u * frame.realWmm).toFixed(0)}, ${(a.v * frame.realHmm).toFixed(0)}
        </text>
      </g>`;
    })
    .join('');

  const anchorA = anchors.find((a) => a.label === 'A');
  const anchorB = anchors.find((a) => a.label === 'B');
  const dimLine =
    anchorA && anchorB
      ? (() => {
          const x1 = artX + frame.artW / 2 + anchorA.u * frame.artW;
          const x2 = artX + frame.artW / 2 + anchorB.u * frame.artW;
          const y = artY + frame.artH / 2 - anchorA.v * frame.artH + 11;
          return `<g>
            <line x1="${x1.toFixed(2)}" y1="${y.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y.toFixed(2)}" stroke="#0b64d0" stroke-width="0.35"/>
            <line x1="${x1.toFixed(2)}" y1="${(y - 1.6).toFixed(2)}" x2="${x1.toFixed(2)}" y2="${(y + 1.6).toFixed(2)}" stroke="#0b64d0" stroke-width="0.5"/>
            <line x1="${x2.toFixed(2)}" y1="${(y - 1.6).toFixed(2)}" x2="${x2.toFixed(2)}" y2="${(y + 1.6).toFixed(2)}" stroke="#0b64d0" stroke-width="0.5"/>
            <text x="${((x1 + x2) / 2).toFixed(2)}" y="${(y - 2).toFixed(2)}" font-size="5" fill="#0b64d0" text-anchor="middle" font-family="${FONT}">
              A–B ${spacingLabel}（打印校验基准）
            </text>
          </g>`;
        })()
      : '';

  const rulerY = paper.h - MARGIN - 10;
  const rulerX = MARGIN;
  const rulerTicks: string[] = [];
  for (let mm = 0; mm <= design.print.calibrationMm; mm += 10) {
    const x = rulerX + mm;
    const tall = mm % 50 === 0;
    rulerTicks.push(
      `<line x1="${x}" y1="${rulerY}" x2="${x}" y2="${rulerY - (tall ? 5 : 2.5)}" stroke="#111318" stroke-width="0.3"/>`,
    );
    if (tall)
      rulerTicks.push(
        `<text x="${x}" y="${rulerY - 6.4}" font-size="3" fill="#4a5058" text-anchor="middle" font-family="${FONT}">${mm}</text>`,
      );
  }

  const decalList = decals
    .map((d: Decal, i: number) => {
      const w = (d.width * frame.realWmm).toFixed(0);
      const h = (d.height * frame.realHmm).toFixed(0);
      return `${i + 1}. ${d.name}（${w}×${h} mm）`;
    })
    .join('　　');

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
    width="${paper.w}mm" height="${paper.h}mm" viewBox="0 0 ${paper.w} ${paper.h}">
    <defs>
      <clipPath id="artclip"><rect x="${artX}" y="${artY}" width="${frame.artW}" height="${frame.artH}"/></clipPath>
      <pattern id="grid" width="10" height="10" patternUnits="userSpaceOnUse">
        <path d="M10 0 L0 0 0 10" fill="none" stroke="#e6e8ec" stroke-width="0.2"/>
      </pattern>
    </defs>
    <rect x="0" y="0" width="${paper.w}" height="${paper.h}" fill="#ffffff"/>

    <g font-family="${FONT}">
      <text x="${MARGIN}" y="${MARGIN + 8}" font-size="7" font-weight="700" fill="#111318">
        ${esc(vehicle.name)} · ${esc(SURFACE_LABELS[surface])} 贴花打印模板
      </text>
      <text x="${MARGIN}" y="${MARGIN + 15}" font-size="3.6" fill="#4a5058">
        设计稿：${esc(design.name)}　输出比例：${scaleLabel}　车身面尺寸：${frame.realWmm.toFixed(0)} × ${frame.realHmm.toFixed(0)} mm　纸面画幅：${frame.artW.toFixed(1)} × ${frame.artH.toFixed(1)} mm
      </text>
      <text x="${MARGIN}" y="${MARGIN + 20.5}" font-size="3.6" fill="#4a5058">
        校验码：${code}　锚点 A–B 理论间距：${spacingLabel}　打印日期：${new Date().toLocaleDateString('zh-CN')}
      </text>
      <text x="${paper.w - MARGIN}" y="${MARGIN + 8}" font-size="3.4" fill="#c0392b" text-anchor="end">
        按 100%（实际大小）打印，禁止「适应页面」
      </text>

      <rect x="${artX}" y="${artY}" width="${frame.artW}" height="${frame.artH}" fill="url(#grid)"
        stroke="#111318" stroke-width="0.5"/>
      <g clip-path="url(#artclip)">
        ${decalMarkup.join('\n')}
      </g>

      ${anchorMarkup}
      ${dimLine}

      <line x1="${artX}" y1="${artY + frame.artH / 2}" x2="${artX + frame.artW}" y2="${artY + frame.artH / 2}"
        stroke="#c9ccd4" stroke-width="0.25" stroke-dasharray="6 3"/>

      <g>
        ${rulerTicks.join('')}
        <text x="${rulerX + design.print.calibrationMm + 6}" y="${rulerY - 1}" font-size="3.2" fill="#4a5058" font-family="${FONT}">
          ${design.print.calibrationMm} mm 校验标尺（用直尺量此段）
        </text>
      </g>

      <text x="${MARGIN}" y="${paper.h - MARGIN - 3}" font-size="3.1" fill="#4a5058">
        ${esc(decalList || '本面无贴花')}
      </text>
      <text x="${MARGIN}" y="${paper.h - MARGIN}" font-size="2.9" fill="#6b7280">
        校验步骤：① 100% 打印并量取 A–B 锚点间距；② 在「打印校验」填入实测值，系统补偿比例；③ 贴装时用锚点 A/B/C/D 对准车身基准。
      </text>
    </g>
  </svg>`;
}

export async function exportPrintSheets(design: DesignDoc, vehicle: VehicleSpec): Promise<PrintManifest> {
  fs.mkdirSync(PRINT_DIR, { recursive: true });
  const code = `TK-${newId('').slice(0, 8).toUpperCase()}`;
  const surfaces = Array.from(new Set(design.decals.filter((d) => d.visible).map((d) => d.surface)));
  const warnings: string[] = [];
  const sheets: PrintSheet[] = [];

  if (surfaces.length === 0) warnings.push('当前设计稿还没有贴花，打印模板只有锚点与标尺。');

  for (const surface of surfaces) {
    const frame = computeSheetFrame(design, vehicle, surface);
    if (frame.scale < 0.35) {
      warnings.push(`${SURFACE_LABELS[surface]} 输出比例 ${(1 / frame.scale).toFixed(1)}:1，整面已缩到 A${design.print.paper.slice(1)}，实车贴装建议按分块打印或改用大幅面设备。`);
    }
    const svg = await renderSheetSvg(design, vehicle, surface, `${code}-${surface.toUpperCase()}`);
    const fileName = `${code}-${surface}.svg`;
    fs.writeFileSync(path.join(PRINT_DIR, fileName), svg, 'utf8');
    const anchors = design.anchors.filter((a) => a.surface === surface);
    sheets.push({
      surface,
      surfaceLabel: SURFACE_LABELS[surface],
      realWidthMm: Math.round(frame.realWmm),
      realHeightMm: Math.round(frame.realHmm),
      scale: Number(frame.scale.toFixed(4)),
      anchorSpacingMm: Number(frame.anchorSpacingMm.toFixed(1)),
      anchorLabels: [anchors[0]?.label ?? 'A', anchors[1]?.label ?? 'B'],
      decalCount: design.decals.filter((d) => d.surface === surface && d.visible).length,
      paper: `${design.print.paper} ${design.print.orientation === 'landscape' ? '横向' : '纵向'}`,
      url: `/prints/${fileName}`,
      code: `${code}-${surface.toUpperCase()}`,
    });
  }

  if (sheets.length === 0) {
    // 仍导出一张锚点校验图，方便先做打印机比例校准
    const surface: SurfaceId = 'hood';
    const svg = await renderSheetSvg(design, vehicle, surface, `${code}-CAL`);
    const fileName = `${code}-calibration.svg`;
    fs.writeFileSync(path.join(PRINT_DIR, fileName), svg, 'utf8');
    const frame = computeSheetFrame(design, vehicle, surface);
    sheets.push({
      surface,
      surfaceLabel: '校准页（引擎盖）',
      realWidthMm: Math.round(frame.realWmm),
      realHeightMm: Math.round(frame.realHmm),
      scale: Number(frame.scale.toFixed(4)),
      anchorSpacingMm: Number(frame.anchorSpacingMm.toFixed(1)),
      anchorLabels: ['A', 'B'],
      decalCount: 0,
      paper: `${design.print.paper} ${design.print.orientation === 'landscape' ? '横向' : '纵向'}`,
      url: `/prints/${fileName}`,
      code: `${code}-CAL`,
    });
  }

  return {
    code,
    designId: design.id,
    designName: design.name,
    vehicleName: vehicle.name,
    paper: `${design.print.paper} ${design.print.orientation === 'landscape' ? '横向' : '纵向'}`,
    scaleFactor: design.print.scaleFactor,
    sheets,
    warnings,
  };
}

export function printFileDir() {
  fs.mkdirSync(PRINT_DIR, { recursive: true });
  return PRINT_DIR;
}