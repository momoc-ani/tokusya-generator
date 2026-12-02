import type { Decal, LiveryStyle, PanelSpec, PrintSettings, SurfaceId } from './types';
import { SURFACE_IDS, SURFACE_LABELS } from './types';

/**
 * 印前检查：把「打出来才发现」的问题提前到出图前。
 * 纯函数，只吃设计稿里的字段 + 板件表，不碰文件与渲染。
 */

export type PreflightLevel = 'pass' | 'warn' | 'fail';

export type PreflightItem = {
  id: string;
  level: PreflightLevel;
  title: string;
  detail: string;
};

export type PreflightInput = {
  print: PrintSettings;
  paint: { color: string };
  decals: Decal[];
  panels: PanelSpec[];
  /** 每个面的实测尺寸（毫米），缺省表示还在用车模推算值 */
  surfaceSizes: Partial<Record<SurfaceId, { widthMm: number; heightMm: number }>>;
  surfaceCurvature?: Partial<Record<SurfaceId, number>>;
  paintLayerCount?: number;
  /** 涂装风格：满版/带背景时不套用留白目标 */
  liveryStyle?: LiveryStyle;
};

/** 白底留白目标：≥60%（真实痛车实拍口径），按外接框估算覆盖率 */
export const WHITE_SPACE_TARGET = 0.6;

export type PreflightReport = {
  items: PreflightItem[];
  summary: { pass: number; warn: number; fail: number };
  ok: boolean;
};

/** 出血：车膜包边至少 8mm，太小会在边缘露底 */
const BLEED_GOOD = 8;
const BLEED_MIN = 4;
/** 跨缝搭接低于 6mm 时，拼贴错位会把缝露出来 */
const SEAM_MIN = 6;
/** 前后保、引擎盖这类曲面件建议 5–8% 展开量 */
const CURVED_SURFACES: SurfaceId[] = ['front', 'rear', 'hood'];

/** 贴花在 0..1 面坐标里的占位（含旋转后的外接框，近似：横竖各自叠加） */
export function decalFootprint(decal: Decal): { u0: number; u1: number; v0: number; v1: number } {
  const rad = (decal.rotation * Math.PI) / 180;
  const w = Math.abs(decal.width * Math.cos(rad)) + Math.abs(decal.height * Math.sin(rad));
  const h = Math.abs(decal.width * Math.sin(rad)) + Math.abs(decal.height * Math.cos(rad));
  const cu = 0.5 + decal.u;
  const cv = 0.5 - decal.v;
  return { u0: cu - w / 2, u1: cu + w / 2, v0: cv - h / 2, v1: cv + h / 2 };
}

/** 该面上所有「内部」板件分缝（0..1 坐标，去掉 0 和 1 两条外边界） */
export function seamLines(panels: PanelSpec[], surface: SurfaceId): { us: number[]; vs: number[] } {
  const us = new Set<number>();
  const vs = new Set<number>();
  for (const panel of panels.filter((p) => p.surface === surface)) {
    for (const u of panel.uRange) if (u > 0.001 && u < 0.999) us.add(Number(u.toFixed(4)));
    for (const v of panel.vRange) if (v > 0.001 && v < 0.999) vs.add(Number(v.toFixed(4)));
  }
  return { us: [...us].sort((a, b) => a - b), vs: [...vs].sort((a, b) => a - b) };
}

/** 贴花横跨了该面的几条缝 */
export function crossedSeams(footprint: ReturnType<typeof decalFootprint>, seams: ReturnType<typeof seamLines>) {
  const crossedU = seams.us.filter((s) => footprint.u0 < s && s < footprint.u1);
  const crossedV = seams.vs.filter((s) => footprint.v0 < s && s < footprint.v1);
  return { count: crossedU.length + crossedV.length, us: crossedU, vs: crossedV };
}

/* --------------------------------- 色彩与专色 -------------------------------- */

export type Cmyk = { c: number; m: number; y: number; k: number };

function hexToRgb(hex: string): [number, number, number] {
  const v = hex.replace('#', '');
  const full = v.length === 3 ? v.split('').map((c) => c + c).join('') : v;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0) as [number, number, number];
}

/** sRGB → CMYK（无色彩管理，GCR 简单换算；只用于提示墨量与印前风险） */
export function rgbToCmyk(hex: string): Cmyk {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return { c: 0, m: 0, y: 0, k: 100 };
  const pct = (v: number) => Math.round(((1 - v - k) / (1 - k)) * 100);
  return { c: pct(r), m: pct(g), y: pct(b), k: Math.round(k * 100) };
}

