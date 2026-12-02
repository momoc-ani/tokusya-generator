import {
  type Decal,
  type DesignChangeSummary,
  type DesignDoc,
  type MediaAsset,
  type Paint,
  type Provider,
  type SurfaceId,
  SURFACE_LABELS,
  surfaceIdSchema,
  getAllSurfaces,
  getVehicle,
  listVehicleIds,
} from '@tokusya/shared';
import { listMedia, listProviders, newId } from '../store';
import { listAllVehicles, resolveVehicle } from '../vehicles';
import { listVehiclePanels, panelPlacement } from '@tokusya/shared';
import { calibrateVehicle } from '../calibration/calibrate';
import { resolveModelPath, saveVehicleDraft } from '../calibration/drafts';
import { generateWithProvider } from '../media/adapters';
import { LIVERY_TOOL_DEFINITIONS, executeLiveryTool, liveryToolTitle } from './liveryTools';

const FINISH: Record<string, Partial<Paint>> = {
  gloss: { roughness: 0.12, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.04 },
  satin: { roughness: 0.42, metalness: 0.35, clearcoat: 0.65, clearcoatRoughness: 0.22 },
  matte: { roughness: 0.78, metalness: 0.12, clearcoat: 0.18, clearcoatRoughness: 0.6 },
  chrome: { roughness: 0.04, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.02 },
  pearl: { roughness: 0.22, metalness: 0.62, clearcoat: 1, clearcoatRoughness: 0.08 },
};

export class DesignEditor {
  doc: DesignDoc;
  summary: DesignChangeSummary = {
    added: [],
    updated: [],
    removed: [],
    paintChanged: false,
    cameraChanged: false,
    vehicleChanged: false,
  };

  constructor(doc: DesignDoc) {
    this.doc = structuredClone(doc);
  }

  get decals() {
    return this.doc.decals;
  }

  addDecal(input: {
    url: string;
    name: string;
    surface: SurfaceId;
    u?: number;
    v?: number;
    width?: number;
    height?: number;
    rotation?: number;
    opacity?: number;
    blend?: Decal['blend'];
    flipX?: boolean;
    mirror?: boolean;
    mediaId?: string;
    prompt?: string;
    panelId?: string;
    sizing?: Decal['sizing'];
    widthMm?: number;
    heightMm?: number;
  }): Decal {
    const decal: Decal = {
      id: newId('dec_'),
      name: input.name,
      url: input.url,
      surface: input.surface,
      u: clamp(input.u ?? 0, -0.6, 0.6),
      v: clamp(input.v ?? 0, -0.6, 0.6),
      width: clamp(input.width ?? 0.45, 0.02, 1.4),
      height: clamp(input.height ?? 0.45, 0.02, 1.4),
      rotation: clamp(input.rotation ?? 0, -180, 180),
      opacity: clamp(input.opacity ?? 1, 0, 1),
      blend: input.blend ?? 'normal',
      flipX: input.flipX ?? false,
      visible: true,
      mediaId: input.mediaId,
      prompt: input.prompt,
      panelId: input.panelId,
      sizing: input.sizing,
      widthMm: input.widthMm,
      heightMm: input.heightMm,
    };
    this.doc.decals.push(decal);
    this.summary.added.push(decal.name);

    if (input.mirror) {
      const mirrorSurface = decal.surface === 'left' ? 'right' : decal.surface === 'right' ? 'left' : null;
      if (mirrorSurface) {
        this.doc.decals.push({
          ...decal,
          id: newId('dec_'),
          surface: mirrorSurface,
          // 板件也随之换到对侧，换车时才能各找各的门
          panelId: decal.panelId?.endsWith('-l')
            ? `${decal.panelId.slice(0, -2)}-r`
            : decal.panelId?.endsWith('-r')
              ? `${decal.panelId.slice(0, -2)}-l`
              : decal.panelId,
          flipX: !decal.flipX,
        });
        this.summary.added.push(`${decal.name}（对称）`);
      }
    }
    return decal;
  }

  resolveTargets(target?: string): Decal[] {
    if (!target || target === 'all') return this.doc.decals;
    if (target === 'last') return this.doc.decals.slice(-1);
    const bySurface = surfaceIdSchema.safeParse(target);
    if (bySurface.success) return this.doc.decals.filter((d) => d.surface === bySurface.data);
    return this.doc.decals.filter((d) => d.id === target || d.name === target);
  }

