/**
 * 局部重绘遮罩的纯运算。
 *
 * 输入两路渲染：车漆剪影（白=车漆）与贴花覆盖（白=贴花）。
 * 输出单通道遮罩：255 = 交给模型重画，0 = 保留原像素。
 *
 * 规则：
 *   1. 只重画车漆范围（剪影内），车外一律保留，避免背景被改；
 *   2. 剪影先向内收缩 erodePx，把车身轮廓线留在“保留区”，轮廓就不会被重画带走；
 *   3. 贴花覆盖向外扩张 dilatePx 后扣掉，贴花连同它周围的过渡像素一起保留。
 */

export interface MaskInput {
  /** 车漆剪影：非 0 表示该像素属于车漆面 */
  silhouette: Uint8ClampedArray;
  /** 贴花覆盖：非 0 表示该像素属于贴花 */
  decals: Uint8ClampedArray;
  width: number;
  height: number;
  /** 轮廓向内收缩的像素数 */
  erodePx: number;
  /** 贴花向外扩张的像素数 */
  dilatePx: number;
}

/** 单通道二值化：把任意通道值折成 0/255 */
function binarize(src: Uint8ClampedArray, threshold = 128): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 1) out[i] = src[i] >= threshold ? 255 : 0;
  return out;
}

/** 可分离的最小值滤波（腐蚀）：窗口内取最小，白区向内收缩 */
function minFilter(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return src.slice();
  const tmp = new Uint8Array(src.length);
  // 横向
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let v = 255;
      const from = Math.max(0, x - radius);
      const to = Math.min(width - 1, x + radius);
      for (let i = from; i <= to; i += 1) {
        const s = src[row + i];
        if (s < v) v = s;
      }
      tmp[row + x] = v;
    }
  }
  // 纵向
  const out = new Uint8Array(src.length);
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let v = 255;
      const from = Math.max(0, y - radius);
      const to = Math.min(height - 1, y + radius);
      for (let i = from; i <= to; i += 1) {
        const s = tmp[i * width + x];
        if (s < v) v = s;
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

/** 可分离的最大值滤波（膨胀）：窗口内取最大，白区向外扩张 */
function maxFilter(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return src.slice();
  const tmp = new Uint8Array(src.length);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let v = 0;
      const from = Math.max(0, x - radius);
      const to = Math.min(width - 1, x + radius);
      for (let i = from; i <= to; i += 1) {
        const s = src[row + i];
        if (s > v) v = s;
      }
      tmp[row + x] = v;
    }
  }
  const out = new Uint8Array(src.length);
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let v = 0;
      const from = Math.max(0, y - radius);
      const to = Math.min(height - 1, y + radius);
      for (let i = from; i <= to; i += 1) {
        const s = tmp[i * width + x];
        if (s > v) v = s;
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

/** 生成重绘遮罩：255=重画，0=保留 */
export function buildEditMask(input: MaskInput): Uint8Array {
  const { width, height } = input;
  const body = binarize(input.silhouette);
  const decal = binarize(input.decals);
  const bodyEroded = minFilter(body, width, height, Math.max(0, Math.round(input.erodePx)));
  const decalDilated = maxFilter(decal, width, height, Math.max(0, Math.round(input.dilatePx)));
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = bodyEroded[i] > 0 && decalDilated[i] === 0 ? 255 : 0;
  }
  return out;
}

/** 把遮罩写进 RGBA 的 alpha：mask=255 的像素置为透明（ComfyUI 里 alpha=0 表示重绘） */
export function applyMaskToAlpha(data: Uint8ClampedArray, mask: Uint8Array) {
  for (let i = 0, p = 0; i < mask.length; i += 1, p += 4) {
    data[p + 3] = mask[i] > 0 ? 0 : 255;
  }
}

/** 统计遮罩覆盖率，便于日志与断言 */
export function maskCoverage(mask: Uint8Array) {
  let hit = 0;
  for (let i = 0; i < mask.length; i += 1) if (mask[i] > 0) hit += 1;
  return mask.length ? hit / mask.length : 0;
}