/**
 * 总墨量（TAC）上限：按「不做减黑（GCR）」的四色直接叠印估算。
 * 带 GCR 的换算会把数值压得很低、永远碰不到上限，那就成了装饰性检查；
 * 这里取最坏情况，涂布纸 ≤300%、非涂布纸 ≤260%。
 */
export function totalInk(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return Math.round(((255 - r) + (255 - g) + (255 - b)) / 255 * 100);
}

/** 标准 100% 单色刀线：印厂认的 CutContour 就是这类纯色 */
const PURE_PROCESS: Record<string, string> = {
  '#ff00ff': 'M100（洋红）',
  '#00ffff': 'C100（青）',
  '#ffff00': 'Y100（黄）',
  '#000000': 'K100（黑）',
};

/** 返回纯色专色名；不是 100% 单色则返回 null */
export function pureProcessColorName(hex: string): string | null {
  const norm = '#' + hex.replace('#', '').toLowerCase();
  const full = norm.length === 4 ? '#' + norm.slice(1).split('').map((c) => c + c).join('') : norm;
  return PURE_PROCESS[full] ?? null;
}

/** 两个十六进制色差（0–255 欧氏距离），用于判断刀线是否够显眼 */
export function colorDistance(a: string, b: string): number {
  const parse = (hex: string) => {
    const v = hex.replace('#', '');
    const full = v.length === 3 ? v.split('').map((c) => c + c).join('') : v;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0);
  };
  const [r1, g1, b1] = parse(a);
  const [r2, g2, b2] = parse(b);
  return Math.round(Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2));
}

/** 只认「角色/立绘/人物/人像」这类命名；主题名（如遐蝶）不算，否则底纹弧带会被误判成角色 */
const CHARACTER_NAME = /角色|立绘|人物|人像|character/i;

/** B 柱：同侧前门与后门之间那段缝（板件 uRange 的间隙），返回 0..1 坐标区间 */
export function bPillarZones(panels: PanelSpec[], surface: SurfaceId): Array<[number, number]> {
  const front = panels.filter((p) => p.surface === surface && /前门/.test(p.name));
  const rear = panels.filter((p) => p.surface === surface && /后门/.test(p.name));
  const zones: Array<[number, number]> = [];
  for (const f of front) {
    for (const r of rear) {
      const fMid = (f.uRange[0] + f.uRange[1]) / 2;
      const rMid = (r.uRange[0] + r.uRange[1]) / 2;
      // 前门靠车头（u 大），B 柱在两者之间
      const [lo, hi] = fMid > rMid ? [r.uRange[1], f.uRange[0]] : [f.uRange[1], r.uRange[0]];
      if (hi - lo >= 0 && hi - lo < 0.12) zones.push([Number(lo.toFixed(4)), Number(hi.toFixed(4))]);
    }
  }
  return zones;
}

export type CoverageCell = { surface: SurfaceId; weight: number };

/**
 * 墨量覆盖率：按贴花外接框在面内做网格并集（200×80 格），按面面积加权。
 * 外接框包含透明边，所以这是**上界估算**——真值只会更低。
 */
export function inkCoverage(decals: Decal[], weights: Partial<Record<SurfaceId, number>>): number {
  const surfaces = [...new Set(decals.filter((d) => d.visible).map((d) => d.surface))];
  if (!surfaces.length) return 0;
  const COLS = 200;
  const ROWS = 80;
  let coveredTotal = 0;
  let weightTotal = 0;

  for (const surface of surfaces) {
    const footprints = decals.filter((d) => d.visible && d.surface === surface).map(decalFootprint);
    const covered = new Uint8Array(COLS * ROWS);
    for (const f of footprints) {
      const c0 = Math.max(0, Math.floor(f.u0 * COLS));
      const c1 = Math.min(COLS - 1, Math.ceil(f.u1 * COLS) - 1);
      const r0 = Math.max(0, Math.floor(f.v0 * ROWS));
      const r1 = Math.min(ROWS - 1, Math.ceil(f.v1 * ROWS) - 1);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) covered[r * COLS + c] = 1;
    }
    let hit = 0;
    for (let i = 0; i < covered.length; i++) hit += covered[i];
    const ratio = hit / covered.length;
    const weight = weights[surface] ?? 1;
    coveredTotal += ratio * weight;
    weightTotal += weight;
  }
  return weightTotal ? Number((coveredTotal / weightTotal).toFixed(4)) : 0;
}

