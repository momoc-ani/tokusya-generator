/**
 * 2D 画布的镜像显示换算。
 *
 * 画布把「面内坐标」画到 0..1 的画布空间：x = u + 0.5、y = 0.5 − v。
 * 镜像开关只翻转显示方向（让车头出现在画布左侧或右侧），
 * 存储的贴花 / 锚点 / 笔画 / 刀线仍是面内坐标，打印与 3D 完全不受影响。
 */

/** 面内坐标（−0.5..0.5）→ 画布横向 0..1 */
export function surfaceUToCanvas(u: number, mirror: boolean) {
  return mirror ? 1 - (u + 0.5) : u + 0.5;
}

/** 画布横向 0..1 → 面内坐标（−0.5..0.5），用于把指针位置写回数据 */
export function canvasToSurfaceU(x: number, mirror: boolean) {
  return (mirror ? 1 - x : x) - 0.5;
}

/** 面内比例（0..1，与板件 uRange 同尺度）→ 画布横向 0..1 */
export function unitToCanvas(x: number, mirror: boolean) {
  return mirror ? 1 - x : x;
}

/** 画布横向 0..1 → 面内比例 0..1（与 unitToCanvas 互逆；镜像换算自反） */
export function canvasToUnit(x: number, mirror: boolean) {
  return mirror ? 1 - x : x;
}

/** 板件 uRange → 画布上的左边界与宽度（百分比） */
export function panelBox(uRange: readonly [number, number], mirror: boolean) {
  const left = Math.min(uRange[0], uRange[1]);
  const right = Math.max(uRange[0], uRange[1]);
  return {
    leftPct: unitToCanvas(mirror ? right : left, mirror) * 100,
    widthPct: (right - left) * 100,
  };
}

/**
 * 侧面 u+ 是否指向车头。
 * 3D 帧里 right = (−n_z, 0, n_x)，故 right.z = −normal.x：
 * 左侧面 normal.x=−1 → u+ 指车头（+1），右侧面相反（−1）；非侧面为 0。
 */
export function frontSignForNormal(normalX: number) {
  return Math.sign(-normalX);
}

/** 当前显示下，车头是否在画布右侧 */
export function frontAtRight(frontSign: number, mirror: boolean) {
  if (frontSign === 0) return false;
  return frontSign > 0 ? !mirror : mirror;
}

/** 笔画 / 刀线的画布像素换算（存储是面内比例） */
export function paintXToPx(x: number, widthPx: number, mirror: boolean) {
  return unitToCanvas(x, mirror) * widthPx;
}
