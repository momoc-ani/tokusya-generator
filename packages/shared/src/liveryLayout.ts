import type { PanelSpec, SurfaceId } from './types';
import { bPillarZones } from './preflight';

/**
 * 痛车构图几何：把「设计意图」换算成面内参数。
 *
 * 之所以单独抽一层：AI 不擅长手算 u/v 与板件边界，硬算出来的贴花经常
 * 压到 B 柱、越出板件、或者跨缝位置算错。这里把「角色落在前门」「色带
 * 从后门扫到前脸」这类意图变成可复算的纯函数，服务端负责执行。
 *
 * 坐标系约定（与 designInputSchema / panelPlacement 一致）：
 *  - s = u + 0.5，面内 0..1 归一化坐标，u=0 为面中心
 *  - t = 0.5 - v，面内 0..1 归一化坐标，v=0 为面中心（t 向下为正）
 *  - 板件 uRange / vRange 都是 s / t 空间
 */

export type SizeClass = 'large' | 'medium' | 'small';
export type VerticalBias = 'upper' | 'center' | 'lower';

/** 角色立绘在板件内的占比（相对板件宽度），留白由 margin 再扣 */
const SIZE_FILL: Record<SizeClass, number> = { large: 0.9, medium: 0.68, small: 0.46 };
/** 竖向重心：t 越小越靠上（车顶方向） */
const VERTICAL_BIAS: Record<VerticalBias, number> = { upper: 0.34, center: 0.5, lower: 0.66 };

export type FaceBox = { s0: number; s1: number; t0: number; t1: number };

/** 面内参数：u/v 为 -0.5..0.5 锚点，width/height 为占面比例 */
export type FaceParams = { u: number; v: number; width: number; height: number; rotation: number };

export function panelBox(panel: PanelSpec): FaceBox {
  const [u0, u1] = panel.uRange;
  const [v0, v1] = panel.vRange;
  return {
    s0: Math.min(u0, u1),
    s1: Math.max(u0, u1),
    t0: Math.min(v0, v1),
    t1: Math.max(v0, v1),
  };
}

export function boxToFace(box: FaceBox, rotation = 0): FaceParams {
  return {
    u: (box.s0 + box.s1) / 2 - 0.5,
    v: 0.5 - (box.t0 + box.t1) / 2,
    width: box.s1 - box.s0,
    height: box.t1 - box.t0,
    rotation,
  };
}

export type PillarAssessment = {
  /** none：完全避开；near：贴近但未压；over：压到 */
  risk: 'none' | 'near' | 'over';
  /** 最近的缝区间（s 空间） */
  zones: Array<[number, number]>;
  /** 与最近缝的净距（s 单位），无缝时为 null */
  gap: number | null;
};

const NEAR_GAP = 0.03;

/** 同一面上相邻板件之间的真实缝隙（B 柱 / 门缝），s 空间 */
export function physicalSeams(panels: PanelSpec[], surface: SurfaceId): Array<[number, number]> {
  const spans = panels
    .filter((p) => p.surface === surface)
    .map(panelBox)
    .sort((a, b) => a.s0 - b.s0);
  const seams: Array<[number, number]> = [];
  for (let i = 0; i + 1 < spans.length; i++) {
    const lo = spans[i].s1;
    const hi = spans[i + 1].s0;
    if (hi > lo + 1e-6) seams.push([Number(lo.toFixed(4)), Number(hi.toFixed(4))]);
  }
  return seams;
}

/** 评估一个横向区间与该面所有板件缝的关系 */
export function assessPillar(box: FaceBox, panels: PanelSpec[], surface: SurfaceId): PillarAssessment {
  const zones = bPillarZones(panels, surface);
  if (!zones.length) return { risk: 'none', zones, gap: null };
  let risk: PillarAssessment['risk'] = 'none';
  let gap: number | null = null;
  for (const [lo, hi] of zones) {
    if (box.s1 > lo && box.s0 < hi) {
      risk = 'over';
      gap = 0;
      continue;
    }
    const dist = box.s0 >= hi ? box.s0 - hi : lo - box.s1;
    if (gap === null || dist < gap) gap = dist;
    if (dist < NEAR_GAP) risk = risk === 'over' ? 'over' : 'near';
  }
  return { risk, zones, gap };
}

export type CharacterPlan = {
  face: FaceParams;
  surface: SurfaceId;
  panelId: string;
  /** 实际宽度 / 期望宽度（1 = 没被压缩） */
  fit: number;
  pillar: PillarAssessment;
  notes: string[];
};

/**
 * 把角色立绘放进指定板件：按尺寸档与素材比例算框，再检查 B 柱。
 * 期望放不下时按比例压缩而不是溢出，保证「不压柱」优先于「尽量大」。
 */
