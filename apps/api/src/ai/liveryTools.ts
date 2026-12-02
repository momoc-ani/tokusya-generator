import fs from 'node:fs';
import path from 'node:path';

import {
  bPillarZones,
  listVehiclePanels,
  mirrorDecalsToOtherSide,
  planBand,
  planCharacterPlacement,
  planScatter,
  runPreflight,
  SURFACE_LABELS,
  type Decal,
  type LiveryStyle,
  type MediaAsset,
  type PanelSpec,
  type SizeClass,
  type SurfaceId,
  type VerticalBias,
} from '@tokusya/shared';
import { MEDIA_DIR, addMedia, listMedia, newId } from '../store';
import { resolveVehicle } from '../vehicles';
import { surfaceSize } from '../media/print';
import { enqueueJob } from '../jobs';
import type { DesignEditor, ToolOutcome } from './tools';

/**
 * 意图级工具层。
 *
 * 为什么不让 AI 直接算 u/v：贴花坐标是「面内 -0.5~0.5 锚点 + 占面比例」，
 * 模型手算出来的结果经常压到 B 柱、越出板件、跨缝位置算错。这里把
 * 「角色放前门」「色带从后门扫到前脸」「下部撒底纹」这类**设计意图**
 * 变成服务端可复算的纯函数，AI 只负责表达意图。
 *
 * 与 tools.ts 里已有的低层工具（add_decal / update_decal …）是两层：
 * 意图层负责「排版正确」，低层负责「微调」。
 */

/* ------------------------------ 工具 schema ------------------------------ */

const surfaceEnum = ['hood', 'roof', 'left', 'right', 'front', 'rear'] as const;

