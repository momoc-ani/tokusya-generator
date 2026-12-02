import { z } from 'zod';

/* ------------------------------------------------------------------ *
 * 车身表面：贴花只能落在这些语义面上，AI 与手工编辑共用同一套枚举
 * ------------------------------------------------------------------ */

export const SURFACE_IDS = ['hood', 'roof', 'left', 'right', 'front', 'rear'] as const;
export const surfaceIdSchema = z.enum(SURFACE_IDS);
export type SurfaceId = z.infer<typeof surfaceIdSchema>;

export const SURFACE_LABELS: Record<SurfaceId, string> = {
  hood: '引擎盖',
  roof: '车顶',
  left: '左侧身',
  right: '右侧身',
  front: '前脸',
  rear: '车尾',
};

/** 一个可贴花的语义面。probe 用归一化包围盒坐标（x 左→右，y 下→上，z 后→前）描述射线，用于在任意车模上定位命中点。 */
export interface SurfaceSpec {
  normal: [number, number, number];
  /** 满幅贴花的世界尺寸（米），width × height */
  extent: [number, number];
  probe: {
    origin: [number, number, number];
    dir: [number, number, number];
  };
  /** 该面上的贴花是否允许被镜像（左右对称面） */
  mirrorable?: boolean;
}

/** 板件：语义面之下的真实钣金件（车门/翼子板/保险杠…），承载实测尺寸与施工定位点 */
export const panelSchema = z.object({
  id: z.string(),
  name: z.string(),
  surface: surfaceIdSchema,
  /** 面内范围（0..1，左上原点，y 向下） */
  uRange: z.tuple([z.number(), z.number()]),
  vRange: z.tuple([z.number(), z.number()]),
  /** 实测尺寸（毫米）；缺省按面尺寸 × 范围推算 */
  sizeMm: z.object({ widthMm: z.number().min(20), heightMm: z.number().min(20) }).optional(),
  /** 施工定位点：门角、把手孔等可复找位置（面内归一化） */
  referencePoints: z.array(z.object({ label: z.string(), u: z.number(), v: z.number() })).default([]),
});
export type PanelSpec = z.infer<typeof panelSchema>;

/** 板件中心与尺寸换算成贴花参数（u/v 以面中心为原点，v 向上为正） */
/** 出图时该板件生效的补偿：偏移 + 余量 */
export function panelCompensation(design: { panelChecks?: PanelCheck[]; print?: { bleedMm?: number } }, panelId: string) {
  const check = (design.panelChecks ?? []).find((item) => item.panelId === panelId);
  return {
    checked: !!check,
    offsetXMm: check?.offsetXMm ?? 0,
    offsetYMm: check?.offsetYMm ?? 0,
    bleedMm: check?.marginMm ?? design.print?.bleedMm ?? 0,
    photoUrl: check?.photoUrl,
    checkedAt: check?.checkedAt,
  };
}

export function panelPlacement(panel: PanelSpec) {
  const [u0, u1] = panel.uRange;
  const [v0, v1] = panel.vRange;
  return {
    surface: panel.surface,
    u: (u0 + u1) / 2 - 0.5,
    v: 0.5 - (v0 + v1) / 2,
    width: Math.abs(u1 - u0),
    height: Math.abs(v1 - v0),
  };
}