export function planCharacterPlacement(opts: {
  panel: PanelSpec;
  /** 素材宽高比（宽 / 高） */
  aspect: number;
  size?: SizeClass;
  vertical?: VerticalBias;
  /** 相对板件宽度的单边留白，默认 0.05 */
  margin?: number;
  /** 同车全部板件，用于 B 柱判断 */
  panels?: PanelSpec[];
}): CharacterPlan {
  const size = opts.size ?? 'medium';
  const vertical = opts.vertical ?? 'center';
  const margin = opts.margin ?? 0.05;
  const box = panelBox(opts.panel);
  const pw = Math.max(1e-6, box.s1 - box.s0);
  const ph = Math.max(1e-6, box.t1 - box.t0);
  const aspect = opts.aspect > 0 ? opts.aspect : 1;

  const fill = Math.max(0.05, SIZE_FILL[size] * (1 - 2 * margin));
  const desiredWidth = pw * SIZE_FILL[size];
  let width = pw * fill;
  let height = width / aspect;
  const notes: string[] = [];

  if (height > ph * fill) {
    height = ph * fill;
    width = height * aspect;
    notes.push(`素材偏高，按板件高度收窄到 ${Math.round((width / desiredWidth) * 100)}%`);
  }

  const sc = (box.s0 + box.s1) / 2;
  let tc = box.t0 + ph * VERTICAL_BIAS[vertical];
  const halfH = height / 2;
  tc = Math.min(Math.max(tc, box.t0 + halfH), box.t1 - halfH);

  const out: FaceBox = {
    s0: Math.max(box.s0, sc - width / 2),
    s1: Math.min(box.s1, sc + width / 2),
    t0: Math.max(box.t0, tc - halfH),
    t1: Math.min(box.t1, tc + halfH),
  };

  const pillar = assessPillar(out, opts.panels ?? [opts.panel], opts.panel.surface);
  if (pillar.risk === 'near') notes.push('角色贴近 B 柱，建议再收一点宽度');
  if (pillar.risk === 'over') notes.push('角色压到 B 柱，必须收窄或换板件');

  return {
    face: boxToFace(out),
    surface: opts.panel.surface,
    panelId: opts.panel.id,
    fit: Number((width / desiredWidth).toFixed(4)),
    pillar,
    notes,
  };
}

export type BandPlan = {
  face: FaceParams;
  surface: SurfaceId;
  from: number;
  to: number;
  /** 跨了几条板件缝（>0 就要按跨缝拆片输出） */
  seamCount: number;
  seamPositions: number[];
  notes: string[];
};

/**
 * 沿车身长轴安排一条主色带。from/to 是 s 空间（0..1）的起止。
 * 跨缝时两侧各留 overlap 的搭接量，打印才有拼贴余量。
 */
export function planBand(opts: {
  surface: SurfaceId;
  from: number;
  to: number;
  /** 带宽占面高比例，默认 0.16 */
  heightFrac?: number;
  /** 带中心 v（-0.5..0.5），默认 -0.12（腰线以下） */
  vertical?: number;
  rotation?: number;
  /** 跨缝时每侧搭接量（s 单位），默认 0.02 */
  overlap?: number;
  panels?: PanelSpec[];
}): BandPlan {
  const heightFrac = opts.heightFrac ?? 0.16;
  const vertical = opts.vertical ?? -0.12;
  const rotation = opts.rotation ?? 0;
  const overlap = opts.overlap ?? 0.02;
  const from = Math.min(opts.from, opts.to);
  const to = Math.max(opts.from, opts.to);

  // 用真实缝隙（相邻板件之间的空隙），不是板件边界线：
  // 边界线是数学分界，缝隙才是实车上会断开贴纸的地方。
  const gaps = opts.panels ? physicalSeams(opts.panels, opts.surface) : [];
  const seamPositions = gaps
    .filter(([lo, hi]) => hi > from && lo < to)
    .map(([lo, hi]) => Number(((lo + hi) / 2).toFixed(4)));
  const notes: string[] = [];
  let width = to - from;
  if (seamPositions.length) {
    width += 2 * overlap;
    notes.push(`色带跨 ${seamPositions.length} 条板件缝，需按跨缝拆片输出并成对标注对位符号`);
  }

  const face: FaceParams = {
    u: (from + to) / 2 - 0.5,
    v: vertical,
    width: Number(Math.min(1.4, width).toFixed(4)),
    height: heightFrac,
    rotation,
  };
  if (notes.length === 0) notes.push('色带未跨缝，可直接整面出图');
  return { face, surface: opts.surface, from, to, seamCount: seamPositions.length, seamPositions, notes };
}

export type ScatterItem = { u: number; v: number; width: number; height: number; rotation: number };

/** 可复现的伪随机数（mulberry32），同一个 seed 永远同一批落点 */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 散点底纹：可复现的落点集合。用同一 seed 重新生成会得到同一批点，
 * 方便客户提意见后原样重出一版。
 */
export function planScatter(opts: {
  count: number;
  seed: number;
  /** 落点区域（s/t 空间），默认整面 */
  region?: { s0: number; s1: number; t0: number; t1: number };
  /** 最小间距（s 单位），默认 0.08 */
  minDistance?: number;
  /** 单个占面比例 */
  scale?: number;
  maxTries?: number;
}): ScatterItem[] {
  const region = opts.region ?? { s0: 0.02, s1: 0.98, t0: 0.02, t1: 0.98 };
  const minDistance = opts.minDistance ?? 0.08;
  const scale = opts.scale ?? 0.1;
  const maxTries = opts.maxTries ?? 40;
  const rand = mulberry32(opts.seed);
  const out: ScatterItem[] = [];

  for (let i = 0; i < opts.count; i++) {
    let picked: { s: number; t: number } | null = null;
    for (let tries = 0; tries < maxTries; tries++) {
      const s = region.s0 + rand() * (region.s1 - region.s0);
      const t = region.t0 + rand() * (region.t1 - region.t0);
      const ok = out.every((item) => {
        const du = (item.u + 0.5 - s) * 1;
        const dv = (0.5 - item.v - t) * 1;
        return Math.hypot(du, dv) >= minDistance;
      });
      if (ok) {
        picked = { s, t };
        break;
      }
    }
    if (!picked) continue;
    out.push({
      u: Number((picked.s - 0.5).toFixed(4)),
      v: Number((0.5 - picked.t).toFixed(4)),
      width: scale,
      height: scale,
      rotation: Math.round(rand() * 60 - 30),
    });
  }
  return out;
}
