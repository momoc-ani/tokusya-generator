import type { SurfaceId, SurfaceSpec, VehicleSpec } from '@tokusya/shared';
import { loadTriangles, raycast, rotationY, transformSoup, translateSoup, type TriangleSoup } from './geometry';

export interface Normalization {
  /** 是否做过 90° 旋转（长轴对齐 Z） */
  rotateToZ: boolean;
  /** 是否 180° 翻转（车头朝 +Z） */
  flipped: boolean;
  /** 落地居中平移（米） */
  translate: [number, number, number];
}

export interface CalibrationResult {
  spec: {
    mount?: VehicleSpec['mount'];
    targetLength: number;
    rotationY: number;
    bodyMeshes: string[];
    paintMaterials: string[];
    dimensions: NonNullable<VehicleSpec['dimensions']>;
    surfaces: Record<SurfaceId, SurfaceSpec>;
    views: VehicleSpec['views'];
    wheels?: NonNullable<VehicleSpec['wheels']>;
  };
  stats: {
    triangles: number;
    model: { length: number; width: number; height: number };
    hits: Record<string, { distance: number; pointMm: [number, number, number] } | null>;
    frontReliability: 'high' | 'low';
    wheelbase: { valueMm: number; probes: Array<Record<string, unknown>> };
  };
  warnings: string[];
  normalization: Normalization;
}

/** 轴距估算：贴近地面且靠车身两侧的点，沿 Z 聚类出前后轮组 */
function estimateWheelbase(soup: TriangleSoup, L: number, W: number, H: number): number | null {
  const p = soup.positions;
  const zs: number[] = [];
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] < 0.22 * H && Math.abs(p[i]) > 0.4 * W) zs.push(p[i + 2]);
  }
  if (zs.length < 60) return null;

  const bins = 40;
  const minZ = -L / 2;
  const width = L / bins;
  const counts = new Array(bins).fill(0);
  for (const z of zs) {
    const index = Math.min(bins - 1, Math.max(0, Math.floor((z - minZ) / width)));
    counts[index] += 1;
  }

  const peaks = counts
    .map((count, index) => ({ count, z: minZ + (index + 0.5) * width }))
    .filter((bin) => bin.count > 0)
    .sort((a, b) => b.count - a.count);

  if (peaks.length < 2) return null;
  const first = peaks[0];
  const second = peaks.find((bin) => Math.abs(bin.z - first.z) > L * 0.25);
  if (!second) return null;

  const refine = (center: number) => {
    const near = zs.filter((z) => Math.abs(z - center) <= width * 2);
    return near.reduce((sum, v) => sum + v, 0) / Math.max(1, near.length);
  };
  const wheelbase = Math.abs(refine(second.z) - refine(first.z));
  // 真实车轮轴距通常 0.45–0.72 倍车长；超出说明没识别到轮组（如轮毂是独立文件）
  const ratio = wheelbase / L;
  return ratio > 0.45 && ratio < 0.72 ? wheelbase : null;
}

/**
 * 轮拱法测轴距：沿车身侧面等距打水平射线，轮拱开口处射线会“陷进去”，
 * 这些 z 区间聚成两簇，两簇中心距即轴距（对轮毂为独立文件的模型有效）。
 */
function estimateWheelbaseFromArches(
  soup: TriangleSoup,
  L: number,
  W: number,
  H: number,
  debug?: Array<Record<string, unknown>>,
): number | null {
  const heights = [0.42, 0.34, 0.26, 0.5];
  let best: number | null = null;

  for (const ratioY of heights) {
    const samples: Array<{ z: number; x: number | null }> = [];
    const step = L / 260;
    const y = H * ratioY;

    for (let z = -L / 2 + step; z <= L / 2 - step; z += step) {
      const hit = raycast(soup, [W / 2 + 2, y, z], [-1, 0, 0], 6);
      samples.push({ z, x: hit ? hit.point[0] : null });
    }
    const xs = samples.filter((s) => s.x !== null).map((s) => s.x as number).sort((a, b) => a - b);
    if (xs.length < 40) {
      debug?.push({ height: ratioY, reason: 'too-few-hits', hits: xs.length });
      continue;
    }
    const panelX = xs[Math.floor(xs.length / 2)];
    const archZs = samples.filter((s) => s.x === null || s.x < panelX - 0.1).map((s) => s.z);

    const clusters: number[][] = [];
    for (const z of archZs) {
      const last = clusters[clusters.length - 1];
      if (!last || z - last[last.length - 1] > 0.35) clusters.push([z]);
      else last.push(z);
    }
    const centers = clusters
      .filter((cluster) => cluster.length >= 4)
      .map((cluster) => cluster.reduce((sum, v) => sum + v, 0) / cluster.length);

    debug?.push({
      height: Number(ratioY.toFixed(2)),
      panelX: Number(panelX.toFixed(2)),
      archSamples: archZs.length,
      centers: centers.map((c) => Number(c.toFixed(2))),
    });

    // 车头/车尾的断口也会形成“开口”，按 |z| 过滤掉两端
    const middle = centers.filter((z) => Math.abs(z) < L * 0.42);
    if (middle.length >= 2) {
      middle.sort((a, b) => a - b);
      const wheelbase = middle[middle.length - 1] - middle[0];
      const ratio = wheelbase / L;
      if (ratio > 0.45 && ratio < 0.72) {
        best = wheelbase;
        break;
      }
    }
  }

  return best;
}

