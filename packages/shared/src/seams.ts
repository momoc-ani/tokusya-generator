import type { DesignDoc, PanelSpec, SurfaceId, VehicleSpec } from './types';

/**
 * 跨缝拆片：找出“跨过板件接缝”的贴花，并给每条缝分配一对对位符号。
 *
 * 坐标口径：板件 uRange 与面内比例都是 0..1（0 = 面的一端，1 = 另一端）；
 * 贴花的 u 是 −0.5..0.5 的中心坐标，跨度是 width（相对整面宽度）。
 * 所以贴花在面内占据 [u+0.5−w/2, u+0.5+w/2]。
 */

export interface SeamDecal {
  id: string;
  name: string;
}

export interface SeamCrossing {
  /** 对位符号，如 S1 */
  code: string;
  surface: SurfaceId;
  /** 缝在面内的位置（0..1） */
  u: number;
  /** 缝两侧的板件 id，按面内顺序：[左/下侧, 右/上侧] */
  panels: [string, string];
  /** 跨过这条缝的贴花 */
  decals: SeamDecal[];
}

/** 贴花在面内占据的区间（0..1） */
export function decalSpan(decal: { u: number; width: number }): [number, number] {
  const center = decal.u + 0.5;
  const half = decal.width / 2;
  return [center - half, center + half];
}

function span(panel: PanelSpec): [number, number] {
  return [Math.min(panel.uRange[0], panel.uRange[1]), Math.max(panel.uRange[0], panel.uRange[1])];
}

/**
 * 找出一份设计稿里所有跨缝的贴花，每条缝一个符号（S1、S2…）。
 * 只比较同一面上相邻的两块板件；贴花必须明显越过缝（留 epsilon 余量），
 * 刚好压线的（比如整面板件贴花）不会被误判。
 */
export function findSeamCrossings(design: DesignDoc, vehicle: VehicleSpec, epsilon = 0.004): SeamCrossing[] {
  const panels = vehicle.panels ?? [];
  const bySurface = new Map<SurfaceId, PanelSpec[]>();
  for (const panel of panels) {
    const list = bySurface.get(panel.surface) ?? [];
    list.push(panel);
    bySurface.set(panel.surface, list);
  }

  const crossings: SeamCrossing[] = [];
  let index = 0;

  for (const [surface, list] of bySurface) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => span(a)[0] - span(b)[0]);

    for (let i = 0; i < sorted.length - 1; i += 1) {
      const left = sorted[i];
      const right = sorted[i + 1];
      const [, leftEnd] = span(left);
      const [rightStart] = span(right);
      // 两块板件之间的缝：取两者边界中点（有缝隙时就是缝中心）
      const seamU = (leftEnd + rightStart) / 2;
      if (rightStart < leftEnd - epsilon) continue; // 板件重叠，数据可疑，跳过

      const hit = (design.decals ?? []).filter((decal) => {
        if (!decal.visible || decal.surface !== surface) return false;
        const [from, to] = decalSpan(decal);
        return from < seamU - epsilon && to > seamU + epsilon;
      });
      if (!hit.length) continue;

      index += 1;
      crossings.push({
        code: `S${index}`,
        surface,
        u: Number(seamU.toFixed(4)),
        panels: [left.id, right.id],
        decals: hit.map((decal) => ({ id: decal.id, name: decal.name })),
      });
    }
  }

  return crossings;
}

/** 某块板件参与的缝（用于出图时打对位符号） */
export function seamsForPanel(crossings: SeamCrossing[], panelId: string): SeamCrossing[] {
  return crossings.filter((seam) => seam.panels.includes(panelId));
}

/** 该板件在缝的哪一侧：A=面内靠前（u 小），B=靠后（u 大） */
export function seamSide(seam: SeamCrossing, panelId: string): 'A' | 'B' | undefined {
  if (seam.panels[0] === panelId) return 'A';
  if (seam.panels[1] === panelId) return 'B';
  return undefined;
}


/** 板件在缝的哪一侧 → 缝落在该板件的哪条边（出图时按此加搭接与刀线） */
export interface PanelSeamEdges {
  /** 缝在本件左/下边缘 */
  start?: SeamCrossing;
  /** 缝在本件右/上边缘 */
  end?: SeamCrossing;
}

/**
 * 归纳某块板件两端的缝。
 * A 侧板件（u 小）的缝在自己的右边缘，B 侧（u 大）的缝在左边缘。
 */
export function panelSeamEdges(crossings: SeamCrossing[], panelId: string): PanelSeamEdges {
  const edges: PanelSeamEdges = {};
  for (const seam of crossings) {
    const side = seamSide(seam, panelId);
    if (side === 'A') edges.end = seam;
    else if (side === 'B') edges.start = seam;
  }
  return edges;
}

/** 搭接余量：夹在 0–60mm，缺省 12mm */
export function resolveSeamOverlap(design: { print?: { seamOverlapMm?: number } }): number {
  const raw = design.print?.seamOverlapMm;
  if (typeof raw !== 'number' || Number.isNaN(raw)) return 12;
  return Math.min(60, Math.max(0, raw));
}