export interface VehicleSpec {
  id: string;
  name: string;
  subtitle: string;
  license: string;
  /** model：外部模型文件；procedural：代码生成车身（按公开尺寸参数化，几何原创） */
  kind: 'model' | 'procedural';
  /** 模型地址；格式缺省按扩展名判断 */
  modelUrl?: string;
  /** 显式指定格式，覆盖扩展名推断 */
  format?: 'glb' | 'gltf' | 'fbx' | 'obj' | 'stl' | 'usdz';
  /** OBJ 的材质文件（.mtl） */
  mtlUrl?: string;
  /** 归一化目标车长（米），加载后按包围盒等比缩放到该长度 */
  targetLength: number;
  /** 模型自身朝向修正（度）。统一为车头朝 +Z */
  rotationY: number;
  /** 车身网格名，贴花只投影到这些网格上 */
  bodyMeshes: string[];
  /** 玻璃/轮胎等网格名，换漆时跳过 */
  ignoreMeshes?: string[];
  /** 展示用尺寸（毫米），仅作信息呈现 */
  dimensions?: { length: number; width: number; height: number; wheelbase: number };
  /** 模型朝向：upAxis 为建模时的上轴，frontSign 表示车头落在该轴的正/负方向 */
  mount?: { upAxis: 'y' | 'z'; frontAxis: 'x' | 'z'; frontSign: 1 | -1 };
  /** 独立轮毂模型：按轴距/轮距实例化四个 */
  wheels?: { glbUrl: string; wheelbaseMm: number; trackMm: number; radiusMm: number };
  /** 需要参与换漆的材质名 */
  paintMaterials?: string[];
  /** 厂商版权资产：仅本地演示，不可商用分发 */
  demoOnly?: boolean;
  note?: string;
  surfaces: Record<SurfaceId, SurfaceSpec>;
  /** 板件资料（可选）：车门等真实钣金件，带实测尺寸与定位点 */
  panels?: PanelSpec[];
  /** 三视图取景参数：相机方向单位向量 */
  views: {
    front: [number, number, number];
    side: [number, number, number];
    top: [number, number, number];
    rear: [number, number, number];
  };
}

/* ------------------------------------------------------------------ *
 * 设计稿 DSL —— AI 只改这里的语义参数，几何换算在前端完成
 * ------------------------------------------------------------------ */

export const paintSchema = z.object({
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  metalness: z.number().min(0).max(1),
  roughness: z.number().min(0).max(1),
  clearcoat: z.number().min(0).max(1),
  clearcoatRoughness: z.number().min(0).max(1),
});
export type Paint = z.infer<typeof paintSchema>;

export const DEFAULT_PAINT: Paint = {
  color: '#e6e8ef',
  metalness: 0.55,
  roughness: 0.26,
  clearcoat: 1,
  clearcoatRoughness: 0.05,
};

export const decalSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  surface: surfaceIdSchema,
  /** 面内锚点，-0.5 左边/下边，0 居中，0.5 右边/上边 */
  u: z.number().min(-0.6).max(0.6).default(0),
  v: z.number().min(-0.6).max(0.6).default(0),
  /** 相对该面满幅的比例 */
  width: z.number().min(0.02).max(1.4).default(0.45),
  height: z.number().min(0.02).max(1.4).default(0.45),
  rotation: z.number().min(-180).max(180).default(0),
  opacity: z.number().min(0).max(1).default(1),
  blend: z.enum(['normal', 'multiply', 'add']).default('normal'),
  flipX: z.boolean().default(false),
  visible: z.boolean().default(true),
  /** 尺寸语义：proportional 跟面比例；fixed-mm 保物理尺寸（签名、门号等） */
  sizing: z.enum(['proportional', 'fixed-mm']).optional(),
  /** fixed-mm 时的物理宽高（毫米） */
  widthMm: z.number().min(5).max(5000).optional(),
  heightMm: z.number().min(5).max(5000).optional(),
  /** 所属板件（如 front-door-l）；换车按此找对应件 */
  panelId: z.string().optional(),
  /** 换车后找不到对应板件，需人工定位 */
  needsAttention: z.boolean().optional(),
  /** 生成来源，便于溯源 */
  mediaId: z.string().optional(),
  prompt: z.string().optional(),
});
export type Decal = z.infer<typeof decalSchema>;