export const LIVERY_TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    function: {
      name: 'inspect_vehicle',
      description:
        '读取当前车型的客观事实：整车尺寸、每个钣金件的横向/纵向区间与实测尺寸、B 柱（门缝）位置区间。排版前必读，不要凭印象猜尺寸或板件位置。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_assets',
      description:
        '列出素材库里可用的图案（含 id、名称、标签、来源、像素尺寸）。贴花只能引用这里出现的 id，禁止编造 media_id 或 URL。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: '按名称或标签过滤，留空表示全部' },
          limit: { type: 'number', description: '最多返回条数，默认 20' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'compose_livery',
      description:
        '一次性完成一套痛车构图（推荐首选）：角色立绘落位 + 主色带 + 下部散点底纹，几何由系统按板件资料计算，自动避开 B 柱、跨缝时自动加搭接。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          character_media_id: { type: 'string', description: '角色立绘素材 id；不填则不放角色' },
          character_panel: { type: 'string', description: '角色所在板件 id，如 front-door-l；默认取左侧前门' },
          character_size: { type: 'string', enum: ['large', 'medium', 'small'], description: '角色大小档，默认 medium' },
          character_vertical: { type: 'string', enum: ['upper', 'center', 'lower'], description: '角色竖向重心，默认 center' },
          band_media_id: { type: 'string', description: '色带图案素材 id；不填则不放色带' },
          band_surface: { type: 'string', enum: surfaceEnum, description: '色带所在面，默认 left' },
          band_from: { type: 'number', description: '色带起点（面内归一化 0..1，0=车尾侧，1=车头侧），默认 0.05' },
          band_to: { type: 'number', description: '色带终点，默认 0.95' },
          band_height: { type: 'number', description: '色带高度占面高比例，默认 0.16' },
          scatter_media_id: { type: 'string', description: '散点底纹素材 id；不填则不撒' },
          scatter_surface: { type: 'string', enum: surfaceEnum, description: '散点所在面，默认 left' },
          scatter_count: { type: 'number', description: '散点数量，默认 18' },
          scatter_seed: { type: 'number', description: '散点随机种子，同种子结果可复现，默认 1' },
          style: {
            type: 'string',
            enum: ['sparse', 'full-wrap'],
            description:
              '涂装风格：sparse=大留白（默认，留白目标 ≥60%）；full-wrap=满版/带背景（留白目标自动失效）。客户明确要整版彩绘或带底图时用 full-wrap',
          },
          background_media_id: {
            type: 'string',
            description: '背景/底图素材 id；满版风格下铺满指定面，建议用无缝底纹或自带背景的整版图',
          },
          background_surface: {
            type: 'string',
            enum: surfaceEnum,
            description: '背景所在面，默认 left',
          },
          paint_color: { type: 'string', description: '车身主色 #RRGGBB，可选' },
          paint_finish: { type: 'string', enum: ['gloss', 'satin', 'matte', 'chrome', 'pearl'], description: '车漆质感' },
          mirror: { type: 'boolean', description: '是否同时镜像到另一侧，默认 false' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'place_character',
      description:
        '把一张角色/主视觉立绘放进指定钣金件，自动避开 B 柱并按素材比例收窄，不会溢出板件。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          media_id: { type: 'string', description: '素材 id（来自 list_assets）' },
          panel: { type: 'string', description: '板件 id，如 front-door-l；不填则取左侧前门' },
          size: { type: 'string', enum: ['large', 'medium', 'small'], description: '大小档，默认 medium' },
          vertical: { type: 'string', enum: ['upper', 'center', 'lower'], description: '竖向重心，默认 center' },
          margin: { type: 'number', description: '板件内单边留白比例，默认 0.05' },
        },
      },
      required: ['media_id'],
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'add_band',
      description:
        '沿车身长轴加一条主色带（痛车的视线引导骨架）。跨门缝时自动记录跨缝信息，出图会按板件拆片并成对标注对位符号。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          media_id: { type: 'string', description: '色带图案素材 id；不填则用纯色带' },
          color: { type: 'string', description: '纯色带颜色 #RRGGBB，与 media_id 二选一' },
          surface: { type: 'string', enum: surfaceEnum, description: '所在面，默认 left' },
          from: { type: 'number', description: '起点（归一化 0..1，0=车尾侧），默认 0.05' },
          to: { type: 'number', description: '终点，默认 0.95' },
          height: { type: 'number', description: '带高占面高比例，默认 0.16' },
          vertical: { type: 'number', description: '带中心的 v（-0.5~0.5），默认 -0.12（腰线偏下）' },
          rotation: { type: 'number', description: '倾角（度），默认 0' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'add_scatter',
      description:
        '在下部撒一层可复现的散点底纹。系统生成一张带散点的贴图作为一个图层，同 seed 结果一致，便于客户改意见后原样重出。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          media_id: { type: 'string', description: '散点图案素材 id' },
          surface: { type: 'string', enum: surfaceEnum, description: '所在面，默认 left' },
          count: { type: 'number', description: '数量，默认 18' },
          seed: { type: 'number', description: '随机种子，默认 1' },
          scale: { type: 'number', description: '单个散点占面比例，默认 0.1' },
          min_distance: { type: 'number', description: '最小间距（归一化），默认 0.08' },
        },
      },
      required: ['media_id'],
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_wrap',
      description:
        '整车包覆：把一张整版图按世界坐标铺满全车（拉花/整版彩绘）。scale 越小图案越密；需要「每个面单独排版」时不要用它，改用 compose_livery。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          media_id: { type: 'string', description: '整版图素材 id，来自 list_assets' },
          scale: { type: 'number', description: '纹理一格对应的真实尺寸（米），越小图案越密，默认 1.1' },
          opacity: { type: 'number', description: '不透明度 0~1，默认 0.94' },
          rotation: { type: 'number', description: '整体旋转（度），默认 0' },
          enabled: { type: 'boolean', description: '是否启用，默认 true' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'run_preflight',
      description:
        '跑印前检查：出血、比例补偿、拉伸、尺寸依据、跨缝搭接、超出画幅、曲面展开、手绘层、刀线对比度、留白、B 柱压字。有 fail 必须先修再交付。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'export_package',
      description:
        '提交打印包任务（异步入队，立即返回）。panels=板件 1:1 图，tiles=整面 1:1 分块，nest=卷材排版，cutpdf=图案+专色刀线合成 PDF。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['panels', 'tiles', 'nest', 'cutpdf'], description: '打印包类型，默认 panels' },
        },
      },
    },
  },
];

