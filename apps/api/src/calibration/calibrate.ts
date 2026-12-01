import type { SurfaceId, SurfaceSpec, VehicleSpec } from '@tokusya/shared';
import { loadTriangles, raycast, rotationY, type Mat4, type TriangleSoup } from './geometry';

export interface CalibrationResult {
  spec: {
    mount: VehicleSpec['mount'];
    targetLength: number;
    rotationY: number;
    bodyMeshes: string[];
    paintMaterials: string[];
    dimensions: NonNullable<VehicleSpec['dimensions']>;
    surfaces: Record<SurfaceId, SurfaceSpec>;
    views: VehicleSpec['views'];
  };
  stats: {
    triangles: number;
    model: { length: number; width: number; height: number };
    hits: Record<string, { distance: number; pointMm: [number, number, number] } | null>;
    frontReliability: 'high' | 'low';
  };
  warnings: string[];
}

function applyMatrixToSoup(soup: TriangleSoup, m: Mat4): TriangleSoup {
  const p = soup.positions;
  const out = new Float32Array(p.length);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i];
    const y = p[i + 1];
    const z = p[i + 2];
    const nx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const ny = m[1] * x + m[5] * y + m[9] * z + m[13];
    const nz = m[2] * x + m[6] * y + m[10] * z + m[14];
    out[i] = nx;
    out[i + 1] = ny;
    out[i + 2] = nz;
    if (nx < min[0]) min[0] = nx;
    if (ny < min[1]) min[1] = ny;
    if (nz < min[2]) min[2] = nz;
    if (nx > max[0]) max[0] = nx;
    if (ny > max[1]) max[1] = ny;
    if (nz > max[2]) max[2] = nz;
  }
  return { ...soup, positions: out, bbox: { min, max } };
}

function translateSoup(soup: TriangleSoup, dx: number, dy: number, dz: number): TriangleSoup {
  const m: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1];
  return applyMatrixToSoup(soup, m);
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
  /glass|window|tire|tyre|wheel|light|lamp|seat|plate|mirror|logo|brake|caliper|trim|rubber|glass|玻璃|轮胎|轮毂|灯|座椅|车牌|后视镜|摄像头|橡胶|黑塑料|卡钳|车标|尾标|格栅/i;
const PAINT_PATTERN = /paint|carpaint|body|车漆|shell|cheshengwaike/i;

interface ProbeTarget {
  surface: SurfaceId;
  dir: [number, number, number];
  /** 世界坐标下的目标点 */
  target: [number, number, number];
  /** 采样平面步长（米） */
  step: number;
}

function findProbe(soup: TriangleSoup, t: ProbeTarget, range = 3) {
  const [dx, dy, dz] = t.dir;
  const ref: [number, number, number] = Math.abs(dy) > 0.5 ? [1, 0, 0] : [0, 0, 1];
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
  offsets.sort((p, q) => p[0] * p[0] + p[1] * p[1] - (q[0] * q[0] + q[1] * q[1]));

  for (const [i, j] of offsets) {
    const origin: [number, number, number] = [
      t.target[0] + a[0] * i * t.step + b[0] * j * t.step - dx * 2.0,
      t.target[1] + a[1] * i * t.step + b[1] * j * t.step - dy * 2.0,
      t.target[2] + a[2] * i * t.step + b[2] * j * t.step - dz * 2.0,
    ];
    const hit = raycast(soup, origin, t.dir, 8);
    if (!hit) continue;
    // 法线必须朝向射线来向（面朝外）
    const facing = hit.normal[0] * dx + hit.normal[1] * dy + hit.normal[2] * dz;
    if (facing > -0.35) continue;
    return hit;
  }
  return null;
}

export async function calibrateVehicle(
  file: string,
  targetLength?: number,
  frontMode: 'auto' | 'keep' | 'flip' = 'auto',
): Promise<CalibrationResult> {
  const warnings: string[] = [];
  let soup = await loadTriangles(file);
  const original = soup;
  const dims0 = size(soup);

  // 1. 长轴对齐到 Z
  if (dims0.w > dims0.d) {
    soup = applyMatrixToSoup(soup, rotationY(90));
  }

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
    const flipped = applyMatrixToSoup(soup, rotationY(180));
    const keepHood = probeHoodHeight(soup);
    const flipHood = probeHoodHeight(flipped);
    // 前部更矮的一侧是车头
    shouldFlip = flipHood !== null && (keepHood === null || flipHood < keepHood);
    if (shouldFlip) warnings.push('按「前部更矮」判定车头在 -Z，已旋转 180°；如不对可手动指定 front。');
  }
  if (shouldFlip) soup = applyMatrixToSoup(soup, rotationY(180));

  // 3. 落地 + 居中
  const { min, max } = soup.bbox;
  soup = translateSoup(soup, -(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2);

  const dims = size(soup);
  const L = dims.d;
  const W = dims.w;
  const H = dims.h;
  const scale = targetLength ? targetLength / L : 1;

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
    const hit = findProbe(soup, probe);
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
      Math.round((hit.point[0] / scale) * 1000),
      Math.round((hit.point[1] / scale) * 1000),
      Math.round((hit.point[2] / scale) * 1000),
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

  const bodyMeshes = original.paintMeshNames.length
    ? original.paintMeshNames
    : original.meshNames.filter((name) => !IGNORE_PATTERN.test(name));
  const paintMaterials = original.materialNames.filter((name) => PAINT_PATTERN.test(name));
  if (!paintMaterials.length) warnings.push('未识别到车漆材质，换漆会退回“主网格”策略。');

  return {
    spec: {
      mount: { upAxis: 'y', frontAxis: 'z', frontSign: 1 },
      targetLength: Number((targetLength ?? L).toFixed(3)),
      rotationY: 0,
      bodyMeshes,
      paintMaterials,
      dimensions: {
        length: Math.round((L / scale) * 1000),
        width: Math.round((W / scale) * 1000),
        height: Math.round((H / scale) * 1000),
        wheelbase: 0,
      },
      surfaces,
      views: {
        front: [0, 0.14, 1],
        side: [1, 0.1, 0],
        top: [0, 1, 0.0001],
        rear: [0, 0.14, -1],
      },
    },
    stats: {
      triangles: soup.triangles,
      model: { length: Number(L.toFixed(2)), width: Number(W.toFixed(2)), height: Number(H.toFixed(2)) },
      hits,
      frontReliability: shouldFlip ? 'low' : 'high',
    },
    warnings,
  };
}