/** 门店色样：材料 + 色号 + 打样记录，供门店与客户确认 */
export const colorSampleSchema = z.object({
  id: z.string(),
  /** 膜材品牌/型号，如 3M 2080 / 艾利 SW900 */
  material: z.string().default(''),
  /** 色号或打样编号 */
  code: z.string().default(''),
  /** 备注：色差、覆膜、打样日期等 */
  note: z.string().default(''),
  /** 打样照片（素材库地址） */
  photoUrl: z.string().optional(),
  createdAt: z.string(),
});
export type ColorSample = z.infer<typeof colorSampleSchema>;

export const cameraSchema = z.object({
  yaw: z.number().default(32),
  pitch: z.number().default(12),
  distance: z.number().min(2).max(20).default(8.2),
});
export type CameraState = z.infer<typeof cameraSchema>;

/* ------------------------------ 定位锚点 & 打印 ----------------------------- */

/** 锚点用面内归一化坐标描述：u/v ∈ [-0.5, 0.5]，0 为面中心，与贴花同一坐标系 */
export const anchorSchema = z.object({
  id: z.string(),
  surface: surfaceIdSchema,
  label: z.string(),
  u: z.number().min(-0.6).max(0.6),
  v: z.number().min(-0.6).max(0.6),
});
export type Anchor = z.infer<typeof anchorSchema>;

export const printSettingsSchema = z.object({
  paper: z.enum(['A3', 'A4']).default('A3'),
  orientation: z.enum(['landscape', 'portrait']).default('landscape'),
  /** 锚点距纸面画幅边缘的最小留白（毫米） */
  anchorMarginMm: z.number().min(6).max(60).default(14),
  /** 校验标尺长度（毫米） */
  calibrationMm: z.number().min(50).max(300).default(100),
  /** 打印比例补偿系数：实测偏小则 > 1 */
  scaleFactor: z.number().min(0.5).max(2).default(1),
  /** 最近一次校验的实测/理论锚点间距（纸面毫米） */
  measuredMm: z.number().optional(),
  expectedMm: z.number().optional(),
  verifiedAt: z.string().optional(),
  lastCode: z.string().optional(),
  /** 出血：图案外扩，包边/裁切用（毫米） */
  bleedMm: z.number().min(0).max(60).default(10),
  /** 材料拉伸补偿（%）：车膜受热拉伸后变大，出图需按 1/(1+s) 缩 */
  materialStretchPct: z.number().min(-10).max(10).default(0),
  /** 跨缝搭接余量（毫米）：跨缝图案在缝两侧各多留一段，供拼贴重叠 */
  seamOverlapMm: z.number().min(0).max(60).default(12),
  /** 刀线颜色（专色名/十六进制），打印店按此识别裁切层 */
  cutLineColor: z.string().default('#ff00ff'),
});
export type PrintSettings = z.infer<typeof printSettingsSchema>;

export interface PrintSheet {
  surface: SurfaceId;
  surfaceLabel: string;
  /** 车身真实尺寸（毫米） */
  realWidthMm: number;
  realHeightMm: number;
  /** 输出比例，1:4 即 0.25 */
  scale: number;
  /** 纸面锚点间距（毫米），作为打印校验基准 */
  anchorSpacingMm: number;
  anchorLabels: [string, string];
  decalCount: number;
  paper: string;
  url: string;
  code: string;
}

export interface PrintManifest {
  code: string;
  designId: string;
  designName: string;
  vehicleName: string;
  paper: string;
  scaleFactor: number;
  sheets: PrintSheet[];
  warnings: string[];
}

/**
 * 涂装风格：
 *  - sparse    大留白（默认）：少量主体 + 大量白底，是多数痛车的做法
 *  - full-wrap 满版/带背景：整版图案铺满车身，图案自带背景或本身就是整版彩绘
 * 留白目标只对 sparse 是硬要求；full-wrap 下不套用。
 */
export const liveryStyleSchema = z.enum(['sparse', 'full-wrap']).default('sparse');
export type LiveryStyle = z.infer<typeof liveryStyleSchema>;