export function liveryToolTitle(name: string, args: Record<string, unknown>): string | undefined {
  switch (name) {
    case 'inspect_vehicle':
      return '读取车型事实';
    case 'list_assets':
      return `列素材 · ${args.query ?? '全部'}`;
    case 'compose_livery':
      return '整版构图';
    case 'place_character':
      return `放角色 · ${args.panel ?? '前门'}`;
    case 'add_band':
      return `加色带 · ${args.surface ?? 'left'}`;
    case 'add_scatter':
      return `撒底纹 · ${args.count ?? 18} 点`;
    case 'set_wrap':
      return `整车包覆 · ${args.enabled === false ? '关闭' : '开启'}`;
    case 'run_preflight':
      return '印前检查';
    case 'export_package':
      return `出打印包 · ${args.kind ?? 'panels'}`;
    default:
      return undefined;
  }
}

/* ------------------------------ 内部工具 ------------------------------ */

function pickMedia(media: MediaAsset[], mediaId?: string, pattern?: string): MediaAsset | undefined {
  if (mediaId) return media.find((m) => m.id === mediaId);
  if (!pattern) return undefined;
  const q = pattern.trim().toLowerCase();
  return (
    media.find((m) => m.name.toLowerCase().includes(q)) ??
    media.find((m) => m.tags.some((t) => t.toLowerCase().includes(q) || q.includes(t.toLowerCase())))
  );
}

function defaultCharacterPanel(panels: PanelSpec[]): PanelSpec | undefined {
  const left = panels.filter((p) => p.surface === 'left');
  return left.find((p) => p.id.includes('front-door')) ?? left[0] ?? panels[0];
}

function aspectOf(asset: MediaAsset | undefined): number {
  if (!asset || !asset.width || !asset.height) return 1;
  return asset.width / asset.height;
}

/** 把散点烘成一张贴图，生成一个图层（而不是几十个小贴花） */
function bakeScatterSvg(opts: {
  mediaUrl: string;
  items: Array<{ u: number; v: number; width: number; height: number; rotation: number }>;
  faceAspect: number;
}): string {
  const W = 2048;
  const H = Math.round(W / Math.max(0.05, opts.faceAspect));
  const parts: string[] = [];
  for (const item of opts.items) {
    const x = (item.u + 0.5) * W;
    const y = (0.5 - item.v) * H;
    const w = item.width * W;
    const h = item.height * H;
    const cx = x + w / 2;
    const cy = y + h / 2;
    parts.push(
      `<image href="${opts.mediaUrl}" x="${(x - w / 2).toFixed(1)}" y="${(y - h / 2).toFixed(1)}" ` +
        `width="${w.toFixed(1)}" height="${h.toFixed(1)}" opacity="0.92" ` +
        `transform="rotate(${item.rotation.toFixed(1)} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`,
    );
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    parts.join('') +
    `</svg>`
  );
}

/* ------------------------------ 工具执行 ------------------------------ */

