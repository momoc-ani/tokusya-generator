import { SURFACE_IDS, type SurfaceId } from './types';

/**
 * 批注锚点：面内坐标（u 沿面宽、v 沿面高，原点在面中心，范围约 ±0.5）。
 * 与设计锚点 Anchor 同一个坐标系，渲染端可直接复用锚点绘制。
 */

export type CommentAnchor = { surface: SurfaceId; u: number; v: number };

/** 面内坐标允许范围：贴花在 ±0.5 内，批注放宽到 ±0.55 便于点在边缘 */
export const ANCHOR_LIMIT = 0.55;

export function clampAnchorCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-ANCHOR_LIMIT, Math.min(ANCHOR_LIMIT, Number(value.toFixed(3))));
}

/** 只有左右侧面，u 轴才沿车身长度方向（u+ 指车头）；其它面的 u 是横向，不能套「前/后」 */
const LENGTH_AXIS_SURFACES: SurfaceId[] = ['left', 'right'];

export function anchorZone(anchor: CommentAnchor): string {
  const u = clampAnchorCoord(anchor.u);
  const v = clampAnchorCoord(anchor.v);
  const vertical = v > 0.15 ? '上' : v < -0.15 ? '下' : '中';
  if (!LENGTH_AXIS_SURFACES.includes(anchor.surface)) return vertical;
  const longitudinal = u > 0.15 ? '前' : u < -0.15 ? '后' : '中';
  return `${longitudinal}${vertical}`;
}

/** 给店家和客户看的一句话位置描述：左侧身 · 中部偏上（u 0.12 / v 0.21） */
export function describeAnchor(anchor: CommentAnchor, surfaceLabel: string): string {
  const u = clampAnchorCoord(anchor.u);
  const v = clampAnchorCoord(anchor.v);
  return `${surfaceLabel} · ${anchorZone(anchor)}（u ${u} / v ${v}）`;
}

/** 越界或非数字一律判无效，避免把脏数据写进分享文件 */
export function isValidAnchor(input: unknown): input is CommentAnchor {
  if (!input || typeof input !== 'object') return false;
  const a = input as Partial<CommentAnchor>;
  if (!a.surface || !SURFACE_IDS.includes(a.surface)) return false;
  if (typeof a.u !== 'number' || typeof a.v !== 'number') return false;
  if (!Number.isFinite(a.u) || !Number.isFinite(a.v)) return false;
  return Math.abs(a.u) <= 0.6 && Math.abs(a.v) <= 0.6;
}

/**
 * 有锚点的排前面（按面 → 从上到下 → 从前到后），没锚点的按时间垫底。
 * 锚点/非锚点不能混着比较，否则排序不满足传递性。
 */
export function sortAnchored<T extends { createdAt: string; anchor?: CommentAnchor }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (!!a.anchor !== !!b.anchor) return a.anchor ? -1 : 1;
    if (!a.anchor || !b.anchor) return a.createdAt.localeCompare(b.createdAt);
    if (a.anchor.surface !== b.anchor.surface) return a.anchor.surface.localeCompare(b.anchor.surface);
    if (a.anchor.v !== b.anchor.v) return b.anchor.v - a.anchor.v;
    if (a.anchor.u !== b.anchor.u) return b.anchor.u - a.anchor.u;
    return a.createdAt.localeCompare(b.createdAt);
  });
}