/** 整车包覆：整版图按世界坐标三向投影铺满车身，用于整版彩绘/拉花 */
export const wrapSchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().default(''),
  /** 纹理一格对应的真实尺寸（米），越小图案越密 */
  scale: z.number().min(0.2).max(4).default(1.1),
  offsetX: z.number().min(-2).max(2).default(0),
  offsetY: z.number().min(-2).max(2).default(0),
  rotation: z.number().min(-180).max(180).default(0),
  opacity: z.number().min(0).max(1).default(0.94),
  mediaId: z.string().optional(),
});
export type Wrap = z.infer<typeof wrapSchema>;

/** 面内绘制笔画：坐标是面内归一化值（0..1，y 向下），与贴花共用同一套面空间 */
export const strokeSchema = z.object({
  id: z.string(),
  tool: z.enum(['brush', 'eraser']),
  color: z.string(),
  /** 笔宽，占面宽的比例 */
  width: z.number().min(0.001).max(0.4),
  opacity: z.number().min(0.05).max(1).default(1),
  points: z.array(z.tuple([z.number(), z.number()])).min(1),
});
export type Stroke = z.infer<typeof strokeSchema>;

export const paintLayerSchema = z.object({
  id: z.string(),
  surface: surfaceIdSchema,
  visible: z.boolean().default(true),
  opacity: z.number().min(0).max(1).default(1),
  strokes: z.array(strokeSchema).default([]),
});
export type PaintLayer = z.infer<typeof paintLayerSchema>;

/** 刀线：面内折线（0..1，y 向下），施工时按线裁切/开孔 */
export const cutPathSchema = z.object({
  id: z.string(),
  surface: surfaceIdSchema,
  label: z.string().default(''),
  closed: z.boolean().default(false),
  points: z.array(z.tuple([z.number(), z.number()])).min(2),
  color: z.string().default('#e5322d'),
});
export type CutPath = z.infer<typeof cutPathSchema>;

/** 板件试贴记录：把实车偏差回填到该板件，出图时按此补偿 */
export const panelCheckSchema = z.object({
  panelId: z.string(),
  /** 实测横向偏移（毫米，右为正）；出图内容按 -x 平移 */
  offsetXMm: z.number().min(-100).max(100).default(0),
  /** 实测纵向偏移（毫米，下为正） */
  offsetYMm: z.number().min(-100).max(100).default(0),
  /** 该板件单独的包边余量（毫米），缺省用全局出血 */
  marginMm: z.number().min(0).max(80).optional(),
  photoUrl: z.string().optional(),
  note: z.string().max(200).optional(),
  checkedAt: z.string(),
});
export type PanelCheck = z.infer<typeof panelCheckSchema>;

/** 实车照片标定：照片上板件的四角 + 该板件的实测尺寸，用于把照片坐标换算成板件坐标 */
export const photoCalibrationSchema = z.object({
  mediaId: z.string(),
  panelId: z.string(),
  /** 照片归一化坐标（0..1），顺序：左上、右上、右下、左下（以照片里看到的板件为准） */
  corners: z.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).length(4),
  sizeMm: z.object({ widthMm: z.number().min(50).max(8000), heightMm: z.number().min(50).max(8000) }),
});
export type PhotoCalibration = z.infer<typeof photoCalibrationSchema>;

/** 尺寸来源：车模推算 / 实车实测 / 照片标定，出图页要如实标注 */
export const sizeSourceSchema = z.enum(['model', 'measured', 'photo']);