  updateDecal(target: string | undefined, patch: Partial<Decal>): Decal[] {
    const targets = this.resolveTargets(target);
    for (const decal of targets) {
      if (patch.u !== undefined) decal.u = clamp(patch.u, -0.6, 0.6);
      if (patch.v !== undefined) decal.v = clamp(patch.v, -0.6, 0.6);
      if (patch.width !== undefined) decal.width = clamp(patch.width, 0.02, 1.4);
      if (patch.height !== undefined) decal.height = clamp(patch.height, 0.02, 1.4);
      if (patch.rotation !== undefined) decal.rotation = clamp(patch.rotation, -180, 180);
      if (patch.opacity !== undefined) decal.opacity = clamp(patch.opacity, 0, 1);
      if (patch.surface !== undefined) decal.surface = patch.surface;
      if (patch.blend !== undefined) decal.blend = patch.blend;
      if (patch.visible !== undefined) decal.visible = patch.visible;
      if (patch.flipX !== undefined) decal.flipX = patch.flipX;
      if (patch.name !== undefined) decal.name = patch.name;
      if (patch.sizing !== undefined) decal.sizing = patch.sizing;
      if (patch.widthMm !== undefined) decal.widthMm = patch.widthMm;
      if (patch.heightMm !== undefined) decal.heightMm = patch.heightMm;
      if (patch.needsAttention !== undefined) decal.needsAttention = patch.needsAttention;
      if (patch.panelId !== undefined) decal.panelId = patch.panelId;
      this.summary.updated.push(decal.name);
    }
    return targets;
  }

  removeDecal(target?: string): number {
    const targets = this.resolveTargets(target);
    const ids = new Set(targets.map((t) => t.id));
    this.doc.decals = this.doc.decals.filter((d) => !ids.has(d.id));
    targets.forEach((t) => this.summary.removed.push(t.name));
    return targets.length;
  }

  setPaint(patch: Partial<Paint> & { finish?: string }): Paint {
    const finish = patch.finish ? FINISH[patch.finish.toLowerCase()] : undefined;
    this.doc.paint = {
      ...this.doc.paint,
      ...(finish ?? {}),
      ...(patch.color ? { color: patch.color } : {}),
      ...(patch.metalness !== undefined ? { metalness: clamp(patch.metalness, 0, 1) } : {}),
      ...(patch.roughness !== undefined ? { roughness: clamp(patch.roughness, 0, 1) } : {}),
      ...(patch.clearcoat !== undefined ? { clearcoat: clamp(patch.clearcoat, 0, 1) } : {}),
      ...(patch.clearcoatRoughness !== undefined
        ? { clearcoatRoughness: clamp(patch.clearcoatRoughness, 0, 1) }
        : {}),
    };
    this.summary.paintChanged = true;
    return this.doc.paint;
  }

  setCamera(patch: Partial<DesignDoc['camera']>): void {
    this.doc.camera = {
      yaw: patch.yaw ?? this.doc.camera.yaw,
      pitch: clamp(patch.pitch ?? this.doc.camera.pitch, -80, 85),
      distance: clamp(patch.distance ?? this.doc.camera.distance, 3, 18),
    };
    this.summary.cameraChanged = true;
  }

  setVehicle(vehicleId: string): boolean {
    if (!getVehicle(vehicleId) || vehicleId === this.doc.vehicleId) return false;
    this.doc.vehicleId = vehicleId;
    this.summary.vehicleChanged = true;
    return true;
  }
}

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

/* --------------------------------- 工具定义 -------------------------------- */

