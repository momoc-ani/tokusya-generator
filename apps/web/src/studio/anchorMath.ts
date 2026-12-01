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