export const designInputSchema = z.object({
  name: z.string().min(1).max(60),
  vehicleId: z.string(),
  paint: paintSchema,
  decals: z.array(decalSchema),
  camera: cameraSchema,
  anchors: z.array(anchorSchema).default([]),
  print: printSettingsSchema.default({}),
  wrap: wrapSchema.default({}),
  /** 涂装风格：大留白（默认）或满版/带背景 */
  liveryStyle: liveryStyleSchema,
  /** 实车实测面板尺寸（毫米）：覆盖车模推算值，决定打印比例 */
  surfaceSizes: z
    .record(z.object({ widthMm: z.number().min(50).max(8000), heightMm: z.number().min(50).max(8000) }))
    .default({}),
  /** 每面曲面展开系数（%）：曲面比平面投影多出的长度，出图需按 (1+k) 放大 */
  surfaceCurvature: z.record(z.number().min(0).max(60)).default({}),
  /** 面内绘制层（P1：每面一层） */
  paintLayers: z.array(paintLayerSchema).default([]),
  /** 客户参考图（建稿依据，不参与打印） */
  referenceImageUrl: z.string().optional(),
  /** 板件试贴回填记录 */
  panelChecks: z.array(panelCheckSchema).default([]),
  /** 门店色样记录 */
  colorSamples: z.array(colorSampleSchema).default([]),
  /** 实车照片建稿的标定信息（留档，便于换图案后重新落位） */
  photo: photoCalibrationSchema.optional(),
  /** 当前尺寸的依据 */
  sizeSource: sizeSourceSchema.optional(),
  /** 刀线（裁切/开孔路径） */
  cutPaths: z.array(cutPathSchema).default([]),
});

export const designSchema = designInputSchema.extend({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DesignDoc = z.infer<typeof designSchema>;

export function createDesign(input: z.infer<typeof designInputSchema> & { id: string }): DesignDoc {
  const now = new Date().toISOString();
  return { ...input, createdAt: now, updatedAt: now };
}

export interface DesignVersion {
  id: string;
  designId: string;
  /** 第几版，从 1 开始 */
  seq?: number;
  label: string;
  source: 'manual' | 'ai' | 'restore';
  doc: DesignDoc;
  createdAt: string;
}

/* ------------------------------------------------------------------ *
 * 素材 & 供应商（媒体模型）
 * ------------------------------------------------------------------ */

export const mediaAssetSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  width: z.number().default(0),
  height: z.number().default(0),
  tags: z.array(z.string()).default([]),
  source: z.enum(['builtin', 'upload', 'comfyui', 'url', 'ai']).default('upload'),
  providerId: z.string().optional(),
  modelId: z.string().optional(),
  prompt: z.string().optional(),
  createdAt: z.string(),
});
export type MediaAsset = z.infer<typeof mediaAssetSchema>;

export const mediaKindSchema = z.enum(['image.generate', 'image.edit', 'video.generate', 'asset']);
export type MediaKind = z.infer<typeof mediaKindSchema>;

export const MEDIA_KIND_LABELS: Record<MediaKind, string> = {
  'image.generate': '图片生成',
  'image.edit': '图片编辑',
  'video.generate': '视频生成',
  asset: '素材',
};

/**
 * 供应商运行时 = 适配器实现 id。
 * 内置实现固定几个；AI 或开发者新增的 TS 实现写入 data/providers/<id>.ts 后同样可用。
 */
export const BUILTIN_ADAPTERS = ['comfyui', 'openai-images', 'http-json', 'upload', 'url-import'] as const;
export const providerRuntimeSchema = z.string().min(1);
export type ProviderRuntime = z.infer<typeof providerRuntimeSchema>;

export const providerModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: mediaKindSchema,
  note: z.string().optional(),
});
export type ProviderModel = z.infer<typeof providerModelSchema>;

