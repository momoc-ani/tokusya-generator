/**
 * 板件图案栅格化：SVG → 位图 → 嵌入 PDF 的图像。
 *
 * 色彩空间：印刷稿的图案用 DeviceCMYK（业界惯例，Acrobat / RIP 都这么嵌）。
 * 转换走 ICC 配置文件做真正的色彩管理，而不是 RGB→CMYK 的朴素矩阵换算——
 * 朴素换算会把纯红推到 510% 墨量，ICC 转换后约 464%，且灰阶层次正常得多。
 *
 * 编码必须在同一条 libvips 管线里完成（RGB→CMYK→JPEG）：
 * 若先把 CMYK 取成 raw 再回灌 sharp，4 通道会被当成 RGBA，色值全错。
 */

import fs from 'node:fs';
import sharp, { type Sharp } from 'sharp';
import { cmykInkStats, DEFAULT_INK_LIMIT_PCT, type InkStats } from '@tokusya/shared';
import { planTiles, sliceSvg } from '@tokusya/shared';

/** 合成 PDF 里图案的栅格分辨率。整页一次性渲染在 150dpi 会让 librsvg 直接失败，
 *  所以按瓦片切片分别渲染再拼接（见 rasterizeSvgTiled）。 */
export const PANEL_RASTER_DPI = 150;
/** 单片瓦片像素上限：librsvg 在这个量级稳定，并行 4 块约 10 秒/页 */
const TILE_PX = 4000;
/** 同时渲染的板件页数，控制内存峰值 */
export const PAGE_CONCURRENCY = 2;

/** 系统里的 CMYK 输出配置文件；找不到就退回 sharp 内置的 cmyk profile */
const CMYK_ICC_CANDIDATES = [
  '/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc',
  '/Library/ColorSync/Profiles/Generic CMYK Profile.icc',
];

export type CmykProfileKind = 'system' | 'builtin' | 'naive';

export type CmykRaster = {
  jpeg: Uint8Array;
  pxW: number;
  pxH: number;
  /** 图案在 PDF 里的色彩空间 */
  colorSpace: 'DeviceCMYK';
  /** 用的哪条色彩管理路径 */
  profile: CmykProfileKind;
  /** ICC 配置文件路径（system 才有） */
  profilePath?: string;
  ink: InkStats;
};

/** 选 CMYK 输出配置文件：系统文件优先，其次 sharp 内置，最后朴素换算 */
export function resolveCmykProfile(): { kind: CmykProfileKind; path?: string } {
  for (const candidate of CMYK_ICC_CANDIDATES) {
    if (fs.existsSync(candidate)) return { kind: 'system', path: candidate };
  }
  return { kind: 'builtin' };
}

/** 按 profile 类型给 sharp 管线接上色彩管理 */
function applyCmyk(pipeline: Sharp, profile: { kind: CmykProfileKind; path?: string }): Sharp {
  if (profile.kind === 'system' && profile.path) {
    // withIccProfile = 输出配置文件（转换到它），pipelineColourspace = 管线全程在 CMYK 里
    return pipeline.withIccProfile(profile.path).pipelineColourspace('cmyk');
  }
  if (profile.kind === 'builtin') {
    return pipeline.withIccProfile('cmyk').pipelineColourspace('cmyk');
  }
  // 兜底：没有配置文件时的朴素换算（无色彩管理，墨量偏高）
  return pipeline.toColourspace('cmyk');
}

/** SVG → 指定 dpi 的 CMYK JPEG：切瓦片并行渲染后拼接，再整幅转 CMYK */
export async function rasterizeSvgTiled(
  svg: string,
  widthMm: number,
  heightMm: number,
  dpi: number,
  limitPct: number = DEFAULT_INK_LIMIT_PCT,
): Promise<CmykRaster> {
  const { tiles, pxW, pxH } = planTiles(widthMm, heightMm, dpi, TILE_PX);
  const bits = await Promise.all(tiles.map((tile) => sharp(Buffer.from(sliceSvg(svg, tile))).png().toBuffer()));

  // 先拼成无 alpha 的 RGB 位图（PNG 压缩过，内存压力小）
  const flat = await sharp({ create: { width: pxW, height: pxH, channels: 3, background: '#ffffff' } })
    .composite(bits.map((input, index) => ({ input, left: tiles[index].left, top: tiles[index].top })))
    .flatten({ background: '#ffffff' })
    .png()
    .toBuffer();

  const profile = resolveCmykProfile();

  // 同一份位图跑两次：一次取 CMYK 原始数据统计墨量，一次直接编码 JPEG
  // （不能先取 raw 再回灌 sharp，4 通道会被当成 RGBA）
  const rawCmyk = await applyCmyk(sharp(flat), profile).raw().toBuffer();
  const ink = cmykInkStats(new Uint8Array(rawCmyk), limitPct);

  const jpeg = await applyCmyk(sharp(flat), profile)
    .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
    .toBuffer();

  return {
    jpeg: new Uint8Array(jpeg),
    pxW,
    pxH,
    colorSpace: 'DeviceCMYK',
    profile: profile.kind,
    profilePath: profile.path,
    ink,
  };
}