function normalizeDeg(deg: number): number {
  let value = deg % 360;
  if (value > 180) value -= 360;
  if (value <= -180) value += 360;
  return value;
}

function size(soup: TriangleSoup) {
  const { min, max } = soup.bbox;
  return { w: max[0] - min[0], h: max[1] - min[1], d: max[2] - min[2] };
}

/** 顶部 18% 的顶点（车顶/座舱）平均 z：座舱偏后 → 车头在另一侧 */
function cabinBias(soup: TriangleSoup): number {
  const { max } = soup.bbox;
  const threshold = max[1] - size(soup).h * 0.18;
  let sum = 0;
  let count = 0;
  const p = soup.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] >= threshold) {
      sum += p[i + 2];
      count++;
    }
  }
  return count ? sum / count : 0;
}

const IGNORE_PATTERN =
  /glass|window|tire|tyre|wheel|light|lamp|seat|plate|mirror|logo|brake|caliper|trim|rubber|fabric|carpet|interior|玻璃|轮胎|轮毂|灯|座椅|车牌|后视镜|摄像头|橡胶|黑塑料|卡钳|车标|尾标|格栅|内饰|地毯/i;
const PAINT_PATTERN = /paint|carpaint|body|车漆|shell|cheshengwaike/i;

interface ProbeTarget {
  surface: SurfaceId;
  dir: [number, number, number];
  /** 世界坐标下的目标点 */
  target: [number, number, number];
  /** 采样平面步长（米） */
  step: number;
}

function findProbe(soup: TriangleSoup, t: ProbeTarget, range = 3, stepScale = 1, minFacing = -0.35) {
  const [dx, dy, dz] = t.dir;
  // 参考轴要与射线方向尽量垂直，否则叉积退化、网格搜索失效
  const ref: [number, number, number] = Math.abs(dx) < 0.7 ? [1, 0, 0] : [0, 1, 0];
  const ax: [number, number, number] = [
    ref[1] * dz - ref[2] * dy,
    ref[2] * dx - ref[0] * dz,
    ref[0] * dy - ref[1] * dx,
  ];
  const ay: [number, number, number] = [dy * ax[2] - dz * ax[1], dz * ax[0] - dx * ax[2], dx * ax[1] - dy * ax[0]];
  const norm = (v: [number, number, number]): [number, number, number] => {
    const len = Math.hypot(...v) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  };
  const a = norm(ax);
  const b = norm(ay);

  const offsets: Array<[number, number]> = [];
  for (let i = -range; i <= range; i++) for (let j = -range; j <= range; j++) offsets.push([i, j]);

  let best: { hit: ReturnType<typeof raycast>; score: number } | null = null;

  for (const [i, j] of offsets) {
    const origin: [number, number, number] = [
      t.target[0] + a[0] * i * t.step * stepScale + b[0] * j * t.step * stepScale - dx * 2.0,
      t.target[1] + a[1] * i * t.step * stepScale + b[1] * j * t.step * stepScale - dy * 2.0,
      t.target[2] + a[2] * i * t.step * stepScale + b[2] * j * t.step * stepScale - dz * 2.0,
    ];
    const hit = raycast(soup, origin, t.dir, 8);
    if (!hit) continue;
    // 法线朝外作为加权而非硬门槛：OBJ/FBX 常出现绕序不一致
    const facing = hit.normal[0] * dx + hit.normal[1] * dy + hit.normal[2] * dz;
    const outwardBonus = facing < minFacing ? 0 : 0.15;

    // 统一取离目标点最近的命中：既避开内饰/底板，也不会偏向风挡边缘
    const score =
      -Math.hypot(hit.point[0] - t.target[0], hit.point[1] - t.target[1], hit.point[2] - t.target[2]) +
      outwardBonus;

    if (!best || score > best.score) best = { hit, score };
  }

  return best?.hit ?? null;
}

