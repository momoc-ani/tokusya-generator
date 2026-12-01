/**
 * 屏幕点 → 面内锚点：把命中点投到「法线最贴合」的面帧上，换算成 u/v。
 * 抽成纯函数，便于用已知面帧做数值断言（真实点击只负责拿 point / faceNormal）。
 */

export type AnchorFrame = {
  surface: string;
  origin: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  normal: [number, number, number];
  width: number;
  height: number;
};

export type AnchorHit = { surface: string; u: number; v: number };

/** 命中面法线与面帧法线的夹角余弦下限：低于此值说明不是这一面 */
const MIN_ALIGN = 0.35;
/** 面内允许范围（贴花 ±0.5，批注放宽一点到 0.62 以便点在边缘） */
const LIMIT = 0.62;
/** 输出夹紧范围 */
const OUTPUT_LIMIT = 0.55;

const dot = (a: [number, number, number], b: [number, number, number]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];

export function anchorFromHit(
  point: [number, number, number],
  faceNormal: [number, number, number],
  frames: AnchorFrame[],
): AnchorHit | null {
  let best: (AnchorHit & { score: number }) | null = null;

  for (const frame of frames) {
    if (!frame.width || !frame.height) continue;
    const align = dot(faceNormal, frame.normal);
    if (align < MIN_ALIGN) continue;
    const local = sub(point, frame.origin);
    const u = dot(local, frame.right) / frame.width;
    const v = dot(local, frame.up) / frame.height;
    if (Math.abs(u) > LIMIT || Math.abs(v) > LIMIT) continue;
    // 法线贴合度优先，其次才是离面中心近不近
    const score = align - Math.max(Math.abs(u), Math.abs(v)) * 0.5;
    if (!best || score > best.score) best = { surface: frame.surface, u, v, score };
  }

  if (!best) return null;
  const clamp = (n: number) => Math.max(-OUTPUT_LIMIT, Math.min(OUTPUT_LIMIT, Number(n.toFixed(3))));
  return { surface: best.surface, u: clamp(best.u), v: clamp(best.v) };
}

/**
 * 批注定位机位：从面法线方向看过去，距离按面尺寸收一点，保证点的位置在画面中偏大。
 * yaw/pitch 与 CarStudio.frameCamera 的约定一致（度）。
 */
export function focusCameraFor(
  normal: [number, number, number],
  width: number,
  height: number,
): { yaw: number; pitch: number; distance: number } {
  const len = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n: [number, number, number] = [normal[0] / len, normal[1] / len, normal[2] / len];
  // 顶面/底面法线接近竖直，pitch 夹到 78° 避免相机贴到天顶导致视角翻转
  const pitch = Math.max(-78, Math.min(78, Number((Math.asin(n[1]) * 180 / Math.PI).toFixed(1))));
  const yaw = Number((Math.atan2(n[0], n[2]) * 180 / Math.PI).toFixed(1));
  const distance = Math.max(1.2, Math.min(8, Number((Math.max(width, height) * 0.75).toFixed(2))));
  return { yaw, pitch, distance };
}