export const TOOL_DEFINITIONS = [
  // 意图级工具放前面：AI 优先看到「排版正确」的入口，低层工具是逃生舱
  ...LIVERY_TOOL_DEFINITIONS,
  {
    type: 'function' as const,
    function: {
      name: 'add_decal',
      description:
        '在车身指定语义面上添加一张贴花。图案必须来自素材库（media_id）或内置图案（pattern），不要臆造 URL。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          surface: { type: 'string', enum: getAllSurfaces() },
          panel: { type: 'string', description: '板件 id（如 front-door-l）；给出时按板件中心自动换算 u/v 与尺寸' },
          width_mm: { type: 'number', description: '锁定物理宽度（毫米）。签名、门号、赞助商 logo 等需要换车不变的元素填这个' },
          media_id: { type: 'string', description: '素材库里的素材 id' },
          pattern: { type: 'string', description: '内置图案名或 id，例如 sakura / 樱花乱舞' },
          u: { type: 'number', description: '面内水平锚点，-0.5 左，0 居中，0.5 右' },
          v: { type: 'number', description: '面内垂直锚点，-0.5 下，0 居中，0.5 上' },
          width: { type: 'number', description: '占该面满幅宽度的比例，0.02-1.4' },
          height: { type: 'number', description: '占该面满幅高度的比例，0.02-1.4' },
          rotation: { type: 'number', description: '面内旋转角度，顺时针为正' },
          opacity: { type: 'number' },
          blend: { type: 'string', enum: ['normal', 'multiply', 'add'] },
          mirror: { type: 'boolean', description: '左右对称面同时贴一张镜像贴花' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'update_decal',
      description: '修改已有贴花的位置、尺寸、角度、透明度或可见性。target 可以是贴花 id、名称、面 id、last 或 all。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          target: { type: 'string' },
          u: { type: 'number' },
          v: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
          rotation: { type: 'number' },
          opacity: { type: 'number' },
          visible: { type: 'boolean' },
          surface: { type: 'string', enum: getAllSurfaces() },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'remove_decal',
      description: '删除贴花。target 可以是贴花 id、名称、面 id、last 或 all。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { target: { type: 'string' } },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_paint',
      description: '设置车漆颜色与质感。color 必须是 #RRGGBB。finish 可选 gloss/satin/matte/chrome/pearl。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          color: { type: 'string' },
          finish: { type: 'string', enum: ['gloss', 'satin', 'matte', 'chrome', 'pearl'] },
          metalness: { type: 'number' },
          roughness: { type: 'number' },
          clearcoat: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_camera',
      description: '调整主视图机位。view 可直接指定 front/side/rear/top/perspective。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          view: { type: 'string', enum: ['front', 'side', 'rear', 'top', 'perspective'] },
          yaw: { type: 'number' },
          pitch: { type: 'number' },
          distance: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_vehicle',
      description: '切换车系。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          vehicle_id: { type: 'string', description: '车系 id，取值见系统提示里的当前车系列表（含已采用标定草稿）' },
        },
        required: ['vehicle_id'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'search_media',
      description: '按关键词检索素材库，返回可用素材。添加贴花前如果用户提到具体图案，先检索。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'generate_image',
      description:
        '调用媒体供应商（本地 ComfyUI 等）生成一张图案。仅在用户明确要求「生成/画一张」时使用；可同时指定贴到哪个面。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          prompt: { type: 'string' },
          provider_id: { type: 'string' },
          model_id: { type: 'string' },
          place_on: { type: 'string', enum: getAllSurfaces() },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'calibrate_vehicle',
      description:
        '对待接入的车模做几何标定：解析模型、归一化朝向与尺寸、推断六个语义面探针，产出车系草稿。用户提到「接入新车/标定车模/调整探针」时使用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '模型路径，相对 web/public 或 data/uploads，如 vehicles/g6/G6.glb' },
          target_length: { type: 'number', description: '目标车长（米），缺省用模型自身长度' },
          front: { type: 'string', enum: ['auto', 'keep', 'flip'], description: '车头朝向判定，默认 auto' },
          wheels_path: { type: 'string', description: '独立轮毂模型路径（可选），用于补半径/轮距并辅助轴距' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_design',
      description: '读取当前设计稿的完整状态（车漆、贴花、机位、车系）。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
    },
  },
];

export function toolTitle(name: string, args: Record<string, unknown>): string {
  const livery = liveryToolTitle(name, args);
  if (livery) return livery;
  switch (name) {
    case 'add_decal':
      return `贴花 → ${SURFACE_LABELS[args.surface as SurfaceId] ?? args.surface}`;
    case 'update_decal':
      return `调整贴花 · ${args.target ?? 'last'}`;
    case 'remove_decal':
      return `删除贴花 · ${args.target ?? 'all'}`;
    case 'set_paint':
      return `车漆 → ${args.color ?? args.finish ?? '调整质感'}`;
    case 'set_camera':
      return `机位 → ${args.view ?? '自定义'}`;
    case 'set_vehicle':
      return `切换车系 → ${args.vehicle_id}`;
    case 'search_media':
      return `检索素材 · ${args.query}`;
    case 'generate_image':
      return `生成图案 · ${String(args.prompt).slice(0, 20)}`;
    case 'calibrate_vehicle':
      return `标定车模 · ${args.path ?? 'G6'}`;
    case 'get_design':
      return '读取设计稿';
    default:
      return name;
  }
}

export interface ToolOutcome {
  ok: boolean;
  summary: string;
  result?: unknown;
}

export function findBuiltinPattern(query: string, media: MediaAsset[]): MediaAsset | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  const builtin = media.filter((m) => m.source === 'builtin');
  return (
    builtin.find((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) ??
    builtin.find((m) => m.tags.some((t) => t.toLowerCase().includes(q) || q.includes(t.toLowerCase())))
  );
}

/* -------------------------------- 工具执行 -------------------------------- */

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  editor: DesignEditor,
): Promise<ToolOutcome> {
  const media = listMedia();
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined);
  const num = (k: string) => (typeof args[k] === 'number' ? (args[k] as number) : undefined);

  // 意图级工具（排版正确的那层）优先
  const livery = await executeLiveryTool(name, args, editor);
  if (livery) return livery;

  switch (name) {
    case 'add_decal': {
      // 支持按板件贴：由板件资料换算面内坐标，AI 只说「左前门」即可
      let surface = surfaceIdSchema.safeParse(args.surface);
      let placement: ReturnType<typeof panelPlacement> | undefined;
      if (str('panel')) {
        const vehicle = resolveVehicle(editor.doc.vehicleId);
        const target = listVehiclePanels(vehicle).find((item) => item.id === str('panel'));
        if (!target) {
          return { ok: false, summary: `该车型没有板件 ${str('panel')}` };
        }
        placement = panelPlacement(target);
        surface = surfaceIdSchema.safeParse(placement.surface);
      }
      if (!surface.success) return { ok: false, summary: '未知贴合面' };
      let asset: MediaAsset | undefined;
      if (str('media_id')) asset = media.find((m) => m.id === args.media_id);
      if (!asset && str('pattern')) asset = findBuiltinPattern(str('pattern')!, media);
      if (!asset) return { ok: false, summary: '素材库里找不到对应图案，请先上传或检索' };
      const decal = editor.addDecal({
        url: asset.url,
        name: asset.name,
        surface: surface.data,
        u: num('u') ?? placement?.u,
        v: num('v') ?? placement?.v,
        width: num('width') ?? placement?.width,
        height: num('height') ?? placement?.height,
        rotation: num('rotation'),
        opacity: num('opacity'),
        blend: str('blend') as Decal['blend'],
        mirror: args.mirror === true,
        mediaId: asset.id,
        // 记下板件来源，换车时才找得到对应件
        panelId: placement ? str('panel') : undefined,
        sizing: placement && typeof args.width_mm === 'number' ? 'fixed-mm' : undefined,
        widthMm: typeof args.width_mm === 'number' ? args.width_mm : undefined,
      });
      return {
        ok: true,
        summary: placement
          ? `已在${SURFACE_LABELS[surface.data]}的${str('panel')}上添加「${asset.name}」`
          : `已在${SURFACE_LABELS[surface.data]}添加「${asset.name}」`,
        result: { id: decal.id },
      };
    }
    case 'update_decal': {
      const targets = editor.updateDecal(str('target'), {
        u: num('u'),
        v: num('v'),
        width: num('width'),
        height: num('height'),
        rotation: num('rotation'),
        opacity: num('opacity'),
        visible: typeof args.visible === 'boolean' ? args.visible : undefined,
        surface: surfaceIdSchema.safeParse(args.surface).success ? (args.surface as SurfaceId) : undefined,
      });
      return { ok: targets.length > 0, summary: targets.length ? `已调整 ${targets.length} 张贴花` : '没有匹配到贴花' };
    }
    case 'remove_decal': {
      const count = editor.removeDecal(str('target'));
      return { ok: count > 0, summary: count ? `已删除 ${count} 张贴花` : '没有匹配到贴花' };
    }
    case 'set_paint': {
      const color = str('color');
      if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) return { ok: false, summary: '颜色格式需为 #RRGGBB' };
      const paint = editor.setPaint({
        color,
        finish: str('finish'),
        metalness: num('metalness'),
        roughness: num('roughness'),
        clearcoat: num('clearcoat'),
      });
      return { ok: true, summary: `车漆改为 ${paint.color}`, result: paint };
    }
    case 'set_camera': {
      const view = str('view');
      const preset: Record<string, { yaw: number; pitch: number; distance: number }> = {
        front: { yaw: 0, pitch: 6, distance: 8.6 },
        side: { yaw: 90, pitch: 4, distance: 8.8 },
        rear: { yaw: 180, pitch: 6, distance: 8.6 },
        top: { yaw: 0, pitch: 78, distance: 9.2 },
        perspective: { yaw: 32, pitch: 12, distance: 8.4 },
      };
      const chosen = view ? preset[view] : undefined;
      editor.setCamera({
        yaw: chosen?.yaw ?? num('yaw'),
        pitch: chosen?.pitch ?? num('pitch'),
        distance: chosen?.distance ?? num('distance'),
      });
      return { ok: true, summary: `机位切到 ${view ?? '自定义角度'}` };
    }
    case 'set_vehicle': {
      const id = str('vehicle_id');
      if (!id) return { ok: false, summary: '缺少 vehicle_id' };
      const known = listAllVehicles().some((vehicle) => vehicle.id === id);
      if (!known) return { ok: false, summary: `未知车系：${id}（可选：${listAllVehicles().map((v) => v.id).join('、')}）` };
      const ok = editor.setVehicle(id);
      return { ok, summary: ok ? `车系切换为 ${resolveVehicle(id).name}` : '车系未变化' };
    }
    case 'search_media': {
      const q = (str('query') ?? '').toLowerCase();
      const hits = media
        .filter((m) => m.name.toLowerCase().includes(q) || m.tags.some((t) => t.toLowerCase().includes(q)))
        .slice(0, 8)
        .map((m) => ({ id: m.id, name: m.name, tags: m.tags, source: m.source }));
      return { ok: hits.length > 0, summary: hits.length ? `找到 ${hits.length} 个素材` : '素材库无匹配', result: hits };
    }
    case 'generate_image': {
      const prompt = str('prompt');
      if (!prompt) return { ok: false, summary: '缺少提示词' };
      const providers = listProviders().filter(
        (p) => p.enabled && p.runtime !== 'upload' && p.runtime !== 'url-import',
      );
      const provider =
        providers.find((p) => p.id === str('provider_id')) ??
        providers.find((p) => p.models.some((m) => m.kind === 'image.generate'));
      if (!provider) return { ok: false, summary: '没有可用的图片供应商' };
      try {
        const { assets } = await generateWithProvider({
          provider,
          prompt,
          modelId: str('model_id'),
        });
        const asset = assets[0];
        if (!asset) return { ok: false, summary: '供应商没有返回产物' };
        const placeOn = surfaceIdSchema.safeParse(args.place_on);
        if (placeOn.success) {
          editor.addDecal({
            url: asset.url,
            name: asset.name,
            surface: placeOn.data,
            width: 0.5,
            height: 0.5,
            mediaId: asset.id,
            prompt,
          });
        }
        return { ok: true, summary: `已生成「${asset.name}」`, result: { id: asset.id, url: asset.url } };
      } catch (err) {
        return { ok: false, summary: (err as Error).message };
      }
    }
    case 'calibrate_vehicle': {
      const resolved = resolveModelPath(str('path') ?? 'vehicles/g6/G6.glb');
      if (!resolved.file) return { ok: false, summary: resolved.error ?? '模型路径不可用' };
      try {
        let wheelArg: { file: string; url: string } | undefined;
        const wheelsPath = str('wheels_path');
        if (wheelsPath) {
          const wheelResolved = resolveModelPath(wheelsPath);
          if (wheelResolved.file) {
            wheelArg = { file: wheelResolved.file, url: `/${wheelsPath.replace(/^\/+/, '')}` };
          }
        }
        const result = await calibrateVehicle(
          resolved.file,
          num('target_length'),
          (str('front') as 'auto' | 'keep' | 'flip') ?? 'auto',
          wheelArg,
        );
        const draft = saveVehicleDraft(result.spec, {
          file: resolved.file,
          stats: result.stats,
          warnings: result.warnings,
          normalization: result.normalization,
        });
        const hitCount = Object.values(result.stats.hits).filter(Boolean).length;
        return {
          ok: true,
          summary: `标定完成：${hitCount}/6 面命中，车长 ${result.stats.model.length}m，草稿 ${draft.id}`,
          result: { spec: result.spec, stats: result.stats, warnings: result.warnings, draftId: draft.id },
        };
      } catch (err) {
        return { ok: false, summary: `标定失败：${(err as Error).message}` };
      }
    }
    case 'get_design':
      return { ok: true, summary: '已读取设计稿', result: editor.doc };
    default:
      return { ok: false, summary: `未知工具 ${name}` };
  }
}

export function providerBrief(providers: Provider[]) {
  return providers.map((p) => ({
    id: p.id,
    name: p.name,
    kind: p.kindLabel,
    models: p.models.map((m) => ({ id: m.id, name: m.name, kind: m.kind })),
    ready: p.runtime === 'upload' || p.runtime === 'url-import' ? true : undefined,
  }));
}