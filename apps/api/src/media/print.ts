import fs from 'node:fs';
import path from 'node:path';
import {
  type Decal,
  type DesignDoc,
  type PrintManifest,
  type PrintSheet,
  panelCompensation,
  type PanelSpec,
  type SurfaceId,
  type VehicleSpec,
  SURFACE_LABELS,
} from '@tokusya/shared';
import { DATA_DIR, MEDIA_DIR, newId } from '../store';
import { panelSizeFor } from '../photo/draft';
import { nestOnRoll } from '@tokusya/shared';
import {
  buildCutPdfBuffer,
  inspectCutPdf,
  SPOT_COLOR_NAME,
  type CutPage,
  type InkStats,
} from '@tokusya/shared';
import { PAGE_CONCURRENCY, PANEL_RASTER_DPI, rasterizeSvgTiled, resolveCmykProfile } from './raster';

// 栅格化实现已挪到 media/raster，这里保留导出，外部引用不用改
export { PANEL_RASTER_DPI, PAGE_CONCURRENCY } from './raster';

import {
  findSeamCrossings,
  panelSeamEdges,
  resolveSeamOverlap,
  seamSide,
  seamsForPanel,
  type SeamCrossing,
} from '@tokusya/shared';

const PRINT_DIR = path.join(DATA_DIR, 'prints');

