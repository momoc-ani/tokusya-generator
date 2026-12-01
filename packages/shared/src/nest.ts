/**
 * 卷材排版（多块板件排到一卷上）。
 *
 * 门店的写真机/刻字机走卷材，宽度固定（常见 1520mm、1270mm），长度按需。
 * 这里用「货架式(next-fit)装箱」：按高度降序，一片一片从左往右放，
 * 一行放不下就换行，行高取该行最高的一片。
 *
 * 目标不是理论最优（那是 NP 难），而是可复现、好核对：
 * 同样的输入永远得到同样的版面，门店照图裁就行。
 */

export interface NestPiece {
  id: string;
  label: string;
  widthMm: number;
  heightMm: number;
  /** 允许旋转 90°（图案有方向性时关掉） */
  allowRotate?: boolean;
}

export interface NestPlacement {
  id: string;
  label: string;
  /** 左上角坐标（毫米，原点在卷材左上） */
  x: number;
  y: number;
  /** 落版后的实际宽高（旋转过则互换） */
  width: number;
  height: number;
  rotated: boolean;
}

export interface NestResult {
  rollWidthMm: number;
  /** 用了多长的卷（毫米） */
  rollLengthMm: number;
  pieces: NestPlacement[];
  /** 利用率：板件面积 / 卷材面积 */
  utilization: number;
  /** 边距（毫米） */
  marginMm: number;
  /** 片与片之间的间隙（毫米） */
  gapMm: number;
  warnings: string[];
}

export interface NestOptions {
  rollWidthMm: number;
  gapMm?: number;
  /** 卷材两侧留边 */
  marginMm?: number;
  /** 卷尾预留（给封边/裁切） */
  tailMm?: number;
}

/** 把若干块板件排到一卷上，返回落版坐标与用料长度 */
export function nestOnRoll(pieces: NestPiece[], options: NestOptions): NestResult {
  const rollWidthMm = Math.max(100, options.rollWidthMm);
  const gapMm = Math.max(0, options.gapMm ?? 20);
  const marginMm = Math.max(0, options.marginMm ?? 15);
  const tailMm = Math.max(0, options.tailMm ?? 30);
  const usable = rollWidthMm - marginMm * 2;

  const warnings: string[] = [];
  const prepared = pieces
    .filter((piece) => piece.widthMm > 0 && piece.heightMm > 0)
    .map((piece) => {
      let width = piece.widthMm;
      let height = piece.heightMm;
      let rotated = false;
      // 比卷宽还宽的片：允许旋转就转 90°，否则直接报出来
      if (width > usable) {
        if (piece.allowRotate !== false && height <= usable && height > width) {
          [width, height] = [height, width];
          rotated = true;
        } else if (piece.allowRotate !== false && height <= usable) {
          [width, height] = [height, width];
          rotated = true;
        }
      }
      if (width > usable) {
        warnings.push(`「${piece.label}」宽 ${Math.round(piece.widthMm)}mm 超过可用卷宽 ${Math.round(usable)}mm，需要分片或换更宽的卷`);
      }
      return { piece, width, height, rotated };
    });

  // 高度降序：先放大件，尾部浪费更少
  const order = [...prepared].sort((a, b) => b.height - a.height || b.width - a.width);

  const placements: NestPlacement[] = [];
  let x = marginMm;
  let y = marginMm;
  let rowHeight = 0;
  let rollLength = marginMm;

  for (const item of order) {
    if (x + item.width > marginMm + usable + 0.01 && x > marginMm) {
      // 换行
      y += rowHeight + gapMm;
      x = marginMm;
      rowHeight = 0;
    }
    placements.push({
      id: item.piece.id,
      label: item.piece.label,
      x,
      y,
      width: item.width,
      height: item.height,
      rotated: item.rotated,
    });
    x += item.width + gapMm;
    rowHeight = Math.max(rowHeight, item.height);
    rollLength = Math.max(rollLength, y + item.height);
  }

  const usedArea = placements.reduce((sum, p) => sum + p.width * p.height, 0);
  const totalLength = placements.length ? rollLength + tailMm : 0;
  const rollArea = rollWidthMm * totalLength;

  return {
    rollWidthMm,
    rollLengthMm: Math.round(totalLength),
    pieces: placements,
    utilization: rollArea > 0 ? usedArea / rollArea : 0,
    marginMm,
    gapMm,
    warnings,
  };
}

/** 卷长转米，用于报价与备料 */
export function rollLengthMeters(result: NestResult): number {
  return Math.round(result.rollLengthMm) / 1000;
}
