/**
 * SVG 栅格化：整页在 150dpi 下 librsvg 会渲染失败（A0 → 7 022px 一次吃完），
 * 所以切成不超过 maxTilePx 的瓦片分别渲染，再用 sharp 拼回整页。
 */

export type Tile = { x: number; y: number; w: number; h: number; pxW: number; pxH: number; left: number; top: number };

/** 页面尺寸（毫米）与目标 dpi → 像素 */
export function pagePixels(widthMm: number, heightMm: number, dpi: number): { pxW: number; pxH: number } {
  const k = dpi / 25.4;
  return { pxW: Math.round(widthMm * k), pxH: Math.round(heightMm * k) };
}

/**
 * 切瓦片：按 maxTilePx 把整页均分成若干块（块数取整，保证每块不超限），
 * 记录毫米坐标（用于 SVG viewBox）与像素偏移（用于拼接）。
 */
export function planTiles(
  widthMm: number,
  heightMm: number,
  dpi: number,
  maxTilePx = 4000,
): { tiles: Tile[]; pxW: number; pxH: number } {
  const { pxW, pxH } = pagePixels(widthMm, heightMm, dpi);
  const cols = Math.max(1, Math.ceil(pxW / maxTilePx));
  const rows = Math.max(1, Math.ceil(pxH / maxTilePx));

  const tileWmm = widthMm / cols;
  const tileHmm = heightMm / rows;
  const tiles: Tile[] = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const left = Math.round((pxW * col) / cols);
      const top = Math.round((pxH * row) / rows);
      const right = Math.round((pxW * (col + 1)) / cols);
      const bottom = Math.round((pxH * (row + 1)) / rows);
      tiles.push({
        x: Number((tileWmm * col).toFixed(4)),
        y: Number((tileHmm * row).toFixed(4)),
        w: Number(tileWmm.toFixed(4)),
        h: Number(tileHmm.toFixed(4)),
        pxW: right - left,
        pxH: bottom - top,
        left,
        top,
      });
    }
  }
  return { tiles, pxW, pxH };
}

/**
 * 把整页 SVG 改成「只渲染一块」的 SVG：换 viewBox 与像素尺寸，其余内容原样保留。
 * 只处理本项目的板件 SVG（width/height 用 mm、viewBox 左上原点）。
 */
export function sliceSvg(svg: string, tile: Tile): string {
  const open = /<svg\b[^>]*>/.exec(svg);
  if (!open) throw new Error('SVG 缺少根节点');
  const body = svg.slice(open.index + open[0].length);
  const attrs = open[0]
    .replace(/\swidth="[^"]*"/, '')
    .replace(/\sheight="[^"]*"/, '')
    .replace(/\sviewBox="[^"]*"/, '')
    .replace(/\spreserveAspectRatio="[^"]*"/, '');

  const head = attrs.replace(
    /<svg\b/,
    `<svg width="${tile.pxW}px" height="${tile.pxH}px" viewBox="${tile.x} ${tile.y} ${tile.w} ${tile.h}" preserveAspectRatio="none"`,
  );
  return `${head}${body}`;
}
