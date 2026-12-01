import type { Decal, DesignDoc, SurfaceId, VehicleSpec } from './types';
import { defaultAnchorsForSurface } from './vehicles';

/**
 * 换车适配：把一份设计稿迁到结构不同的另一款车。
 *
 * 三类元素分别处理：
 * - 固定毫米元素（sizing=fixed-mm，签名/门号/赞助商 logo）：保物理宽度，只换比例；
 * - 跟随面元素：保留在面内的相对位置与占比，重新落位；
 * - 绑定板件的元素（panelId）：按同名板件重新居中；目标车没有该板件（如双门车没有后门）
 *   就保留原位并标 needsAttention，交给设计师在 2D 画布上拖。
 */
export interface RetargetReport {
  sourceVehicleId: string;
  targetVehicleId: string;
  /** 保宽重算的固定毫米元素 */
  resizedFixedMm: Array<{ decal: string; widthMm: number }>;
  /** 按目标面比例重新落位的元素 */
  scaled: string[];
  /** 换到目标车对应板件并居中 */
  remappedPanels: Array<{ decal: string; panelId: string }>;
  /** 目标车没有对应板件，需人工定位 */
  missingPanels: Array<{ decal: string; panelId: string; reason: string }>;
  /** 其他需要提示的情况 */
  warnings: string[];
}

export interface RetargetResult {
  design: DesignDoc;
  report: RetargetReport;
}

const MIN_SIZE = 0.02;
const MAX_SIZE = 1.4;

function clamp(n: number, lo = MIN_SIZE, hi = MAX_SIZE) {
  return Math.min(hi, Math.max(lo, n));
}

function surfaceMm(vehicle: VehicleSpec, surface: SurfaceId) {
  const spec = vehicle.surfaces[surface];
  return { widthMm: spec.extent[0] * 1000, heightMm: spec.extent[1] * 1000 };
}

function retargetDecal(
  decal: Decal,
  source: VehicleSpec,
  target: VehicleSpec,
  report: RetargetReport,
): Decal {
  const next: Decal = { ...decal };
  const src = surfaceMm(source, decal.surface);
  const dst = surfaceMm(target, decal.surface);

  // 1) 物理尺寸：换算成毫米再按目标面折回比例
  const srcWmm = decal.sizing === 'fixed-mm' && decal.widthMm ? decal.widthMm : decal.width * src.widthMm;
  const srcHmm = decal.sizing === 'fixed-mm' && decal.heightMm ? decal.heightMm : decal.height * src.heightMm;
  const aspect = srcWmm > 0 ? srcHmm / srcWmm : 1;

  if (decal.sizing === 'fixed-mm') {
    // 保宽：宽度不变，高度按原比例
    next.width = clamp(srcWmm / dst.widthMm);
    next.height = clamp((srcWmm * aspect) / dst.heightMm);
    next.widthMm = Math.round(srcWmm);
    next.heightMm = Math.round(srcWmm * aspect);
    report.resizedFixedMm.push({ decal: decal.name, widthMm: Math.round(srcWmm) });
  } else {
    next.width = clamp(decal.width);
    next.height = clamp(decal.height);
    report.scaled.push(decal.name);
  }

  // 2) 板件：有同名件则居中落位，没有则标记待定
  if (decal.panelId) {
    const panel = (target.panels ?? []).find((p) => p.id === decal.panelId);
    if (panel) {
      const [u0, u1] = panel.uRange;
      const [v0, v1] = panel.vRange;
      next.surface = panel.surface;
      next.u = (u0 + u1) / 2;
      next.v = (v0 + v1) / 2;
      if (decal.sizing !== 'fixed-mm') {
        // 跟随面：在板件框的 88% 内按宽高比内切（先算毫米再折回比例）
        const boxWmm = (u1 - u0) * 0.88 * dst.widthMm;
        const boxHmm = (v1 - v0) * 0.88 * dst.heightMm;
        const fitWmm = Math.min(boxWmm, boxHmm / aspect);
        next.width = clamp(fitWmm / dst.widthMm);
        next.height = clamp((fitWmm * aspect) / dst.heightMm);
      }
      next.needsAttention = false;
      report.remappedPanels.push({ decal: decal.name, panelId: panel.id });
    } else {
      next.needsAttention = true;
      report.missingPanels.push({
        decal: decal.name,
        panelId: decal.panelId,
        reason: `${target.name} 没有 ${decal.panelId} 板件，已保留原车相对位置待人工定位`,
      });
    }
  } else {
    next.needsAttention = false;
  }

  next.u = Number(next.u.toFixed(4));
  next.v = Number(next.v.toFixed(4));
  next.width = Number(next.width.toFixed(4));
  next.height = Number(next.height.toFixed(4));
  return next;
}

export function retargetDesign(design: DesignDoc, source: VehicleSpec, target: VehicleSpec): RetargetResult {
  const report: RetargetReport = {
    sourceVehicleId: source.id,
    targetVehicleId: target.id,
    resizedFixedMm: [],
    scaled: [],
    remappedPanels: [],
    missingPanels: [],
    warnings: [],
  };

  const decals = design.decals.map((d) => retargetDecal(d, source, target, report));

  // 锚点按目标车的面重新铺：旧锚点带的是原车实测位置，直接搬会错位
  const used = new Set<SurfaceId>([
    ...decals.map((d) => d.surface),
    ...design.cutPaths.map((c) => c.surface),
    ...design.paintLayers.map((l) => l.surface),
  ]);
  const anchors = [...used].flatMap((s) => defaultAnchorsForSurface(s));

  // 实测尺寸与试贴回填都是针对原车的，不能带过去
  if (Object.keys(design.surfaceSizes ?? {}).length > 0) {
    report.warnings.push('原车实测面尺寸已清空，需按新车重新量（否则打印比例会沿用旧车）');
  }
  if ((design.panelChecks ?? []).length > 0) {
    report.warnings.push('原车试贴回填已清空，新车需重新试贴');
  }

  const nextDesign: DesignDoc = {
    ...design,
    vehicleId: target.id,
    decals,
    anchors,
    surfaceSizes: {},
    panelChecks: [],
    updatedAt: new Date().toISOString(),
  };

  return { design: nextDesign, report };
}

/** 适配结果的一句话摘要，用于界面与 AI 回复 */
export function summarizeRetarget(report: RetargetReport): string {
  const parts = [
    `保宽 ${report.resizedFixedMm.length} 项`,
    `按面缩放 ${report.scaled.length} 项`,
    `板件重定位 ${report.remappedPanels.length} 项`,
  ];
  if (report.missingPanels.length > 0) parts.push(`待人工定位 ${report.missingPanels.length} 项`);
  return parts.join(' · ');
}