/**
 * 曲面展开系数（按几何面积算）。
 *
 * 语义面（引擎盖/侧身/车顶…）在打印时被当成一个平面矩形，但实车是曲面：
 * 同一块钣金，曲面面积 > 平面投影面积。差出来的部分就是贴膜时“短一截”的来源。
 *
 * 做法：把落在该语义面投影矩形内的三角面片面积累加，得到曲面面积；
 * 再除以矩形面积，多出来的比例就是展开系数 k：
 *
 *   出图尺寸 = 平面尺寸 × (1 + k)     // 与原有的「曲面系数」同一口径
 *
 * 注意：这里用的是**三角面片面积**而不是模型 UV 面积。
 * 痛车的贴花是投影贴上去的，不依赖模型 UV，所以 UV 面积对打印没有意义；
 * 真正决定用料的是钣金的几何面积。
 */

export type Vec3 = readonly [number, number, number];

export interface SurfaceFrame {
  /** 面中心（世界坐标） */
  origin: Vec3;
  /** 面的外法线 */
  normal: Vec3;
  /** 面内水平方向（对应宽度） */
  right: Vec3;
  /** 面内垂直方向（对应高度） */
  up: Vec3;
  /** 平面的宽/高（与三维同单位） */
  width: number;
  height: number;
}

export interface UnfoldResult {
  /** 该面矩形面积（仅作参考，不参与系数计算） */
  planarArea: number;
  /** 参与统计的三角面面积之和（曲面面积） */
  surfaceArea: number;
  /** 这些三角面投影到平面上的面积之和 */
  projectedArea: number;
  /** 展开系数（surfaceArea / projectedArea − 1），0 表示完全平整 */
  factor: number;
  /** 参与统计的三角面数 */
  triangles: number;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

/**
 * 统计一个语义面的展开系数。
 *
 * @param positions 世界坐标顶点（每 3 个数一个顶点）
 * @param indices   三角面索引；传 null 表示 positions 本身就是三角面序列
 * @param frame     语义面
 * @param facingDot 面片法线与该面外法线的最小点积；0 表示只过滤背面
 */
export function measureUnfold(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  frame: SurfaceFrame,
  // 默认只排除背向面（dot<0）；曲面边缘的三角形法线接近垂直，仍属于这块钣金
  facingDot = 0,
): UnfoldResult {
  const planarArea = frame.width * frame.height;
  // 三角面数量：带索引时是索引数/3，不带索引时是顶点数/3
  const triCount = indices
    ? Math.floor(indices.length / 3)
    : Math.floor(positions.length / 9);
  const halfW = frame.width / 2;
  const halfH = frame.height / 2;
  let surfaceArea = 0;
  let projectedArea = 0;
  let triangles = 0;

  const vertex = (index: number): Vec3 => [
    positions[index * 3],
    positions[index * 3 + 1],
    positions[index * 3 + 2],
  ];

  for (let t = 0; t < triCount; t += 1) {
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;
    const a = vertex(i0);
    const b = vertex(i1);
    const c = vertex(i2);

    const ab = sub(b, a);
    const ac = sub(c, a);
    const n = cross(ab, ac);
    const area = length(n) / 2;
    if (area < 1e-12) continue;

    // 只统计朝外的面：侧面、背面不参与展开面积
    const unitN: Vec3 = [n[0] / (area * 2), n[1] / (area * 2), n[2] / (area * 2)];
    if (dot(unitN, frame.normal) < facingDot) continue;

    // 三角面中心投影到语义面平面，落在矩形内才计入
    const centroid: Vec3 = [
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3,
    ];
    const rel = sub(centroid, frame.origin);
    const du = dot(rel, frame.right);
    const dv = dot(rel, frame.up);
    if (Math.abs(du) > halfW || Math.abs(dv) > halfH) continue;

    surfaceArea += area;
    // 分母用「同一片几何的投影面积」，与矩形大小无关，小面片也能算对
    projectedArea += area * Math.abs(dot(unitN, frame.normal));
    triangles += 1;
  }

  const factor = projectedArea > 0 ? surfaceArea / projectedArea - 1 : 0;
  return { planarArea, surfaceArea, projectedArea, factor, triangles };
}

/** 系数转百分比并保留一位小数（写进 design.surfaceCurvature，单位是 %） */
export function unfoldPercent(result: UnfoldResult): number {
  return Math.round(Math.max(0, result.factor) * 1000) / 10;
}