const PAPER_MM: Record<string, { w: number; h: number }> = {
  'A0-landscape': { w: 1189, h: 841 },
  'A0-portrait': { w: 841, h: 1189 },
  'A1-landscape': { w: 841, h: 594 },
  'A1-portrait': { w: 594, h: 841 },
  'A2-landscape': { w: 594, h: 420 },
  'A2-portrait': { w: 420, h: 594 },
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

/**
 * 可印面：贴花、绘制层笔画、刀线任一存在的面都要出图。
 * 之前只收集贴花，导致「只在左侧画了一笔」导出的是机盖。
 */
export function printableSurfaces(design: DesignDoc): SurfaceId[] {
  const set = new Set<SurfaceId>();
  for (const decal of design.decals ?? []) {
    if (decal.visible) set.add(decal.surface);
  }
  for (const layer of design.paintLayers ?? []) {
    if (layer.visible && layer.strokes?.length) set.add(layer.surface);
  }
  for (const path of design.cutPaths ?? []) {
    if (path.points?.length) set.add(path.surface);
  }
  return [...set];
}

/** 打印用面尺寸：实测优先，其次车模推算；材料拉伸按 1/(1+s) 补偿 */
export function surfaceSize(
  design: DesignDoc,
  vehicle: VehicleSpec,
  surface: SurfaceId,
): { widthMm: number; heightMm: number; measured: boolean; stretchPct: number; curvaturePct: number } {
  const spec = vehicle.surfaces[surface];
  const override = design.surfaceSizes?.[surface];
  const stretchPct = design.print.materialStretchPct ?? 0;
  const curvaturePct = design.surfaceCurvature?.[surface] ?? 0;
  // 曲面展开面积更大 → 先放大；材料受热拉伸 → 再缩小
  const curvature = 1 + curvaturePct / 100;
  const stretch = 1 / (1 + stretchPct / 100);
  const baseW = override?.widthMm ?? spec.extent[0] * 1000;
  const baseH = override?.heightMm ?? spec.extent[1] * 1000;
  return {
    widthMm: baseW * curvature * stretch,
    heightMm: baseH * curvature * stretch,
    measured: !!override,
    stretchPct,
    curvaturePct,
  };
}

export function computeSheetFrame(
  design: DesignDoc,
  vehicle: VehicleSpec,
  surface: SurfaceId,
): { paperW: number; paperH: number; artW: number; artH: number; realWmm: number; realHmm: number; scale: number; anchorSpacingMm: number } {
  const paper = paperSize(design);
  const usableW = paper.w - MARGIN * 2;
  const usableH = paper.h - MARGIN * 2 - HEADER - FOOTER;
  const size = surfaceSize(design, vehicle, surface);
  const realWmm = size.widthMm;
  const realHmm = size.heightMm;
  const raw = Math.min(1, usableW / realWmm, usableH / realHmm) * design.print.scaleFactor;
  const scale = Math.max(0.02, Math.min(1, raw));

  // A–B 间距按真实锚点算，锚点可调后基准必须跟着变；没有锚点才退回 0.92 满幅
  const surfaceAnchors = (design.anchors ?? []).filter((a) => a.surface === surface);
  const anchorA = surfaceAnchors.find((a) => a.label === 'A');
  const anchorB = surfaceAnchors.find((a) => a.label === 'B');
  const spacingRatio = anchorA && anchorB ? Math.abs(anchorA.u - anchorB.u) : 0.92;
  const anchorSpacingMm = spacingRatio * realWmm * scale;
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
  const surfaces = printableSurfaces(design);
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
/* ------------------------------ 1:1 分块打印 ------------------------------ */

export interface TileSpec {
  row: number;
  col: number;
  /** 该瓦片在面上的起始坐标（毫米，左上原点） */
  x0: number;
  y0: number;
  width: number;
  height: number;
  url: string;
  code: string;
}

export interface TiledSurface {
  surface: SurfaceId;
  surfaceLabel: string;
  realWidthMm: number;
  realHeightMm: number;
  /** 设备补偿后的实际出图尺寸（毫米） */
  outputWidthMm: number;
  outputHeightMm: number;
  deviceScale: number;
  cols: number;
  rows: number;
  tileWidthMm: number;
  tileHeightMm: number;
  overlapMm: number;
  tiles: TileSpec[];
}

export interface TiledManifest {
  code: string;
  designId: string;
  designName: string;
  vehicleName: string;
  paper: string;
  scale: '1:1';
  surfaces: TiledSurface[];
  warnings: string[];
}

const TILE_OVERLAP = 15;
const TILE_MARGIN = 14;
const TILE_HEADER = 16;
const TILE_FOOTER = 14;

/** 分块纸张可单独选择：大幅面设备常用 A1/A0 */
function tileFrame(paperKey: string) {
  const sheet = PAPER_MM[`${paperKey}-landscape`] ?? PAPER_MM['A1-landscape'];
  return {
    paperW: sheet.w,
    paperH: sheet.h,
    tileW: sheet.w - TILE_MARGIN * 2 - 6,
    tileH: sheet.h - TILE_HEADER - TILE_FOOTER - 24,
  };
}

/** 面内绘制层 → SVG（笔画矢量输出，橡皮用 mask 挖空） */
function paintLayerMarkup(design: DesignDoc, surface: SurfaceId, contentW: number, contentH: number): string {
  const layer = design.paintLayers?.find((l) => l.surface === surface);
  if (!layer || !layer.visible || !layer.strokes.length) return '';
  const brushes = layer.strokes.filter((s) => s.tool === 'brush');
  if (!brushes.length) return '';

  const toPoints = (points: Array<[number, number]>) =>
    points.map(([x, y]) => `${(x * contentW).toFixed(2)},${(y * contentH).toFixed(2)}`).join(' ');

  const brushPaths = brushes
    .map(
      (stroke) =>
        `<polyline points="${toPoints(stroke.points)}" fill="none" stroke="${stroke.color}" stroke-width="${(stroke.width * contentW).toFixed(2)}" stroke-opacity="${stroke.opacity}" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join('');

  const erasers = layer.strokes.filter((s) => s.tool === 'eraser');
  if (!erasers.length) return `<g opacity="${layer.opacity}">${brushPaths}</g>`;

  const maskId = `paint-mask-${surface}`;
  const eraserPaths = erasers
    .map(
      (stroke) =>
        `<polyline points="${toPoints(stroke.points)}" fill="none" stroke="#000" stroke-width="${(stroke.width * contentW).toFixed(2)}" stroke-linecap="round"/>`,
    )
    .join('');
  return `<mask id="${maskId}"><rect x="0" y="0" width="${contentW}" height="${contentH}" fill="#fff"/>${eraserPaths}</mask>
    <g mask="url(#${maskId})" opacity="${layer.opacity}">${brushPaths}</g>`;
}

/** 刀线层：红虚线输出到 1:1 分块页，施工沿虚线裁切/开孔 */
function cutMarkup(design: DesignDoc, surface: SurfaceId, contentW: number, contentH: number): string {
  const paths = (design.cutPaths ?? []).filter((c) => c.surface === surface);
  if (!paths.length) return '';
  const shapes = paths
    .map((path) => {
      const points = path.points.map(([x, y]) => `${(x * contentW).toFixed(2)},${(y * contentH).toFixed(2)}`).join(' ');
      return path.closed
        ? `<polygon points="${points}" fill="none" stroke="${path.color}" stroke-width="1.1" stroke-dasharray="7 5"/>`
        : `<polyline points="${points}" fill="none" stroke="${path.color}" stroke-width="1.1" stroke-dasharray="7 5"/>`;
    })
    .join('');
  return `<g opacity="0.95">${shapes}</g>`;
}

function markerCross(x: number, y: number, arm: number, color = '#111318') {
  return `<g>
    <circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${arm * 0.55}" fill="none" stroke="${color}" stroke-width="0.35"/>
    <line x1="${(x - arm).toFixed(2)}" y1="${y.toFixed(2)}" x2="${(x + arm).toFixed(2)}" y2="${y.toFixed(2)}" stroke="${color}" stroke-width="0.35"/>
    <line x1="${x.toFixed(2)}" y1="${(y - arm).toFixed(2)}" x2="${x.toFixed(2)}" y2="${(y + arm).toFixed(2)}" stroke="${color}" stroke-width="0.35"/>
  </g>`;
}

async function renderTileSvg(
  design: DesignDoc,
  vehicle: VehicleSpec,
  surface: SurfaceId,
  tile: { row: number; col: number; x0: number; y0: number; width: number; height: number },
  meta: {
    code: string;
    cols: number;
    rows: number;
    realW: number;
    realH: number;
    paperW: number;
    paperH: number;
    measured: boolean;
    stretchPct: number;
    curvaturePct: number;
    bleed: number;
    deviceScale: number;
    contentW: number;
    contentH: number;
  },
): Promise<string> {
  const contentW = meta.contentW;
  const contentH = meta.contentH;
  const realW = contentW + meta.bleed * 2;
  const realH = contentH + meta.bleed * 2;
  const decals = design.decals.filter((d) => d.surface === surface && d.visible);
  const anchors = design.anchors.filter((a) => a.surface === surface);

  const artX = (meta.paperW - tile.width) / 2;
  const artY = TILE_HEADER + 8 + (meta.paperH - TILE_HEADER - 8 - TILE_FOOTER - tile.height) / 2;
  const code = `${meta.code}-${surface.toUpperCase()}-R${tile.row + 1}C${tile.col + 1}`;

  const decalMarkup: string[] = [];
  for (const decal of decals) {
    const data = await embedImage(decal.url);
    const w = decal.width * contentW;
    const h = decal.height * contentH;
    const cx = contentW / 2 + decal.u * contentW;
    const cy = contentH / 2 - decal.v * contentH;
    if (!data) continue;
    decalMarkup.push(
      `<g transform="rotate(${(-decal.rotation).toFixed(2)} ${cx.toFixed(2)} ${cy.toFixed(2)})" opacity="${decal.opacity}">
         <image x="${(cx - w / 2).toFixed(2)}" y="${(cy - h / 2).toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}"
           preserveAspectRatio="none" href="${data}" xlink:href="${data}"/>
       </g>`,
    );
  }

  const anchorMarkup = anchors
    .map((a) => {
      const x = contentW / 2 + a.u * contentW;
      const y = contentH / 2 - a.v * contentH;
      return `<g transform="translate(0 0)">
        ${markerCross(x, y, 9, '#0b64d0')}
        <text x="${(x + 11).toFixed(2)}" y="${(y - 8).toFixed(2)}" font-size="7" font-weight="700" fill="#0b64d0">${esc(a.label)}</text>
      </g>`;
    })
    .join('');

  // 页内定位十字（瓦片四角）
  const cornerMarks = [
    [artX, artY],
    [artX + tile.width, artY],
    [artX, artY + tile.height],
    [artX + tile.width, artY + tile.height],
  ]
    .map(([x, y]) => markerCross(x, y, 6))
    .join('');

  const seam = (x: number, side: 'left' | 'right') =>
    `<g>
      <line x1="${x.toFixed(2)}" y1="${artY}" x2="${x.toFixed(2)}" y2="${(artY + tile.height).toFixed(2)}"
        stroke="#c0392b" stroke-width="0.35" stroke-dasharray="4 2"/>
      <text x="${(side === 'left' ? x + 2 : x - 2).toFixed(2)}" y="${(artY + 12).toFixed(2)}" font-size="5.5"
        fill="#c0392b" text-anchor="${side === 'left' ? 'start' : 'end'}">重叠 ${TILE_OVERLAP}mm</text>
    </g>`;

  const ruler =
    tile.row === 0 && tile.col === 0
      ? (() => {
          const y = artY + tile.height + 8;
          const ticks: string[] = [];
          for (let mm = 0; mm <= 100; mm += 10) {
            const x = artX + mm;
            ticks.push(
              `<line x1="${x}" y1="${y}" x2="${x}" y2="${y - (mm % 50 === 0 ? 4 : 2.2)}" stroke="#111318" stroke-width="0.3"/>`,
            );
            if (mm % 50 === 0)
              ticks.push(
                `<text x="${x}" y="${y - 5.4}" font-size="3.4" fill="#4a5058" text-anchor="middle">${mm}</text>`,
              );
          }
          return `<g>${ticks.join('')}<text x="${artX + 104}" y="${y - 3}" font-size="3.4" fill="#4a5058">100mm 校验标尺</text></g>`;
        })()
      : '';

  const clipId = `tileclip-${surface}-${tile.row}-${tile.col}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
    width="${meta.paperW}mm" height="${meta.paperH}mm" viewBox="0 0 ${meta.paperW} ${meta.paperH}">
    <defs><clipPath id="${clipId}"><rect x="${artX}" y="${artY}" width="${tile.width}" height="${tile.height}"/></clipPath></defs>
    <rect width="${meta.paperW}" height="${meta.paperH}" fill="#ffffff"/>
    <g font-family="${FONT}">
      <text x="${TILE_MARGIN}" y="${TILE_HEADER - 2}" font-size="6.5" font-weight="700" fill="#111318">
        ${esc(vehicle.name)} · ${esc(SURFACE_LABELS[surface])} · 1:1 分块 ${tile.row + 1}/${meta.rows} 行 ${tile.col + 1}/${meta.cols} 列
      </text>
      <text x="${meta.paperW - TILE_MARGIN}" y="${TILE_HEADER - 2}" font-size="4" fill="#c0392b" text-anchor="end">
        按 100% 实际大小打印，禁止缩放
      </text>
      <text x="${TILE_MARGIN}" y="${TILE_HEADER + 4}" font-size="3.6" fill="#4a5058">
        面尺寸 ${(realW - meta.bleed * 2).toFixed(0)} × ${(realH - meta.bleed * 2).toFixed(0)} mm（${meta.measured ? '实测' : '车模推算'}）　设备补偿 ×${meta.deviceScale}　曲面 ${meta.curvaturePct}%　出血 ${meta.bleed}mm　拉伸 ${meta.stretchPct}%　底材 ${design.paint.color}${design.wrap?.enabled ? '（整版包覆未拼入，见提示）' : ''}　本页范围 X ${tile.x0.toFixed(0)}–${(tile.x0 + tile.width).toFixed(0)} / Y ${tile.y0.toFixed(0)}–${(tile.y0 + tile.height).toFixed(0)}　校验码 ${code}
      </text>

      <g clip-path="url(#${clipId})">
        <g transform="translate(${(artX - tile.x0).toFixed(2)} ${(artY - tile.y0).toFixed(2)})">
          <rect x="0" y="0" width="${realW}" height="${realH}" fill="${design.paint.color}"/>
          ${paintLayerMarkup(design, surface, contentW, contentH)}
          ${decalMarkup.join('\n')}
          ${cutMarkup(design, surface, contentW, contentH)}
          ${anchorMarkup}
        </g>
      </g>

      <rect x="${artX}" y="${artY}" width="${tile.width}" height="${tile.height}" fill="none" stroke="#111318" stroke-width="0.4"/>
      ${cornerMarks}
      ${tile.x0 > 0 ? seam(artX, 'left') : ''}
      ${tile.x0 + tile.width < realW - 0.5 ? seam(artX + tile.width, 'right') : ''}
      ${ruler}

      <text x="${TILE_MARGIN}" y="${meta.paperH - 9}" font-size="3" fill="#c0392b">
        红虚线 = 刀线（沿虚线裁切/开孔）；十字 = 对位标记；蓝色为定位锚点
      </text>
      <text x="${TILE_MARGIN}" y="${meta.paperH - 6}" font-size="3.2" fill="#4a5058">
        ${esc(design.name)}　拼版 ${tile.row + 1}-${tile.col + 1} / ${meta.rows}×${meta.cols}　${meta.code}
      </text>
      <text x="${meta.paperW - TILE_MARGIN}" y="${meta.paperH - 6}" font-size="3.2" fill="#6b7280" text-anchor="end">
        ${tile.col + 1 < meta.cols ? '右侧接下一列' : '本行末页'} · ${tile.row + 1 < meta.rows ? '下方接下一行' : '最后一行'}
      </text>
    </g>
  </svg>`;
}

export async function exportTiledSheets(
  design: DesignDoc,
  vehicle: VehicleSpec,
  paperKey = 'A1',
): Promise<TiledManifest> {
  fs.mkdirSync(PRINT_DIR, { recursive: true });
  const code = `TKT-${newId('').slice(0, 8).toUpperCase()}`;
  const frame = tileFrame(paperKey);
  const surfaces = printableSurfaces(design);
  const warnings: string[] = [];
  const result: TiledSurface[] = [];

  const targets: SurfaceId[] = surfaces.length ? surfaces : ['hood'];

  for (const surface of targets) {
    const size = surfaceSize(design, vehicle, surface);
    const bleed = design.print.bleedMm ?? 0;
    // 设备缩放误差要落到实际送印文件：整体按 scaleFactor 放大/缩小
    const device = design.print.scaleFactor ?? 1;
    const contentW = size.widthMm * device;
    const contentH = size.heightMm * device;
    const realW = contentW + bleed * 2;
    const realH = contentH + bleed * 2;
    const cols = Math.max(1, Math.ceil((realW - TILE_OVERLAP) / (frame.tileW - TILE_OVERLAP)));
    const rows = Math.max(1, Math.ceil((realH - TILE_OVERLAP) / (frame.tileH - TILE_OVERLAP)));

    if (cols * rows > 16) {
      warnings.push(
        `${SURFACE_LABELS[surface]} 在 ${paperKey} 上需要 ${cols}×${rows} 页，建议换更大的分块纸张或改用喷绘。`,
      );
    }

    const tiles: TileSpec[] = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x0 = col * (frame.tileW - TILE_OVERLAP);
        const y0 = row * (frame.tileH - TILE_OVERLAP);
        const width = Math.min(frame.tileW, realW - x0);
        const height = Math.min(frame.tileH, realH - y0);
        if (width <= 1 || height <= 1) continue;

        const svg = await renderTileSvg(
          design,
          vehicle,
          surface,
          { row, col, x0, y0, width, height },
          {
            code,
            cols,
            rows,
            realW,
            realH,
            paperW: frame.paperW,
            paperH: frame.paperH,
            measured: size.measured,
            stretchPct: size.stretchPct,
            curvaturePct: size.curvaturePct,
            bleed,
            deviceScale: Number(device.toFixed(4)),
            contentW,
            contentH,
          },
        );
        const fileName = `${code}-${surface}-r${row + 1}c${col + 1}.svg`;
        fs.writeFileSync(path.join(PRINT_DIR, fileName), svg, 'utf8');
        tiles.push({
          row,
          col,
          x0,
          y0,
          width,
          height,
          url: `/prints/${fileName}`,
          code: `${code}-${surface.toUpperCase()}-R${row + 1}C${col + 1}`,
        });
      }
    }

    result.push({
      surface,
      surfaceLabel: SURFACE_LABELS[surface],
      realWidthMm: Math.round(size.widthMm),
      realHeightMm: Math.round(size.heightMm),
      outputWidthMm: Math.round(contentW),
      outputHeightMm: Math.round(contentH),
      deviceScale: Number(device.toFixed(4)),
      cols,
      rows,
      tileWidthMm: Math.round(frame.tileW),
      tileHeightMm: Math.round(frame.tileH),
      overlapMm: TILE_OVERLAP,
      tiles,
    });
  }

  if (!surfaces.length) warnings.push('当前没有可见贴花，导出的是空白校验版。');
  if (design.wrap?.enabled) {
    warnings.push(
      '整版包覆是三向投影效果，无法直接展开成 2D 打印；当前分块只含底材色与贴花层。需要整版输出请把它烘焙成每个面的平面图（下一版提供 UV 烘焙）。',
    );
  }

  persistTiledCode(design.id, code);
  return {
    code,
    designId: design.id,
    designName: design.name,
    vehicleName: vehicle.name,
    paper: `${frame.paperW} × ${frame.paperH} mm`,
    scale: '1:1',
    surfaces: result,
    warnings,
  };
}

function persistTiledCode(_designId: string, _code: string) {
  /* 预留：把最近一次拼版码写回设计稿，便于溯源 */
}

/* ------------------------------ 板件级出图 ------------------------------ */

export interface PanelSheet {
  panelId: string;
  name: string;
  surface: SurfaceId;
  /** 板件实测尺寸（毫米） */
  widthMm: number;
  heightMm: number;
  /** 纸面比例，1 表示 1:1 */
  scale: number;
  bleedMm: number;
  /** 是否已有试贴记录 */
  checked: boolean;
  offsetXMm: number;
  offsetYMm: number;
  paperKey: string;
  url: string;
  code: string;
  /** 跨缝搭接余量（毫米），0 表示本件不跨缝 */
  overlapMm: number;
  /** 本件是否有刀线层 */
  hasCutLine: boolean;
}

export interface PanelManifest {
  code: string;
  designId: string;
  designName: string;
  vehicleName: string;
  paper: string;
  panels: PanelSheet[];
  /** 跨缝拆片信息：每块缝的对位符号与两侧板件 */
  seams: SeamCrossing[];
  warnings: string[];
}

function panelRealSize(design: DesignDoc, vehicle: VehicleSpec, panel: PanelSpec, surface: SurfaceId) {
  const size = surfaceSize(design, vehicle, surface);
  const [u0, u1] = panel.uRange;
  const [v0, v1] = panel.vRange;
  const estimatedW = Math.abs(u1 - u0) * size.widthMm;
  const estimatedH = Math.abs(v1 - v0) * size.heightMm;
  // 尺寸优先级：照片实测 > 板件资料 > 按面推算（照片建稿量出来的才是真值）
  const measured = panelSizeFor(panel, design);
  return {
    widthMm: measured?.widthMm ?? estimatedW,
    heightMm: measured?.heightMm ?? estimatedH,
    surfaceWidthMm: size.widthMm,
    surfaceHeightMm: size.heightMm,
    estimated: !measured,
  };
}

/** 板件优先 1:1：从 A0 往下挑第一张放得下的纸 */
function pickPanelPaper(widthMm: number, heightMm: number): { w: number; h: number; key: string } {
  for (const key of ['A0', 'A1', 'A2', 'A3']) {
    const sheet = PAPER_MM[`${key}-landscape`];
    const usableW = sheet.w - MARGIN * 2;
    const usableH = sheet.h - MARGIN * 2 - HEADER - FOOTER;
    if (usableW >= widthMm && usableH >= heightMm) return { ...sheet, key };
  }
  const fallback = PAPER_MM['A3-landscape'];
  return { ...fallback, key: 'A3' };
}

/** 板件出图版面：纸张、比例、画幅位置与刀线矩形（SVG 与刀线 PDF 共用，保证两者叠得上） */
function panelSheetLayout(design: DesignDoc, vehicle: VehicleSpec, panel: PanelSpec) {
  const real = panelRealSize(design, vehicle, panel, panel.surface);
  const comp = panelCompensation(design, panel.id);
  const bleed = comp.bleedMm;
  const withBleedW = real.widthMm + bleed * 2;
  const withBleedH = real.heightMm + bleed * 2;

  const paper = pickPanelPaper(withBleedW, withBleedH);
  const usableW = paper.w - MARGIN * 2;
  const usableH = paper.h - MARGIN * 2 - HEADER - FOOTER;
  const scale = Math.min(1, usableW / withBleedW, usableH / withBleedH);
  const artW = withBleedW * scale;
  const artH = withBleedH * scale;
  const artX = (paper.w - artW) / 2;
  const artY = MARGIN + HEADER + (paper.h - MARGIN * 2 - HEADER - FOOTER - artH) / 2;

  const surfaceW = real.surfaceWidthMm;
  const surfaceH = real.surfaceHeightMm;
  const panelX = Math.min(panel.uRange[0], panel.uRange[1]) * surfaceW;
  const panelY = Math.min(panel.vRange[0], panel.vRange[1]) * surfaceH;

  const toPanel = (xMm: number, yMm: number): [number, number] => [
    artX + (xMm - panelX + bleed) * scale,
    artY + (yMm - panelY + bleed) * scale,
  ];

  const [ax0, ay0] = toPanel(panelX, panelY);
  const [ax1, ay1] = toPanel(panelX + real.widthMm, panelY + real.heightMm);

  return {
    real,
    comp,
    bleed,
    paper,
    scale,
    artX,
    artY,
    artW,
    artH,
    surfaceW,
    surfaceH,
    panelX,
    panelY,
    toPanel,
    cutRect: { x: ax0, y: ay0, w: ax1 - ax0, h: ay1 - ay0 },
  };
}

async function renderPanelSvg(
  design: DesignDoc,
  vehicle: VehicleSpec,
  panel: PanelSpec,
  code: string,
  allSeams: SeamCrossing[] = [],
  /** 合成 PDF 时图案里不要画刀线：刀线只以专色通道存在，避免双份墨 */
  opts: { omitCutline?: boolean } = {},
): Promise<{ svg: string; sheet: Omit<PanelSheet, 'url'> }> {
  const layout = panelSheetLayout(design, vehicle, panel);
  const { real, comp, bleed, paper, scale, artX, artY, artW, artH, surfaceW, surfaceH, panelX, panelY, toPanel } = layout;

  const decals = (design.decals ?? []).filter((decal) => decal.visible && decal.surface === panel.surface);
  const decalMarkup: string[] = [];
  for (const decal of decals) {
    const data = await embedImage(decal.url);
    if (!data) continue;
    const w = decal.width * surfaceW * scale;
    const h = decal.height * surfaceH * scale;
    const cxSurface = surfaceW / 2 + decal.u * surfaceW;
    const cySurface = surfaceH / 2 - decal.v * surfaceH;
    const [cxRaw, cyRaw] = toPanel(cxSurface, cySurface);
    const cx = cxRaw - comp.offsetXMm * scale;
    const cy = cyRaw - comp.offsetYMm * scale;
    decalMarkup.push(
      `<g transform="rotate(${(-decal.rotation).toFixed(2)} ${cx.toFixed(2)} ${cy.toFixed(2)})" opacity="${decal.opacity}">
         <image x="${(cx - w / 2).toFixed(2)}" y="${(cy - h / 2).toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}"
           preserveAspectRatio="none" href="${data}" xlink:href="${data}"/>
       </g>`,
    );
  }

  const { x: ax0, y: ay0, w: cutW, h: cutH } = layout.cutRect;
  const ax1 = ax0 + cutW;
  const ay1 = ay0 + cutH;

  const cornerLabels = ['P1', 'P2', 'P3', 'P4'];
  const corners: Array<[number, number]> = [
    [ax0, ay0],
    [ax1, ay0],
    [ax0, ay1],
    [ax1, ay1],
  ];
  const cornerMarkup = corners
    .map(([x, y], index) => {
      const arm = 7;
      return `<g>
        <line x1="${(x - arm).toFixed(2)}" y1="${y.toFixed(2)}" x2="${(x + arm).toFixed(2)}" y2="${y.toFixed(2)}" stroke="#0b64d0" stroke-width="0.45"/>
        <line x1="${x.toFixed(2)}" y1="${(y - arm).toFixed(2)}" x2="${x.toFixed(2)}" y2="${(y + arm).toFixed(2)}" stroke="#0b64d0" stroke-width="0.45"/>
        <circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="2.2" fill="none" stroke="#0b64d0" stroke-width="0.35"/>
        <text x="${(x + 4).toFixed(2)}" y="${(y - 4).toFixed(2)}" font-size="6" font-weight="700" fill="#0b64d0" font-family="${FONT}">${cornerLabels[index]}</text>
      </g>`;
    })
    .join('');

  const referenceMarkup = (panel.referencePoints ?? [])
    .map((point) => {
      const pMinU = Math.min(panel.uRange[0], panel.uRange[1]);
      const pMinV = Math.min(panel.vRange[0], panel.vRange[1]);
      const [x, y] = toPanel(
        pMinU * surfaceW + Math.abs(point.u - pMinU) * surfaceW,
        pMinV * surfaceH + Math.abs(point.v - pMinV) * surfaceH,
      );
      return `<g>
        <circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3" fill="none" stroke="#e5322d" stroke-width="0.4" stroke-dasharray="1.5 1.2"/>
        <text x="${(x + 4).toFixed(2)}" y="${(y + 6).toFixed(2)}" font-size="4.6" fill="#e5322d" font-family="${FONT}">${esc(point.label)}</text>
      </g>`;
    })
    .join('');

  // 跨缝对位：本板件参与的缝，在靠缝的那条边上打一对 S 符号
  const mySeams = seamsForPanel(allSeams, panel.id);
  const seamEdges = panelSeamEdges(allSeams, panel.id);
  const overlapMm = resolveSeamOverlap(design);
  const cutColor = opts.omitCutline ? 'none' : design.print?.cutLineColor || '#ff00ff';
  // 图案裁剪范围：常规按出血，跨缝那两侧至少留到「搭接余量」
  const extraBeyondBleed = Math.max(0, overlapMm - bleed);
  let clipX = artX;
  let clipW = artW;
  if (seamEdges.start && extraBeyondBleed > 0) {
    clipX -= extraBeyondBleed * scale;
    clipW += extraBeyondBleed * scale;
  }
  if (seamEdges.end && extraBeyondBleed > 0) {
    clipW += extraBeyondBleed * scale;
  }
  clipX = Math.max(2, clipX);
  clipW = Math.min(paper.w - 2 - clipX, clipW);
  const seamMarkup = mySeams
    .map((seam) => {
      const side = seamSide(seam, panel.id);
      if (!side) return '';
      const atLeftEdge = side === 'B'; // B 侧板件在缝的右边，缝落在它的左边缘
      const edgeX = atLeftEdge ? artX : artX + artW;
      const inward = atLeftEdge ? 1 : -1;
      const labelX = edgeX + inward * 14;
      const ys = [artY + artH * 0.3, artY + artH * 0.7];
      const ticks = ys
        .map((y) => `<g>
          <circle cx="${labelX.toFixed(2)}" cy="${y.toFixed(2)}" r="6" fill="#ffffff" stroke="#6b3fa0" stroke-width="0.5"/>
          <text x="${labelX.toFixed(2)}" y="${(y + 1.8).toFixed(2)}" font-size="4.6" font-weight="700" fill="#6b3fa0"
                text-anchor="middle" font-family="${FONT}">${seam.code}-${side}</text>
          <line x1="${(edgeX - inward * 2).toFixed(2)}" y1="${y.toFixed(2)}" x2="${(labelX - inward * 7).toFixed(2)}" y2="${y.toFixed(2)}"
                stroke="#6b3fa0" stroke-width="0.4"/>
        </g>`)
        .join('');
      return `<g>
        <line x1="${(edgeX - inward * 3).toFixed(2)}" y1="${artY.toFixed(2)}" x2="${(edgeX - inward * 3).toFixed(2)}" y2="${(artY + artH).toFixed(2)}"
              stroke="#6b3fa0" stroke-width="0.5" stroke-dasharray="5 3"/>
        ${ticks}
      </g>`;
    })
    .join('');

  const seamNote = mySeams.length
    ? mySeams
        .map((seam) => {
          const side = seamSide(seam, panel.id)!;
          const other = seam.panels[0] === panel.id ? seam.panels[1] : seam.panels[0];
          const otherName = (vehicle.panels ?? []).find((p) => p.id === other)?.name ?? other;
          const mine = `${seam.code}-${side}`;
          const theirs = `${seam.code}-${side === 'A' ? 'B' : 'A'}`;
          return `跨缝 ${seam.code}：本件 ${mine} ↔「${otherName}」${theirs}（沿紫色虚线切开）`;
        })
        .join('　')
    : '';

  // 跨缝搭接带：从板件边缘向外铺 overlapMm，施工时压在对侧下方
  const overlapMarkup = (() => {
    if (overlapMm <= 0) return '';
    const bands: string[] = [];
    const hMm = real.heightMm;
    if (seamEdges.start) {
      const [bx] = toPanel(panelX - overlapMm, panelY);
      const [bx2] = toPanel(panelX, panelY);
      const [, by] = toPanel(panelX, panelY);
      bands.push(`<g>
        <rect x="${bx.toFixed(2)}" y="${by.toFixed(2)}" width="${(bx2 - bx).toFixed(2)}" height="${(hMm * scale).toFixed(2)}" fill="url(#overlap-hatch)" opacity="0.9"/>
        <text x="${((bx + bx2) / 2).toFixed(2)}" y="${(by + 10).toFixed(2)}" font-size="4.2" fill="#6b3fa0" text-anchor="middle" font-family="${FONT}">搭接 ${overlapMm}mm</text>
      </g>`);
    }
    if (seamEdges.end) {
      const [bx] = toPanel(panelX + real.widthMm, panelY);
      const [bx2] = toPanel(panelX + real.widthMm + overlapMm, panelY);
      const [, by] = toPanel(panelX, panelY);
      bands.push(`<g>
        <rect x="${bx.toFixed(2)}" y="${by.toFixed(2)}" width="${(bx2 - bx).toFixed(2)}" height="${(hMm * scale).toFixed(2)}" fill="url(#overlap-hatch)" opacity="0.9"/>
        <text x="${((bx + bx2) / 2).toFixed(2)}" y="${(by + 10).toFixed(2)}" font-size="4.2" fill="#6b3fa0" text-anchor="middle" font-family="${FONT}">搭接 ${overlapMm}mm</text>
      </g>`);
    }
    return bands.join('');
  })();

  // 设计稿里手画的刀线（面内折线），一起进刀线层
  const userCutMarkup = (design.cutPaths ?? [])
    .filter((cut) => cut.surface === panel.surface && cut.points.length > 1)
    .map((cut) => {
      const pts = cut.points
        .map(([x, y]) => {
          const [px, py] = toPanel(x * surfaceW, y * surfaceH);
          return `${px.toFixed(2)},${py.toFixed(2)}`;
        })
        .join(' ');
      return `<polyline points="${pts}" fill="none" stroke="${cutColor}" stroke-width="0.5" stroke-dasharray="4 2"/>`;
    })
    .join('');

  const clipId = `panel-clip-${panel.id}`;
  const scaleLabel = scale >= 0.999 ? '1:1' : `1:${(1 / scale).toFixed(1)}`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
    width="${paper.w}mm" height="${paper.h}mm" viewBox="0 0 ${paper.w} ${paper.h}">
    <defs>
      <clipPath id="${clipId}"><rect x="${clipX.toFixed(2)}" y="${artY}" width="${clipW.toFixed(2)}" height="${artH}"/></clipPath>
      <pattern id="overlap-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="#f3ecff"/>
        <line x1="0" y1="0" x2="0" y2="6" stroke="#8e5ee0" stroke-width="1.2" stroke-opacity="0.55"/>
      </pattern>
      <pattern id="grid-panel" width="10" height="10" patternUnits="userSpaceOnUse">
        <path d="M10 0 L0 0 0 10" fill="none" stroke="#e6e8ec" stroke-width="0.2"/>
      </pattern>
    </defs>
    <rect width="${paper.w}" height="${paper.h}" fill="#ffffff"/>
    <g font-family="${FONT}">
      <text x="${MARGIN}" y="${MARGIN + 8}" font-size="7" font-weight="700" fill="#111318">
        ${esc(vehicle.name)} · ${esc(panel.name)} 板件出图
      </text>
      <text x="${MARGIN}" y="${MARGIN + 15}" font-size="3.6" fill="#4a5058">
        设计稿：${esc(design.name)}　板件尺寸：${Math.round(real.widthMm)} × ${Math.round(real.heightMm)} mm（${real.estimated ? '按面推算' : '实测'}）　比例：${scaleLabel}　出血：${bleed}mm
      </text>
      <text x="${MARGIN}" y="${MARGIN + 20.5}" font-size="3.6" fill="#4a5058">
        校验码：${code}　定位点：P1–P4（板件四角）+ 红色参考点　打印日期：${new Date().toLocaleDateString('zh-CN')}${
          comp.checked
            ? `　已试贴回填：横 ${comp.offsetXMm >= 0 ? '+' : ''}${comp.offsetXMm.toFixed(1)} / 纵 ${comp.offsetYMm >= 0 ? '+' : ''}${comp.offsetYMm.toFixed(1)} mm（已补偿）`
            : '　未试贴'
        }
      </text>
      <text x="${paper.w - MARGIN}" y="${MARGIN + 8}" font-size="3.4" fill="#c0392b" text-anchor="end">按 100% 打印</text>

      <rect x="${artX}" y="${artY}" width="${artW}" height="${artH}" fill="url(#grid-panel)" stroke="#111318" stroke-width="0.5"/>
      <g clip-path="url(#${clipId})">
        <rect x="${artX}" y="${artY}" width="${artW}" height="${artH}" fill="${design.paint.color}"/>
        ${decalMarkup.join('\n')}
      </g>
      <rect x="${artX}" y="${artY}" width="${artW}" height="${artH}" fill="none" stroke="#111318" stroke-width="0.45"/>
      ${overlapMarkup}
      <g id="cutline" data-layer="cut">
        <rect x="${ax0.toFixed(2)}" y="${ay0.toFixed(2)}" width="${(ax1 - ax0).toFixed(2)}" height="${(ay1 - ay0).toFixed(2)}"
              fill="none" stroke="${cutColor}" stroke-width="0.6" stroke-dasharray="6 3"/>
        ${userCutMarkup}
      </g>
      ${cornerMarkup}
      ${referenceMarkup}
      ${seamMarkup}

      <text x="${MARGIN}" y="${paper.h - MARGIN - 3}" font-size="3.1" fill="#4a5058">
        ${decals.length} 张贴花落在本板件　${design.paintLayers?.some((l) => l.surface === panel.surface && l.strokes.length) ? '含绘制层' : ''}
      </text>
      <text x="${MARGIN}" y="${paper.h - MARGIN}" font-size="2.9" fill="#6b7280">
        施工：先按 P1–P4 与红色参考点对准实车，再从板件中心向边缘赶平；${
          opts.omitCutline ? '刀线在专色通道 CutContour（预览不显示，割字软件/RIP 里可见）' : '洋红虚线 = 刀线（沿此裁切）'
        }${mySeams.length ? `；紫色斜纹 = 跨缝搭接 ${overlapMm}mm（压在对侧下方）` : ''}。${
          seamNote ? `　${seamNote}` : ''
        }
      </text>
    </g>
  </svg>`;

  return {
    svg,
    sheet: {
      panelId: panel.id,
      name: panel.name,
      surface: panel.surface,
      widthMm: Math.round(real.widthMm),
      heightMm: Math.round(real.heightMm),
      scale: Number(scale.toFixed(4)),
      bleedMm: bleed,
      checked: comp.checked,
      offsetXMm: comp.offsetXMm,
      offsetYMm: comp.offsetYMm,
      paperKey: `${paper.key} 横向`,
      code: `${code}-${panel.id.toUpperCase()}`,
      overlapMm: mySeams.length ? overlapMm : 0,
      hasCutLine: true,
    },
  };
}

export async function exportPanelSheets(design: DesignDoc, vehicle: VehicleSpec): Promise<PanelManifest> {
  fs.mkdirSync(PRINT_DIR, { recursive: true });
  const code = `TKP-${newId('').slice(0, 8).toUpperCase()}`;
  const paper = paperSize(design);
  const panels = vehicle.panels ?? [];
  const warnings: string[] = [];

  if (!panels.length) warnings.push('该车型还没有板件资料，请先在车型库补齐车门/翼子板尺寸。');

  const seams = findSeamCrossings(design, vehicle);
  if (seams.length) {
    warnings.push(
      `${seams.length} 条跨缝需要分片施工：${seams
        .map((s) => `${s.code}（${s.decals.map((d) => d.name).join('、')}）`)
        .join('；')}`,
    );
  }

  const sheets: PanelSheet[] = [];
  for (const panel of panels) {
    const { svg, sheet } = await renderPanelSvg(design, vehicle, panel, code, seams);
    const fileName = `${code}-${panel.id}.svg`;
    fs.writeFileSync(path.join(PRINT_DIR, fileName), svg, 'utf8');
    sheets.push({ ...sheet, url: `/prints/${fileName}` });
  }

  return {
    code,
    designId: design.id,
    designName: design.name,
    vehicleName: vehicle.name,
    paper: sheets.length ? `${sheets[0].paperKey}` : 'A3',
    panels: sheets,
    seams,
    warnings,
  };
}

/* ------------------------------ 刀线专色 PDF ------------------------------ */

export interface CutPdfManifest {
  code: string;
  designId: string;
  designName: string;
  vehicleName: string;
  url: string;
  pages: Array<{ panelId: string; panelName: string; paperMm: [number, number]; px: [number, number] }>;
  /** 图案栅格化分辨率 */
  rasterDpi: number;
  /** 图案在 PDF 里的色彩空间 */
  imageColorSpace: 'DeviceCMYK';
  /** 色彩管理路径：系统 ICC / 内置 profile / 朴素换算 */
  iccProfile: 'system' | 'builtin' | 'naive';
  /** 图案总墨量统计 */
  ink: InkStats;
  spot: { name: string; colorspace: 'Separation'; tint: string };
  /** 服务端回读生成的文件自检：专色名、页数、页面尺寸 */
  verified: ReturnType<typeof inspectCutPdf>;
  warnings: string[];
}

/**
 * 刀线专色 PDF：刀线写成 Separation /CutContour，可与同编号板件 SVG 叠放。
 * 版面沿用 panelSheetLayout，保证刀线与板件出图位置一致。
 */
export async function exportCutPdf(
  design: DesignDoc,
  vehicle: VehicleSpec,
  opts: { dpi?: number; onPage?: (done: number, total: number) => void } = {},
): Promise<CutPdfManifest> {
  const dpi = opts.dpi ?? PANEL_RASTER_DPI;
  const panels = vehicle.panels ?? [];
  if (!panels.length) throw new Error('该车型还没有板件资料，先补板件再出刀线');

  const warnings: string[] = [];
  const pages: CutPage[] = [];
  const pageInfo: CutPdfManifest['pages'] = [];

  /** 一块板件 → 一页（图案 + 刀线），并发数受 PAGE_CONCURRENCY 限制 */
  const buildPage = async (panel: PanelSpec) => {
    const layout = panelSheetLayout(design, vehicle, panel);
    const polylines = (design.cutPaths ?? [])
      .filter((cut) => cut.surface === panel.surface && cut.points.length > 1)
      .map((cut) => cut.points.map(([x, y]) => layout.toPanel(x * layout.surfaceW, y * layout.surfaceH) as [number, number]));

    // 图案（不含刀线）栅格化后嵌进同一页：位图贴花没法直接进 PDF 矢量流
    const { svg } = await renderPanelSvg(design, vehicle, panel, `TKP-${newId('').slice(0, 8).toUpperCase()}`, [], {
      omitCutline: true,
    });
    const raster = await rasterizeSvgTiled(svg, layout.paper.w, layout.paper.h, dpi);

    return {
      page: {
        widthMm: layout.paper.w,
        heightMm: layout.paper.h,
        rects: [{ x: layout.cutRect.x, y: layout.cutRect.y, w: layout.cutRect.w, h: layout.cutRect.h }],
        polylines,
        image: { jpeg: raster.jpeg, pxW: raster.pxW, pxH: raster.pxH, colorSpace: raster.colorSpace },
      } satisfies CutPage,
      info: {
        panelId: panel.id,
        panelName: panel.name,
        paperMm: [layout.paper.w, layout.paper.h] as [number, number],
        px: [raster.pxW, raster.pxH] as [number, number],
      },
      ink: raster.ink,
    };
  };

  const built: Array<Awaited<ReturnType<typeof buildPage>>> = [];
  for (let i = 0; i < panels.length; i += PAGE_CONCURRENCY) {
    const batch = await Promise.all(panels.slice(i, i + PAGE_CONCURRENCY).map(buildPage));
    built.push(...batch);
    opts.onPage?.(built.length, panels.length);
  }
  const pageInk: InkStats[] = [];
  for (const item of built) {
    pages.push(item.page);
    pageInfo.push(item.info);
    pageInk.push(item.ink);
  }
  opts.onPage?.(pages.length, panels.length);

  if (!(design.cutPaths ?? []).length) warnings.push('设计稿里没有手画刀线，PDF 只含板件外框刀线。');

  const code = `TKP-${newId('').slice(0, 8).toUpperCase()}-CUT`;
  const pdf = buildCutPdfBuffer(pages);
  fs.mkdirSync(PRINT_DIR, { recursive: true });
  const fileName = `${code}.pdf`;
  const file = path.join(PRINT_DIR, fileName);
  fs.writeFileSync(file, Buffer.from(pdf));

  const verified = inspectCutPdf(fs.readFileSync(file, 'latin1'));
  if (!verified.separation) throw new Error('刀线 PDF 自检失败：没有写进专色通道');
  if (verified.hasDeviceRgb) throw new Error('合成 PDF 自检失败：图案还是 DeviceRGB，没有转成 CMYK');
  if (!verified.imageColorSpaces.includes('DeviceCMYK')) {
    throw new Error('合成 PDF 自检失败：没有找到 DeviceCMYK 图像');
  }

  // 各页墨量汇总：峰值取最大，平均按像素数加权
  const totalPixels = pageInk.reduce((n, cur) => n + cur.pixels, 0);
  const ink: InkStats = {
    pixels: totalPixels,
    maxPct: Math.max(...pageInk.map((i) => i.maxPct), 0),
    avgPct:
      totalPixels === 0
        ? 0
        : Math.round((pageInk.reduce((n, cur) => n + cur.avgPct * cur.pixels, 0) / totalPixels) * 10) / 10,
    limitPct: pageInk[0]?.limitPct ?? 300,
    overLimitPixels: pageInk.reduce((n, cur) => n + cur.overLimitPixels, 0),
    overLimitRatio: 0,
  };
  ink.overLimitRatio = totalPixels ? ink.overLimitPixels / totalPixels : 0;
  if (ink.maxPct > ink.limitPct) {
    warnings.push(
      `图案总墨量峰值 ${ink.maxPct}%（超过 ${ink.limitPct}% 的常见上限），超限像素占 ${(ink.overLimitRatio * 100).toFixed(3)}%，最终分色请交印厂 RIP 做 UCR。`,
    );
  }

  return {
    code,
    designId: design.id,
    designName: design.name,
    vehicleName: vehicle.name,
    url: `/prints/${fileName}`,
    pages: pageInfo,
    rasterDpi: dpi,
    imageColorSpace: 'DeviceCMYK',
    iccProfile: resolveCmykProfile().kind,
    ink,
    spot: { name: verified.spotName ?? SPOT_COLOR_NAME, colorspace: 'Separation', tint: '100%' },
    verified,
    warnings,
  };
}

/* ------------------------------ 卷材排版 ------------------------------ */

export interface NestManifest {
  code: string;
  rollWidthMm: number;
  rollLengthMm: number;
  utilization: number;
  gapMm: number;
  pieces: Array<{ panelId: string; name: string; x: number; y: number; width: number; height: number }>;
  url: string;
  warnings: string[];
}

/**
 * 卷材排版：把板件按门店卷宽排到一卷上，出一张排版图。
 * 板件尺寸 = 实测/资料尺寸 + 两侧出血 + 跨缝搭接。
 */
export async function exportNestSheet(
  design: DesignDoc,
  vehicle: VehicleSpec,
  options: { rollWidthMm?: number; gapMm?: number } = {},
): Promise<NestManifest> {
  fs.mkdirSync(PRINT_DIR, { recursive: true });
  const code = `TKN-${newId('').slice(0, 8).toUpperCase()}`;
  const panels = vehicle.panels ?? [];
  const bleed = design.print?.bleedMm ?? 0;
  const overlap = resolveSeamOverlap(design);
  const seams = findSeamCrossings(design, vehicle);

  const pieces = panels.map((panel) => {
    const real = panelRealSize(design, vehicle, panel, panel.surface);
    const edges = panelSeamEdges(seams, panel.id);
    const extraW = (edges.start ? overlap : 0) + (edges.end ? overlap : 0);
    return {
      id: panel.id,
      label: panel.name,
      widthMm: Math.round(real.widthMm + bleed * 2 + extraW),
      heightMm: Math.round(real.heightMm + bleed * 2),
      allowRotate: false,
    };
  });

  const layout = nestOnRoll(pieces, {
    rollWidthMm: options.rollWidthMm ?? 1520,
    gapMm: options.gapMm ?? 20,
    marginMm: 15,
    tailMm: 30,
  });

  // 排版图只用于对位与备料，不要求 1:1：按 1000px 宽自适应，保证可读
  const W = layout.rollWidthMm;
  const H = Math.max(200, layout.rollLengthMm);
  const pxW = 1000;
  const pxH = Math.round((pxW * H) / W);
  const pieceMarkup = layout.pieces
    .map((piece) => {
      const name = pieces.find((p) => p.id === piece.id)?.label ?? piece.id;
      return `<g>
        <rect x="${piece.x}" y="${piece.y}" width="${piece.width}" height="${piece.height}"
              fill="#f4f1fb" stroke="#6b3fa0" stroke-width="2"/>
        <text x="${piece.x + 18}" y="${piece.y + 42}" font-size="30" font-weight="700" fill="#3b1f6e" font-family="${FONT}">${esc(name)}</text>
        <text x="${piece.x + 18}" y="${piece.y + 82}" font-size="26" fill="#6b7280" font-family="${FONT}">${piece.width} × ${piece.height} mm</text>
        <text x="${piece.x + 18}" y="${piece.y + 118}" font-size="22" fill="#9aa3b2" font-family="${FONT}">页 ${piece.id}</text>
      </g>`;
    })
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pxW}" height="${pxH}"
    viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="#ffffff" stroke="#111318" stroke-width="4"/>
    ${pieceMarkup}
    <text x="${W - 20}" y="${H - 20}" font-size="24" fill="#9aa3b2" text-anchor="end" font-family="${FONT}">
      卷宽 ${W}mm · 用料 ${layout.rollLengthMm}mm · 利用率 ${(layout.utilization * 100).toFixed(0)}% · 比例自适应（非 1:1）
    </text>
  </svg>`;

  const fileName = `${code}-nest.svg`;
  fs.writeFileSync(path.join(PRINT_DIR, fileName), svg, 'utf8');

  return {
    code,
    rollWidthMm: layout.rollWidthMm,
    rollLengthMm: layout.rollLengthMm,
    utilization: Number(layout.utilization.toFixed(3)),
    gapMm: layout.gapMm,
    pieces: layout.pieces.map((p) => ({
      panelId: p.id,
      name: pieces.find((x) => x.id === p.id)?.label ?? p.id,
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
    })),
    url: `/prints/${fileName}`,
    warnings: layout.warnings,
  };
}