export async function calibrateVehicle(
  file: string,
  targetLength?: number,
  frontMode: 'auto' | 'keep' | 'flip' = 'auto',
  wheels?: { file: string; url: string },
): Promise<CalibrationResult> {
  const warnings: string[] = [];
  let soup = await loadTriangles(file);
  const original = soup;
  const dims0 = size(soup);

  // 1. 长轴对齐到 Z
  const rotateToZ = dims0.w > dims0.d;
  if (rotateToZ) soup = transformSoup(soup, rotationY(90));

  // 2. 车头判定：哪个方向的前部更矮（有引擎盖），哪个就是车头
  const probeHoodHeight = (target: TriangleSoup) => {
    const d = size(target);
    const hit = findProbe(target, {
      surface: 'hood',
      dir: [0, -1, 0],
      target: [0, d.h * 0.92, d.d * 0.30],
      step: d.w * 0.06,
    });
    return hit ? hit.point[1] : null;
  };

  let shouldFlip = false;
  if (frontMode === 'flip') shouldFlip = true;
  else if (frontMode === 'keep') shouldFlip = false;
  else {
    const flipped = transformSoup(soup, rotationY(180));
    const keepHood = probeHoodHeight(soup);
    const flipHood = probeHoodHeight(flipped);
    // 前部更矮的一侧是车头
    shouldFlip = flipHood !== null && (keepHood === null || flipHood < keepHood);
    if (shouldFlip) warnings.push('按「前部更矮」判定车头在 -Z，已旋转 180°；如不对可手动指定 front。');
  }
  if (shouldFlip) soup = transformSoup(soup, rotationY(180));

  // 3. 落地 + 居中
  const { min, max } = soup.bbox;
  const translate: [number, number, number] = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2];
  soup = translateSoup(soup, ...translate);

  let dims = size(soup);

  // 按目标车长缩放，保证探针与命中点都是真实米制（很多模型是厘米/毫米级）
  let scale = 1;
  if (targetLength && dims.d > 0 && Math.abs(dims.d - targetLength) > 1e-3) {
    scale = targetLength / dims.d;
    soup = transformSoup(soup, [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1]);
    dims = size(soup);
  }

  const L = dims.d;
  const W = dims.w;
  const H = dims.h;

  const probes: ProbeTarget[] = [
    { surface: 'hood', dir: [0, -1, 0], target: [0, H * 0.92, L * 0.30], step: W * 0.06 },
    { surface: 'roof', dir: [0, -1, 0], target: [0, H * 0.98, -L * 0.04], step: W * 0.06 },
    { surface: 'left', dir: [1, 0, 0], target: [-W / 2, H * 0.45, 0], step: H * 0.06 },
    { surface: 'right', dir: [-1, 0, 0], target: [W / 2, H * 0.45, 0], step: H * 0.06 },
    { surface: 'front', dir: [0, 0, -1], target: [0, H * 0.42, L / 2], step: W * 0.06 },
    { surface: 'rear', dir: [0, 0, 1], target: [0, H * 0.46, -L / 2], step: W * 0.06 },
  ];

  const extents: Record<SurfaceId, [number, number]> = {
    hood: [W * 0.58, L * 0.26],
    roof: [W * 0.50, L * 0.30],
    left: [L * 0.56, H * 0.50],
    right: [L * 0.56, H * 0.50],
    front: [W * 0.72, H * 0.30],
    rear: [W * 0.72, H * 0.28],
  };

  const hits: CalibrationResult['stats']['hits'] = {};
  const surfaces = {} as Record<SurfaceId, SurfaceSpec>;

  for (const probe of probes) {
    const hit = findProbe(soup, probe) ?? findProbe(soup, probe, 6, 1.7, -0.1);
    if (!hit) {
      warnings.push(`${probe.surface} 未命中，已用目标点兜底，请在探针面板微调。`);
      const fallback: [number, number, number] = probe.target;
      surfaces[probe.surface] = {
        normal: [-probe.dir[0], -probe.dir[1], -probe.dir[2]],
        extent: extents[probe.surface],
        probe: {
          origin: [fallback[0] / W + 0.5, fallback[1] / H, fallback[2] / L + 0.5],
          dir: probe.dir,
        },
      };
      hits[probe.surface] = null;
      continue;
    }

    const pointMm: [number, number, number] = [
      Math.round(hit.point[0] * 1000),
      Math.round(hit.point[1] * 1000),
      Math.round(hit.point[2] * 1000),
    ];
    hits[probe.surface] = { distance: Number(hit.distance.toFixed(3)), pointMm };

    // 探针原点要落在车身外侧，否则客户端射线会从表面直接射空
    const spanAlongDir = Math.abs(probe.dir[0]) * W + Math.abs(probe.dir[1]) * H + Math.abs(probe.dir[2]) * L;
    const offset = 0.6 * spanAlongDir;
    const originWorld: [number, number, number] = [
      hit.point[0] - probe.dir[0] * offset,
      hit.point[1] - probe.dir[1] * offset,
      hit.point[2] - probe.dir[2] * offset,
    ];

    surfaces[probe.surface] = {
      normal: [-probe.dir[0], -probe.dir[1], -probe.dir[2]],
      extent: extents[probe.surface],
      probe: {
        origin: [originWorld[0] / W + 0.5, originWorld[1] / H, originWorld[2] / L + 0.5].map((v) =>
          Number(v.toFixed(3)),
        ) as [number, number, number],
        dir: probe.dir,
      },
    };
  }

  const archDebug: Array<Record<string, unknown>> = [];
  const wheelbase =
    estimateWheelbaseFromArches(soup, L, W, H, archDebug) ?? estimateWheelbase(soup, L, W, H);
  if (!wheelbase) warnings.push('未识别到轮拱/轮组，轴距留空（可手动填）。');

  // 独立轮毂文件：只取半径与宽度（文件通常只有一只轮子）
  let wheelSpec: NonNullable<VehicleSpec['wheels']> | undefined;
  if (wheels) {
    try {
      const wheelSoup = await loadTriangles(wheels.file);
      const wd = size(wheelSoup);
      const radiusM = (Math.max(wd.w, wd.d, wd.h) / 2) * scale;
      const widthM = Math.min(wd.w, wd.d, wd.h) * scale;
      if (wheelbase) {
        wheelSpec = {
          glbUrl: wheels.url,
          wheelbaseMm: Math.round(wheelbase * 1000),
          trackMm: Math.round(W * 1000 * 0.75),
          radiusMm: Math.round(radiusM * 1000),
        };
        warnings.push(
          `轮毂已并入：半径 ${Math.round(radiusM * 1000)}mm、宽 ${Math.round(widthM * 1000)}mm；轮距按车宽 0.75 估算，可在面板修正。`,
        );
      } else {
        warnings.push('已加载轮毂文件，但未测出轴距，暂不写入轮毂配置。');
      }
    } catch (err) {
      warnings.push(`轮毂文件解析失败：${(err as Error).message}`);
    }
  }

  const bodyMeshes = original.paintMeshNames.length
    ? original.paintMeshNames
    : original.meshNames.filter((name) => !IGNORE_PATTERN.test(name));
  const paintMaterials = original.materialNames.filter((name) => PAINT_PATTERN.test(name));
  if (!paintMaterials.length) warnings.push('未识别到车漆材质，换漆会退回“主网格”策略。');

  return {
    spec: {
      // 标定在服务端把模型转到了「车头 +Z」，客户端要施加同一个 Y 旋转
      // three 的 rotateY(θ) 把 +X 转到 -Z，所以对齐 Z 需要 -90°；翻转再 +180°
      rotationY: normalizeDeg((rotateToZ ? -90 : 0) + (shouldFlip ? 180 : 0)),
      targetLength: Number((targetLength ?? L).toFixed(3)),
      bodyMeshes,
      paintMaterials,
      dimensions: {
        length: Math.round(L * 1000),
        width: Math.round(W * 1000),
        height: Math.round(H * 1000),
        wheelbase: Math.round((wheelbase ?? 0) * 1000),
      },
      surfaces,
      views: {
        front: [0, 0.14, 1],
        side: [1, 0.1, 0],
        top: [0, 1, 0.0001],
        rear: [0, 0.14, -1],
      },
      ...(wheelSpec ? { wheels: wheelSpec } : {}),
    },
    stats: {
      triangles: soup.triangles,
      model: { length: Number(L.toFixed(2)), width: Number(W.toFixed(2)), height: Number(H.toFixed(2)) },
      hits,
      frontReliability: shouldFlip ? 'low' : 'high',
      wheelbase: { valueMm: wheelbase ? Math.round(wheelbase * 1000) : 0, probes: archDebug },
    },
    warnings,
    normalization: { rotateToZ, flipped: shouldFlip, translate },
  };
}