/** 面权重 = 实际面积（实测优先，其次板件尺寸之和，最后按 1 计） */
export function surfaceWeights(input: Pick<PreflightInput, 'surfaceSizes' | 'panels'>): Partial<Record<SurfaceId, number>> {
  const weights: Partial<Record<SurfaceId, number>> = {};
  for (const surface of SURFACE_IDS) {
    const measured = input.surfaceSizes[surface];
    if (measured) {
      weights[surface] = measured.widthMm * measured.heightMm;
      continue;
    }
    const area = input.panels
      .filter((p) => p.surface === surface && p.sizeMm)
      .reduce((sum, p) => sum + (p.sizeMm!.widthMm * p.sizeMm!.heightMm), 0);
    if (area > 0) weights[surface] = area;
  }
  return weights;
}

export function runPreflight(input: PreflightInput): PreflightReport {
  const items: PreflightItem[] = [];
  const { print } = input;
  const visible = input.decals.filter((d) => d.visible);
  const usedSurfaces = [...new Set(visible.map((d) => d.surface))];

  // 1. 出血
  if (print.bleedMm >= BLEED_GOOD) {
    items.push({ id: 'bleed', level: 'pass', title: `出血 ${print.bleedMm}mm`, detail: '包边余量足够' });
  } else if (print.bleedMm >= BLEED_MIN) {
    items.push({
      id: 'bleed',
      level: 'warn',
      title: `出血 ${print.bleedMm}mm 偏少`,
      detail: '门边、轮眉收边建议 ≥ 8mm，否则贴边容易露底',
    });
  } else {
    items.push({
      id: 'bleed',
      level: 'fail',
      title: `出血 ${print.bleedMm}mm 不足`,
      detail: '低于 4mm 基本没法包边，请调到 8mm 以上再出图',
    });
  }

  // 2. 比例补偿
  if (Math.abs(print.scaleFactor - 1) <= 0.05) {
    items.push({ id: 'scale', level: 'pass', title: '比例补偿 100%', detail: '未做额外缩放' });
  } else {
    const pct = Math.round((print.scaleFactor - 1) * 100);
    items.push({
      id: 'scale',
      level: 'warn',
      title: `比例补偿 ${pct > 0 ? '+' : ''}${pct}%`,
      detail: '这个值来自上次纸张校验，换纸/换打印机后请重新校验',
    });
  }

  // 3. 材料拉伸
  if (Math.abs(print.materialStretchPct) > 6) {
    items.push({
      id: 'stretch',
      level: 'warn',
      title: `拉伸补偿 ${print.materialStretchPct}% 偏大`,
      detail: '一般车膜在 0–3%；超过 6% 请确认是实测值而不是笔误',
    });
  } else {
    items.push({
      id: 'stretch',
      level: 'pass',
      title: `拉伸补偿 ${print.materialStretchPct}%`,
      detail: '在常见范围内',
    });
  }

  // 4. 尺寸依据
  const estimated = usedSurfaces.filter((surface) => !input.surfaceSizes[surface]);
  if (estimated.length === 0) {
    items.push({ id: 'sizes', level: 'pass', title: '有图案的面都填了实测尺寸', detail: '出图按实车尺寸走' });
  } else {
    items.push({
      id: 'sizes',
      level: 'warn',
      title: `${estimated.length} 个面仍按车模推算`,
      detail: `${estimated.map((s) => `${s}`).join('、')}：打印前用卷尺实测宽高，误差常在 1–3cm`,
    });
  }

  // 5. 跨缝
  const crossing: string[] = [];
  for (const decal of visible) {
    const seams = seamLines(input.panels, decal.surface);
    const hit = crossedSeams(decalFootprint(decal), seams);
    if (hit.count > 0) crossing.push(`${decal.name}（${hit.count} 条缝）`);
  }
  if (crossing.length === 0) {
    items.push({ id: 'seam', level: 'pass', title: '没有图案跨板件缝', detail: '不需要拼贴对位' });
  } else if (print.seamOverlapMm >= SEAM_MIN) {
    items.push({
      id: 'seam',
      level: 'pass',
      title: `${crossing.length} 个图案跨缝，搭接 ${print.seamOverlapMm}mm`,
      detail: crossing.join('、'),
    });
  } else {
    items.push({
      id: 'seam',
      level: 'warn',
      title: `${crossing.length} 个图案跨缝，搭接只有 ${print.seamOverlapMm}mm`,
      detail: `${crossing.join('、')}；建议搭接 ≥ ${SEAM_MIN}mm，否则拼贴错位会露缝`,
    });
  }

  // 6. 超出画幅
  const overflow = visible.filter((d) => {
    const f = decalFootprint(d);
    return f.u0 < -0.02 || f.u1 > 1.02 || f.v0 < -0.02 || f.v1 > 1.02;
  });
  if (overflow.length === 0) {
    items.push({ id: 'overflow', level: 'pass', title: '图案都在面画幅内', detail: '不会被裁掉' });
  } else {
    items.push({
      id: 'overflow',
      level: 'warn',
      title: `${overflow.length} 个图案超出面边缘`,
      detail: `${overflow.map((d) => d.name).join('、')}：超出部分会按面边界裁掉，确认是有意为之`,
    });
  }

  // 7. 曲面展开
  const flatCurved = CURVED_SURFACES.filter(
    (surface) => usedSurfaces.includes(surface) && !(input.surfaceCurvature?.[surface] ?? 0),
  );
  if (flatCurved.length === 0) {
    const curvedInUse = CURVED_SURFACES.filter((surface) => usedSurfaces.includes(surface));
    items.push({
      id: 'curvature',
      level: 'pass',
      title: curvedInUse.length ? '曲面展开已填' : '没用到曲面件',
      detail: curvedInUse.length ? '前后保、引擎盖按展开量放大' : '图案只落在侧面等平缓面上，无需展开补偿',
    });
  } else {
    items.push({
      id: 'curvature',
      level: 'warn',
      title: `${flatCurved.length} 个曲面件展开量为 0`,
      detail: `${flatCurved.join('、')}：建议填 5–8%，否则贴到弧面上图案会被拉伸挤小`,
    });
  }

  // 8. 绘制层
  if ((input.paintLayerCount ?? 0) > 0) {
    items.push({
      id: 'paint-layers',
      level: 'warn',
      title: `有 ${input.paintLayerCount} 层手绘`,
      detail: '手绘层是投影渲染，不进打印包；需要打印请先烘焙成贴花',
    });
  }

  // 9. 跨面构图：角色头部是否压在 B 柱上
  const characterHits: string[] = [];
  const characterUnknown: string[] = [];
  let characterSeen = 0;
  for (const decal of visible) {
    if (decal.surface !== 'left' && decal.surface !== 'right') continue;
    if (!CHARACTER_NAME.test(decal.name)) continue;
    characterSeen += 1;
    const zones = bPillarZones(input.panels, decal.surface);
    const f = decalFootprint(decal);
    if (!zones.length) {
      characterUnknown.push(`${decal.name}（${SURFACE_LABELS[decal.surface]}）`);
      continue;
    }
    for (const [lo, hi] of zones) {
      if (f.u0 < hi && f.u1 > lo) {
        characterHits.push(`${decal.name}（${SURFACE_LABELS[decal.surface]}，B 柱 ${lo}–${hi}）`);
        break;
      }
    }
  }
  if (characterHits.length > 0) {
    items.push({
      id: 'composition-pillar',
      level: 'fail',
      title: '角色压到了 B 柱',
      detail: `${characterHits.join('、')}：B 柱是门缝折角，图案会断开且贴不平；把角色往前门中前部挪或整体缩小（按图案外接框判断，头是否真压上还要看效果图）`,
    });
  } else if (characterUnknown.length > 0) {
    items.push({
      id: 'composition-pillar',
      level: 'warn',
      title: 'B 柱位置未知，没法判定',
      detail: `${characterUnknown.join('、')}：该面缺少后门板件，量不到前后门之间的缝；先在车系标定里补齐板件`,
    });
  } else if (characterSeen > 0) {
    items.push({
      id: 'composition-pillar',
      level: 'pass',
      title: '角色没有压在 B 柱上',
      detail: '图案外接框与前后门之间的缝不重叠',
    });
  } else {
    items.push({
      id: 'composition-pillar',
      level: 'pass',
      title: '没识别到角色贴花',
      detail: '贴花命名带上「角色 / 立绘」才能检查是否压到 B 柱',
    });
  }

  // 10. 白底留白（满版/带背景风格不适用）
  const ink = inkCoverage(visible, surfaceWeights(input));
  const white = Number((1 - ink).toFixed(4));
  const fullWrap = input.liveryStyle === 'full-wrap';
  if (visible.length === 0) {
    items.push({ id: 'white-space', level: 'pass', title: '空稿', detail: '没有图案也就谈不上留白' });
  } else if (fullWrap) {
    items.push({
      id: 'white-space',
      level: 'pass',
      title: '满版风格，跳过留白目标',
      detail: `本稿声明为满版/带背景（留白约 ${Math.round(white * 100)}%），留白目标只对大留白风格成立；请确认图案本身已带背景、不需要靠车漆底色留白`,
    });
  } else if (white >= WHITE_SPACE_TARGET) {
    items.push({
      id: 'white-space',
      level: 'pass',
      title: `留白 ${Math.round(white * 100)}%`,
      detail: '达到 60% 留白目标（按贴花外接框估算，实际通常更宽）',
    });
  } else if (white >= 0.4) {
    items.push({
      id: 'white-space',
      level: 'warn',
      title: `留白 ${Math.round(white * 100)}%，不足 60%`,
      detail: '默认大留白风格下，图案铺得太满会盖住车身线条；留白按外接框估，透明边多的图案实际会更宽。若确实是满版/带背景设计，把风格标成「满版」即可不再套用此目标',
    });
  } else {
    items.push({
      id: 'white-space',
      level: 'warn',
      title: `留白只剩 ${Math.round(white * 100)}%`,
      detail: '几乎整面铺满。大留白风格下成车会显得闷，建议收掉一部分底纹；确实是满版/带背景设计则把风格标成「满版」，此项自动跳过',
    });
  }

  // 11. 色彩空间：出图链是 sRGB，深色还要看总墨量
  const tac = totalInk(input.paint.color);
  const cmyk = rgbToCmyk(input.paint.color);
  const swatch = `C${cmyk.c} M${cmyk.m} Y${cmyk.y} K${cmyk.k}`;
  if (tac >= 290) {
    items.push({
      id: 'color-space',
      level: 'fail',
      title: `叠印墨量 ${tac}%，接近四色满版`,
      detail: `主色 ${input.paint.color} 折算 ${swatch}：不做减黑时四色几乎叠满，深色大面会透背、干燥慢；深色改用单黑（K 通道）或让印厂做 GCR`,
    });
  } else if (tac >= 260) {
    items.push({
      id: 'color-space',
      level: 'warn',
      title: `叠印墨量 ${tac}%，超过非涂布纸上限`,
      detail: `主色 ${input.paint.color} 折算 ${swatch}：涂布纸 300% 封顶，非涂布纸要压到 260% 以内，深色面尤其注意`,
    });
  } else {
    items.push({
      id: 'color-space',
      level: 'pass',
      title: `总墨量 ${tac}%（${swatch}）`,
      detail: '出图链是 sRGB，目前没有做 CMYK 转换；印厂要 CMYK 出片时按这个值转，大面积高饱和色会偏暗',
    });
  }

  // 12. 专色刀线（老设计稿可能没这个字段，兜底用惯例色）
  const cutLineColor = print.cutLineColor ?? '#ff00ff';
  const pureName = pureProcessColorName(cutLineColor);
  if (pureName) {
    items.push({
      id: 'cutline-spot',
      level: 'pass',
      title: `刀线 ${cutLineColor} = ${pureName}`,
      detail: '符合 CutContour 惯例；导出 PDF 时要建成专色并命名 CutContour（画面上一条粉线印厂认不出来）',
    });
  } else {
    items.push({
      id: 'cutline-spot',
      level: 'warn',
      title: `刀线 ${print.cutLineColor} 不是 100% 单色`,
      detail: '专色刀线要用 100% 单色（M100 #ff00ff / C100 / Y100），否则印厂的割字机识别不到；改完记得在 PDF 里命名为 CutContour',
    });
  }

  // 13. 刀线可识别
  const contrast = colorDistance(print.cutLineColor, input.paint.color);
  if (contrast >= 60) {
    items.push({ id: 'cutline', level: 'pass', title: `刀线 ${print.cutLineColor}`, detail: `与车身色差 ${contrast}，够显眼` });
  } else {
    items.push({
      id: 'cutline',
      level: 'warn',
      title: `刀线色差只有 ${contrast}`,
      detail: '和车身主色太接近，出图后裁切员可能找不到刀线，换个高对比专色',
    });
  }

  // 兜底：没图案的面都提示（避免「以为会打出来」）
  const emptySurfaces = SURFACE_IDS.filter((s) => !usedSurfaces.includes(s));
  if (visible.length === 0) {
    items.push({ id: 'empty', level: 'fail', title: '没有任何可见图案', detail: '出图只会得到纯底材色' });
  } else if (emptySurfaces.length > 0) {
    items.push({
      id: 'empty',
      level: 'pass',
      title: `${emptySurfaces.length} 个面没有图案`,
      detail: '这些面不会出图，属正常',
    });
  }

  const summary = {
    pass: items.filter((i) => i.level === 'pass').length,
    warn: items.filter((i) => i.level === 'warn').length,
    fail: items.filter((i) => i.level === 'fail').length,
  };
  return { items, summary, ok: summary.fail === 0 };
}
