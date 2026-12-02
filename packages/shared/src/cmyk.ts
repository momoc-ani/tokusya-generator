/**
 * CMYK 墨量统计：合成 PDF 的图案转成 DeviceCMYK 之后，
 * 需要知道这块版面的实际用墨情况（峰值/平均/超限比例），
 * 印厂限制总墨量（常见 260%–300%），超了要么压墨要么让 RIP 做 UCR。
 *
 * 纯函数，不依赖 sharp，前后端都能用。
 */

/** 单像素墨量上限（百分比），超过即视为超限 */
export const DEFAULT_INK_LIMIT_PCT = 300;

export type InkStats = {
  /** 参与统计的像素数 */
  pixels: number;
  /** 峰值总墨量（%） */
  maxPct: number;
  /** 平均总墨量（%） */
  avgPct: number;
  /** 统计用的限值（%） */
  limitPct: number;
  /** 超限像素数 */
  overLimitPixels: number;
  /** 超限像素占比（0..1） */
  overLimitRatio: number;
};

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * 统计 4 通道交错 CMYK 数据的墨量。
 * 长度不是 4 的整数倍时忽略尾部残字节（不抛错，避免脏数据打断出图）。
 */
export function cmykInkStats(raw: Uint8Array, limitPct: number = DEFAULT_INK_LIMIT_PCT): InkStats {
  const pixels = Math.floor(raw.length / 4);
  if (pixels === 0) {
    return { pixels: 0, maxPct: 0, avgPct: 0, limitPct, overLimitPixels: 0, overLimitRatio: 0 };
  }
  // 墨量上限换算成 0..1020 的分量和
  const limitSum = (limitPct / 100) * 255;
  let max = 0;
  let sum = 0;
  let over = 0;
  for (let i = 0; i < pixels; i++) {
    const at = i * 4;
    const total = raw[at] + raw[at + 1] + raw[at + 2] + raw[at + 3];
    if (total > max) max = total;
    sum += total;
    if (total > limitSum) over++;
  }
  return {
    pixels,
    maxPct: round1((max / 255) * 100),
    avgPct: round1((sum / pixels / 255) * 100),
    limitPct,
    overLimitPixels: over,
    overLimitRatio: over / pixels,
  };
}

/**
 * JPEG 的 SOF 标记里记录的分量数：3=RGB，4=CMYK。
 *
 * 必须按段结构走（每个标记带长度），不能直接扫字节：
 * 量化表（DQT）里的数值可能凑出 FF C0 这类字节对，会被误判成 SOF。
 */
export function jpegComponentCount(jpeg: Uint8Array): number {
  const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let i = 2; // 跳过 SOI(FFD8)
  while (i + 3 < jpeg.length) {
    if (jpeg[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = jpeg[i + 1];
    if (marker === 0xff || marker === 0x00) {
      i++; // 填充字节 / 转义后的 0x00
      continue;
    }
    // 无长度字段的标记
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = (jpeg[i + 2] << 8) | jpeg[i + 3];
    if (SOF_MARKERS.has(marker)) {
      // 结构：FF Cx | 长度(2) | 精度(1) | 高(2) | 宽(2) | 分量数(1)
      return jpeg[i + 9];
    }
    if (marker === 0xda) return 0; // 到了扫描数据，说明之前没有 SOF
    i += 2 + length;
  }
  return 0;
}