export async function executeLiveryTool(
  name: string,
  args: Record<string, unknown>,
  editor: DesignEditor,
): Promise<ToolOutcome | undefined> {
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined);
  const num = (k: string) => (typeof args[k] === 'number' ? (args[k] as number) : undefined);
  const bool = (k: string) => (typeof args[k] === 'boolean' ? (args[k] as boolean) : undefined);

  const vehicle = resolveVehicle(editor.doc.vehicleId);
  const panels = listVehiclePanels(vehicle);
  const media = listMedia();

  switch (name) {
    case 'inspect_vehicle': {
      const zones = Object.fromEntries(
        (['hood', 'roof', 'left', 'right', 'front', 'rear'] as SurfaceId[])
          .map((surface) => [surface, bPillarZones(panels, surface)])
          .filter(([, list]) => (list as unknown[]).length),
      );
      return {
        ok: true,
        summary: `${vehicle.name}：${vehicle.dimensions?.length ?? '?'}×${vehicle.dimensions?.width ?? '?'}×${vehicle.dimensions?.height ?? '?'}mm，${panels.length} 个板件`,
        result: {
          vehicle: {
            id: vehicle.id,
            name: vehicle.name,
            dimensions: vehicle.dimensions,
            license: vehicle.license,
            demoOnly: vehicle.demoOnly,
          },
          panels: panels.map((p) => ({
            id: p.id,
            name: p.name,
            surface: p.surface,
            uRange: p.uRange,
            vRange: p.vRange,
            sizeMm: p.sizeMm ?? null,
          })),
          bPillars: zones,
        },
      };
    }

    case 'list_assets': {
      const q = (str('query') ?? '').toLowerCase();
      const limit = Math.min(60, num('limit') ?? 20);
      const hits = media
        .filter((m) => !q || m.name.toLowerCase().includes(q) || m.tags.some((t) => t.toLowerCase().includes(q)))
        .slice(0, limit)
        .map((m) => ({
          id: m.id,
          name: m.name,
          tags: m.tags,
          source: m.source,
          width: m.width,
          height: m.height,
        }));
      return {
        ok: hits.length > 0,
        summary: hits.length ? `素材库可用 ${hits.length} 个` : '素材库无匹配，请让用户上传',
        result: hits,
      };
    }

    case 'compose_livery': {
      const report: string[] = [];
      const placed: Decal[] = [];

      // 涂装风格：大留白（默认）还是满版/带背景。
      // 满版风格下留白目标自动失效，不应该为了凑留白把画面拆碎。
      const styleGiven = str('style') !== undefined;
      const style = (str('style') as LiveryStyle) ?? editor.doc.liveryStyle ?? 'sparse';
      editor.doc.liveryStyle = style;
      report.push(style === 'full-wrap' ? '风格：满版/带背景（留白目标不适用）' : '风格：大留白');

      const bgId = str('background_media_id');
      if (bgId) {
        const asset = pickMedia(media, bgId);
        if (!asset) return { ok: false, summary: `素材 ${bgId} 不存在，先 list_assets` };
        const bgSurface = (str('background_surface') as SurfaceId) ?? 'left';
        const decal = editor.addDecal({
          url: asset.url,
          name: asset.name,
          surface: bgSurface,
          u: 0,
          v: 0,
          width: 1,
          height: 1,
          mediaId: asset.id,
        });
        placed.push(decal);
        report.push(`背景「${asset.name}」铺满${SURFACE_LABELS[bgSurface]}`);
      } else if (style === 'full-wrap') {
        report.push('⚠ 满版风格但未给背景素材，底图需客户确认；没背景的满版会显脏');
      }

      const characterId = str('character_media_id');
      if (characterId) {
        const asset = pickMedia(media, characterId);
        if (!asset) return { ok: false, summary: `素材 ${characterId} 不存在，先 list_assets` };
        const panel =
          panels.find((p) => p.id === str('character_panel')) ?? defaultCharacterPanel(panels);
        if (!panel) return { ok: false, summary: '该车系没有板件资料，无法落角色' };
        const plan = planCharacterPlacement({
          panel,
          aspect: aspectOf(asset),
          size: (str('character_size') as SizeClass) ?? 'medium',
          vertical: (str('character_vertical') as VerticalBias) ?? 'center',
          panels,
        });
        const decal = editor.addDecal({
          url: asset.url,
          name: asset.name,
          surface: plan.surface,
          u: plan.face.u,
          v: plan.face.v,
          width: plan.face.width,
          height: plan.face.height,
          mediaId: asset.id,
          panelId: panel.id,
        });
        placed.push(decal);
        report.push(
          `角色「${asset.name}」落${panel.name}（占面 ${(plan.face.width * 100).toFixed(0)}%×${(plan.face.height * 100).toFixed(0)}%）`,
        );
        if (plan.pillar.risk === 'over') report.push('⚠ 角色压到 B 柱，已按比例收窄，仍需人工确认');
        if (plan.pillar.risk === 'near') report.push('⚠ 角色贴近 B 柱');
      }

      const bandId = str('band_media_id');
      const bandColor = str('color');
      if (bandId || bandColor) {
        const asset = bandId ? pickMedia(media, bandId) : undefined;
        if (bandId && !asset) return { ok: false, summary: `素材 ${bandId} 不存在` };
        const surface = (str('band_surface') as SurfaceId) ?? 'left';
        const plan = planBand({
          surface,
          from: num('band_from') ?? 0.05,
          to: num('band_to') ?? 0.95,
          heightFrac: num('band_height') ?? 0.16,
          vertical: num('vertical') ?? -0.12,
          rotation: num('rotation') ?? 0,
          panels,
        });
        const decal = editor.addDecal({
          url: asset?.url ?? '',
          name: asset?.name ?? `色带 ${bandColor ?? ''}`.trim(),
          surface: plan.surface,
          u: plan.face.u,
          v: plan.face.v,
          width: plan.face.width,
          height: plan.face.height,
          rotation: plan.face.rotation,
          mediaId: asset?.id,
        });
        placed.push(decal);
        report.push(
          `色带从 s=${plan.from.toFixed(2)} 到 ${plan.to.toFixed(2)}，跨缝 ${plan.seamCount} 处`,
        );
        report.push(...plan.notes.map((n) => `· ${n}`));
      }

      const scatterId = str('scatter_media_id');
      if (scatterId) {
        const asset = pickMedia(media, scatterId);
        if (!asset) return { ok: false, summary: `素材 ${scatterId} 不存在` };
        const surface = (str('scatter_surface') as SurfaceId) ?? 'left';
        const items = planScatter({
          count: Math.min(60, num('scatter_count') ?? 18),
          seed: num('scatter_seed') ?? 1,
          scale: num('scale') ?? 0.1,
          minDistance: num('min_distance') ?? 0.08,
        });
        const size = surfaceSize(editor.doc, vehicle, surface);
        const faceAspect = size.widthMm / size.heightMm;
        const svg = bakeScatterSvg({ mediaUrl: asset.url, items, faceAspect });
        const dir = path.join(MEDIA_DIR, 'generated');
        fs.mkdirSync(dir, { recursive: true });
        const fileId = newId('scat_');
        fs.writeFileSync(path.join(dir, `${fileId}.svg`), svg, 'utf8');
        const registered = addMedia({
          id: undefined,
          name: `散点底纹 · ${asset.name}`,
          url: `/files/generated/${fileId}.svg`,
          source: 'builtin',
          tags: ['散点', '底纹'],
          width: 2048,
          height: Math.round(2048 / faceAspect),
        });
        const decal = editor.addDecal({
          url: registered.url,
          name: registered.name,
          surface,
          u: 0,
          v: 0,
          width: 1,
          height: 1,
          mediaId: registered.id,
        });
        placed.push(decal);
        report.push(`下部散点 ${items.length} 个（seed=${num('scatter_seed') ?? 1}）`);
      }

      const color = str('paint_color');
      const finish = str('paint_finish');
      if (color || finish) {
        if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) return { ok: false, summary: '颜色格式需为 #RRGGBB' };
        editor.setPaint({ color, finish });
        report.push(`车漆 ${color ?? '不变'}${finish ? ` / ${finish}` : ''}`);
      }

      if (bool('mirror') && placed.length) {
        const source = placed[0].surface === 'right' ? 'right' : 'left';
        const mirrored = mirrorDecalsToOtherSide(
          editor.doc.decals.filter((d) => placed.some((p) => p.id === d.id)),
          source,
        );
        editor.doc.decals.push(...mirrored);
        editor.summary.added.push(...mirrored.map((d) => `${d.name}（镜像）`));
        report.push(`镜像到${source === 'left' ? '右' : '左'}侧 ${mirrored.length} 项`);
      }

      if (!placed.length && !color && !finish && !styleGiven) {
        return {
          ok: false,
          summary:
            '没有可执行的构图参数：请给 character_media_id / band_media_id / scatter_media_id / background_media_id，或用 style 指定风格',
        };
      }
      return { ok: true, summary: report.join('；'), result: { placed: placed.length, report } };
    }

    case 'place_character': {
      const asset = pickMedia(media, str('media_id'));
      if (!asset) return { ok: false, summary: '素材不存在，先 list_assets' };
      const panel = panels.find((p) => p.id === str('panel')) ?? defaultCharacterPanel(panels);
      if (!panel) return { ok: false, summary: '该车系没有板件资料' };
      const plan = planCharacterPlacement({
        panel,
        aspect: aspectOf(asset),
        size: (str('size') as SizeClass) ?? 'medium',
        vertical: (str('vertical') as VerticalBias) ?? 'center',
        margin: num('margin') ?? 0.05,
        panels,
      });
      const decal = editor.addDecal({
        url: asset.url,
        name: asset.name,
        surface: plan.surface,
        u: plan.face.u,
        v: plan.face.v,
        width: plan.face.width,
        height: plan.face.height,
        mediaId: asset.id,
        panelId: panel.id,
      });
      return {
        ok: true,
        summary:
          `「${asset.name}」落${panel.name}：占面 ${(plan.face.width * 100).toFixed(0)}%×${(plan.face.height * 100).toFixed(0)}%` +
          (plan.notes.length ? `（${plan.notes.join('；')}）` : ''),
        result: { id: decal.id, fit: plan.fit, pillar: plan.pillar.risk },
      };
    }

    case 'add_band': {
      const asset = pickMedia(media, str('media_id'));
      const surface = (str('surface') as SurfaceId) ?? 'left';
      const plan = planBand({
        surface,
        from: num('from') ?? 0.05,
        to: num('to') ?? 0.95,
        heightFrac: num('height') ?? 0.16,
        vertical: num('vertical') ?? -0.12,
        rotation: num('rotation') ?? 0,
        panels,
      });
      const decal = editor.addDecal({
        url: asset?.url ?? '',
        name: asset?.name ?? '色带',
        surface: plan.surface,
        u: plan.face.u,
        v: plan.face.v,
        width: plan.face.width,
        height: plan.face.height,
        rotation: plan.face.rotation,
        mediaId: asset?.id,
      });
      return {
        ok: true,
        summary: `色带 ${SURFACE_LABELS[surface]}：s ${plan.from.toFixed(2)}→${plan.to.toFixed(2)}，跨缝 ${plan.seamCount} 处${plan.notes.length ? `（${plan.notes[0]}）` : ''}`,
        result: { id: decal.id, seamCount: plan.seamCount, seamPositions: plan.seamPositions },
      };
    }

    case 'add_scatter': {
      const asset = pickMedia(media, str('media_id'));
      if (!asset) return { ok: false, summary: '素材不存在，先 list_assets' };
      const surface = (str('surface') as SurfaceId) ?? 'left';
      const count = Math.min(60, num('count') ?? 18);
      const seed = num('seed') ?? 1;
      const items = planScatter({
        count,
        seed,
        scale: num('scale') ?? 0.1,
        minDistance: num('min_distance') ?? 0.08,
      });
      if (!items.length) return { ok: false, summary: '没有可用落点，请减少数量或放宽最小间距' };
      const size = surfaceSize(editor.doc, vehicle, surface);
      const faceAspect = size.widthMm / size.heightMm;
      const svg = bakeScatterSvg({ mediaUrl: asset.url, items, faceAspect });
      const dir = path.join(MEDIA_DIR, 'generated');
      fs.mkdirSync(dir, { recursive: true });
      const fileId = newId('scat_');
      fs.writeFileSync(path.join(dir, `${fileId}.svg`), svg, 'utf8');
      const registered = addMedia({
        id: undefined,
        name: `散点底纹 · ${asset.name}`,
        url: `/files/generated/${fileId}.svg`,
        source: 'builtin',
        tags: ['散点', '底纹'],
        width: 2048,
        height: Math.round(2048 / faceAspect),
      });
      const decal = editor.addDecal({
        url: registered.url,
        name: registered.name,
        surface,
        u: 0,
        v: 0,
        width: 1,
        height: 1,
        mediaId: registered.id,
      });
      return {
        ok: true,
        summary: `散点 ${items.length} 个落${SURFACE_LABELS[surface]}（seed=${seed}，可复现）`,
        result: { id: decal.id, count: items.length },
      };
    }

    case 'set_wrap': {
      const mediaId = str('media_id');
      const asset = mediaId ? pickMedia(media, mediaId) : undefined;
      if (mediaId && !asset) return { ok: false, summary: `素材 ${mediaId} 不存在，先 list_assets` };
      const enabled = bool('enabled') ?? true;
      editor.doc.wrap = {
        enabled,
        url: asset?.url ?? '',
        mediaId: asset?.id,
        scale: num('scale') ?? 1.1,
        offsetX: 0,
        offsetY: 0,
        rotation: num('rotation') ?? 0,
        opacity: num('opacity') ?? 0.94,
      };
      return {
        ok: true,
        summary: enabled
          ? `整车包覆已启用${asset ? `（${asset.name}）` : ''}，纹理 ${editor.doc.wrap.scale}m/格`
          : '整车包覆已关闭',
        result: editor.doc.wrap,
      };
    }

    case 'run_preflight': {
      const report = runPreflight({
        print: editor.doc.print,
        paint: editor.doc.paint,
        decals: editor.doc.decals,
        panels,
        liveryStyle: editor.doc.liveryStyle,
        surfaceSizes: editor.doc.surfaceSizes,
        surfaceCurvature: editor.doc.surfaceCurvature,
        paintLayerCount: editor.doc.paintLayers?.length,
      });
      const fails = report.items.filter((i) => i.level === 'fail');
      const warns = report.items.filter((i) => i.level === 'warn');
      return {
        ok: report.ok,
        summary: `印前检查：${report.summary.pass} 通过 / ${report.summary.warn} 警告 / ${report.summary.fail} 不通过` +
          (fails.length ? `｜不通过：${fails.map((f) => f.title).join('、')}` : '') +
          (warns.length ? `｜警告：${warns.map((w) => w.title).join('、')}` : ''),
        result: report,
      };
    }

    case 'export_package': {
      const kind = (str('kind') as 'panels' | 'tiles' | 'nest' | 'cutpdf') ?? 'panels';
      const job = enqueueJob({
        type: kind,
        designId: editor.doc.id,
        designName: editor.doc.name,
        params: {},
      });
      const label = { panels: '板件 1:1 图', tiles: '整面分块', nest: '卷材排版', cutpdf: '专色刀线 PDF' }[kind];
      return {
        ok: true,
        summary: `已提交「${label}」打印包任务（${job.id}），在「任务队列」看进度`,
        result: { jobId: job.id, type: kind },
      };
    }

    default:
      return undefined;
  }
}
