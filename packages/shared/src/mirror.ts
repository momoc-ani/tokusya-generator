import type { Decal, SurfaceId } from './types';

/**
 * 左右两侧联动构图。
 *
 * 车身的左侧面与右侧面是镜像关系：左侧面 u+ 指向车头，右侧面 u+ 指向车尾。
 * 所以把左侧的构图搬到右侧时，
 *   1. 位置取反（u → −u），保证同一块板件、同一处物理位置；
 *   2. 图案水平翻转（flipX 取反），外观才是镜面对称，而不是复制一个反向的角色；
 *   3. 旋转取反（rotation → −rotation），文字/斜线才不会被镜像后“倒着走”。
 *
 * v 不变：两侧面都是“上为正”。
 */

const SIDE_PAIR: Partial<Record<SurfaceId, SurfaceId>> = {
  left: 'right',
  right: 'left',
};

/** 找出与该面成镜像关系的另一侧；非侧面返回 undefined */
export function oppositeSide(surface: SurfaceId): SurfaceId | undefined {
  return SIDE_PAIR[surface];
}

export interface MirrorOptions {
  /** 生成 id 的方式，便于测试注入 */
  makeId?: (index: number) => string;
  /** 是否把图案水平翻转（真正镜面外观）；false 时只搬位置 */
  flipArtwork?: boolean;
  /** 名称后缀 */
  suffix?: string;
}

/**
 * 把某一侧（left/right）的贴花镜像到另一侧。
 * 只处理该侧面的贴花，其余不动；返回新数组，不修改入参。
 */
export function mirrorDecalsToOtherSide(
  decals: Decal[],
  from: SurfaceId,
  options: MirrorOptions = {},
): Decal[] {
  const to = oppositeSide(from);
  if (!to) return decals;
  const makeId = options.makeId ?? ((i: number) => `${decals[0]?.id ?? 'dec'}_mirror_${i}`);
  const suffix = options.suffix ?? '（镜像）';
  const flipArtwork = options.flipArtwork ?? true;

  const mirrored: Decal[] = [];
  decals
    .filter((decal) => decal.surface === from)
    .forEach((decal, index) => {
      mirrored.push({
        ...decal,
        id: makeId(index),
        name: `${decal.name}${suffix}`,
        surface: to,
        u: Number((-decal.u).toFixed(4)),
        rotation: Number((-decal.rotation).toFixed(2)),
        flipX: flipArtwork ? !decal.flipX : decal.flipX,
        panelId: decal.panelId
          ? decal.panelId.endsWith('-l')
            ? `${decal.panelId.slice(0, -2)}-r`
            : decal.panelId.endsWith('-r')
              ? `${decal.panelId.slice(0, -2)}-l`
              : decal.panelId
          : undefined,
      });
    });

  // 目标侧已有同名镜像则先清掉，避免反复点击堆叠
  const kept = decals.filter((decal) => decal.surface !== to || !decal.name.endsWith(suffix));
  return [...kept, ...mirrored];
}

/** 判断某侧是否已经做过镜像（供界面显示状态） */
export function hasMirroredCopy(decals: Decal[], from: SurfaceId, suffix = '（镜像）') {
  const to = oppositeSide(from);
  if (!to) return false;
  return decals.some((decal) => decal.surface === to && decal.name.endsWith(suffix));
}
