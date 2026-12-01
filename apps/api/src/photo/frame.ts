import type { PanelSpec, SurfaceId } from '@tokusya/shared';

/**
 * 实车照片 → 板件坐标。
 *
 * 车主只有几张照片时，先在照片上点出板件的四个角（门缝上沿两端、下沿两端），
 * 再给出这块板件的实测宽高；四点构成一个四边形的透视变换，
 * 照片上的任意一点都能换算成板件内的 u/v，以及照片到毫米的大致比例。
 *
 * 这里只做平面单应变换（homography）。车身曲率造成的误差靠试贴回填吸收，
 * 所以结果只用于建稿构图，不直接当作施工尺寸。
 */

export type Pt = [number, number];

/** 解 3×3 单应矩阵：把 src 四点映射到 dst 四点，返回行主序 9 个数（h22 归一为 1） */
export function solveHomography(src: Pt[], dst: Pt[]): number[] {
  if (src.length !== 4 || dst.length !== 4) throw new Error('单应变换需要 4 组对应点');
  // 8 个未知量 h11..h32，h33=1；每对点给两行方程
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinear(A, b);
  return [...h, 1];
}

function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) < 1e-9) throw new Error('四个点接近共线或重合，无法标定');
    [m[col], m[pivot]] = [m[pivot], m[col]];
    const p = m[col][col];
    for (let k = col; k <= n; k += 1) m[col][k] /= p;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const f = m[row][col];
      if (!f) continue;
      for (let k = col; k <= n; k += 1) m[row][k] -= f * m[col][k];
    }
  }
  return m.map((row) => row[n]);
}

export function applyHomography(h: number[], point: Pt): Pt {
  const [x, y] = point;
  const w = h[6] * x + h[7] * y + h[8];
  if (Math.abs(w) < 1e-9) throw new Error('该点落在无穷远处，检查四角顺序');
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

/** 板件四角在面内 u/v 坐标系里的位置，顺序与照片标注一致：左上、右上、右下、左下 */
export function panelCorners(panel: PanelSpec): Pt[] {
  const [u0, u1] = panel.uRange;
  const [v0, v1] = panel.vRange;
  return [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ];
}

function distance(a: Pt, b: Pt) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export interface PhotoMapping {
  /** 照片坐标（0..1）→ 板件 u/v */
  u: number;
  v: number;
  /** 横向、纵向：每 1.0 归一化长度（整张照片宽/高）对应多少毫米 */
  mmPerUnitX: number;
  mmPerUnitY: number;
  /** 点是否落在四角围成的四边形里 */
  inside: boolean;
}

function pointInQuad(point: Pt, quad: Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const cross = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
    if (Math.abs(cross) < 1e-12) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * 把照片上的点换算到板件坐标。
 * imageAspect 用于把「归一化照片坐标」还原成近似等比的像素距离，比例才不会被拉伸带偏。
 */
export function mapPhotoPoint(
  corners: Pt[],
  panel: PanelSpec,
  sizeMm: { widthMm: number; heightMm: number },
  point: Pt,
  imageAspect = 1,
): PhotoMapping {
  const h = solveHomography(corners, panelCorners(panel));
  const [u, v] = applyHomography(h, point);

  const topPx = Math.hypot((corners[1][0] - corners[0][0]) * imageAspect, corners[1][1] - corners[0][1]);
  const bottomPx = Math.hypot((corners[2][0] - corners[3][0]) * imageAspect, corners[2][1] - corners[3][1]);
  const leftPx = Math.hypot((corners[3][0] - corners[0][0]) * imageAspect, corners[3][1] - corners[0][1]);
  const rightPx = Math.hypot((corners[2][0] - corners[1][0]) * imageAspect, corners[2][1] - corners[1][1]);
  const widthPx = (topPx + bottomPx) / 2;
  const heightPx = (leftPx + rightPx) / 2;
  if (widthPx < 1e-6 || heightPx < 1e-6) throw new Error('四角太挤，照片分辨率不足或选点重复');

  return {
    u: Number(u.toFixed(4)),
    v: Number(v.toFixed(4)),
    mmPerUnitX: sizeMm.widthMm / widthPx,
    mmPerUnitY: sizeMm.heightMm / heightPx,
    inside: pointInQuad(point, corners),
  };
}

/**
 * 照片里四边形的中心，作为没手动点位置时的默认落点。
 * 取对角线交点而不是四角平均：透视下四角平均会偏，对角线交点仍对应板件正中。
 */
export function quadCenter(corners: Pt[]): Pt {
  const [p0, , p2] = corners;
  const [, p1, , p3] = corners;
  const line = (a: Pt, b: Pt) => [a[1] - b[1], b[0] - a[0], a[0] * b[1] - b[0] * a[1]];
  const [a1, b1, c1] = line(p0, p2);
  const [a2, b2, c2] = line(p1, p3);
  const det = a1 * b2 - a2 * b1;
  if (Math.abs(det) < 1e-9) throw new Error('四角退化，无法求中心');
  return [(b1 * c2 - b2 * c1) / det, (c1 * a2 - c2 * a1) / det];
}

export function panelSurface(panel: PanelSpec): SurfaceId {
  return panel.surface;
}