export const providerConfigSchema = z.object({
  baseUrl: z.string().optional(),
  model: z.string().optional(),
  /** ComfyUI API 工作流文件名，存于 apps/api/data/workflows */
  workflow: z.string().optional(),
  /** 正向提示词所在节点 id */
  promptNode: z.string().optional(),
  negativeNode: z.string().optional(),
  seedNode: z.string().optional(),
  /** 输出图片所在节点 id（SaveImage） */
  outputNode: z.string().optional(),
  timeoutSec: z.number().optional(),
  apiKeyEnv: z.string().optional(),
  /** 输出尺寸，如 1024x1024 */
  size: z.string().optional(),
  /** 适配器自定义配置 */
  extra: z.record(z.unknown()).optional(),
});
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export const providerSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** 卡片副标题，对应本地供应商脚本名 */
  subtitle: z.string(),
  kindLabel: z.string(),
  version: z.string(),
  runtime: providerRuntimeSchema,
  enabled: z.boolean().default(true),
  models: z.array(providerModelSchema),
  config: providerConfigSchema.default({}),
  builtin: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Provider = z.infer<typeof providerSchema>;

export const providerInputSchema = providerSchema
  .omit({ id: true, createdAt: true, updatedAt: true, builtin: true })
  .partial({ models: true, config: true, enabled: true });
export type ProviderInput = z.infer<typeof providerInputSchema>;

/* ------------------------------------------------------------------ *
 * AI 引擎配置（OpenAI 兼容协议）
 * ------------------------------------------------------------------ */

export interface AiEngineConfig {
  baseUrl: string;
  model: string;
  temperature: number;
  maxSteps: number;
  /** 密钥只在服务端保存，读取时返回布尔 */
  hasApiKey: boolean;
}

export const aiEnginePatchSchema = z.object({
  baseUrl: z.string().optional(),
  model: z.string().optional(),
  apiKey: z.string().optional(),
  temperature: z.number().min(0).max(1.5).optional(),
  maxSteps: z.number().min(1).max(12).optional(),
});

/* ------------------------------------------------------------------ *
 * 对话流事件（api → web，SSE）
 * ------------------------------------------------------------------ */

export interface DesignChangeSummary {
  added: string[];
  updated: string[];
  removed: string[];
  paintChanged: boolean;
  cameraChanged: boolean;
  vehicleChanged: boolean;
}

export interface ChatMetrics {
  engine: 'llm' | 'rules';
  /** 首个字到达耗时（毫秒） */
  firstTokenMs?: number;
  elapsedMs: number;
  chars: number;
  /** 服务端 usage 提供的 completion_tokens；缺省为估算值 */
  tokens?: number;
  tokensPerSec?: number;
  /** token 数来源：provider=服务端统计，estimated=按字符估算 */
  tokenSource?: 'provider' | 'estimated';
  steps?: number;
  toolCalls?: number;
  /** 本轮改动落成的版本号 */
  versionSeq?: number;
}

export type ChatEvent =
  | { type: 'status'; text: string }
  | { type: 'tool_call'; callId: string; name: string; title: string; args: Record<string, unknown> }
  | { type: 'tool_result'; callId: string; name: string; ok: boolean; summary: string }
  | { type: 'design'; design: DesignDoc; summary: DesignChangeSummary }
  | { type: 'version'; versionId: string }
  | { type: 'text'; delta: string }
  | { type: 'metrics'; metrics: ChatMetrics }
  | { type: 'done'; engine: 'llm' | 'rules'; model?: string }
  | { type: 'error'; message: string };

export * from './vehicles';
export * from './provider-contract';
/* ------------------------------- 会话管理 -------------------------------- */

export interface ConversationToolRecord {
  callId: string;
  name: string;
  title: string;
  ok?: boolean;
  summary?: string;
}

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools: ConversationToolRecord[];
  metrics?: ChatMetrics;
  engine?: 'llm' | 'rules';
  createdAt: string;
}

/** 会话卡片：一句话看清「这轮在改哪台车、改到第几版」 */
export interface ConversationSummary {
  id: string;
  title: string;
  designId: string;
  vehicleId: string;
  vehicleName: string;
  demoOnly?: boolean;
  dimensions?: { length: number; width: number; height: number; wheelbase: number };
  thumbnailUrl?: string;
  decalCount: number;
  wrapEnabled: boolean;
  versionSeq: number;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}
