import { z } from 'zod';
import type { MediaKind, ProviderConfig, ProviderModel } from './types';

/**
 * 媒体供应商公共契约。
 *
 * 一个媒体来源 = 一份实现（TS 模块）+ 一条供应商记录（配置）。
 * 实现只负责「把请求变成字节流」，落盘、入库、UI 展示由宿主统一处理，
 * 因此新增来源不需要动业务代码，也不需要知道素材库结构。
 */

export const MEDIA_REQUEST_KINDS = ['image.generate', 'image.edit', 'video.generate'] as const;
export type MediaRequestKind = (typeof MEDIA_REQUEST_KINDS)[number];

/** 生成请求：所有适配器收到同一份结构 */
export interface MediaGenerateRequest {
  kind: MediaRequestKind;
  prompt: string;
  negativePrompt?: string;
  /** 供应商内的模型 id，缺省用该供应商的第一个匹配模型 */
  modelId?: string;
  /** 图生图 / 编辑的参考图（/files/... 或 http(s)） */
  sourceImageUrl?: string;
  width?: number;
  height?: number;
  seed?: number;
  count?: number;
  /** 供应商自定义参数，透传给适配器（如 steps、cfg、workflow 覆盖项） */
  extra?: Record<string, unknown>;
}

/** 一个产出：适配器只交字节，宿主负责落盘与尺寸探测 */
export interface MediaArtifact {
  buffer: Uint8Array;
  mime: string;
  name?: string;
  width?: number;
  height?: number;
  /** 视频/音频等非图片产出的时长 */
  durationMs?: number;
}

export interface SavedArtifact {
  url: string;
  absolutePath: string;
  width: number;
  height: number;
}

/** 宿主注入的能力，适配器不得直接读写文件系统 */
export interface MediaProviderContext {
  fetch: typeof fetch;
  logger: {
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
    error(msg: string, meta?: Record<string, unknown>): void;
  };
  saveArtifact(input: { buffer: Uint8Array; mime: string; nameHint?: string }): SavedArtifact;
  /** 读取 /files/... 或 http(s) 资源为字节流，供图生图上传 */
  readResource(url: string): Promise<{ buffer: Uint8Array; fileName: string; mime: string }>;
  signal?: AbortSignal;
  now(): number;
}

/* ------------------------------ 配置字段声明 ------------------------------ */

export const configFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['string', 'number', 'boolean', 'select', 'text', 'secret']),
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  help: z.string().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});
export type ConfigField = z.infer<typeof configFieldSchema>;

/* --------------------------------- 契约 --------------------------------- */

export interface ProviderValidation {
  ok: boolean;
  errors: string[];
  warnings?: string[];
}

export interface ProviderProbeResult {
  ok: boolean;
  detail: string;
  meta?: Record<string, unknown>;
}

/**
 * 媒体供应商实现接口。
 * 用 `defineMediaProvider()` 声明可得到完整的类型检查。
 */
export interface MediaProvider {
  /** 实现标识，写入供应商记录的 runtime 字段 */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** 支持的能力，UI 与 AI 据此挑选供应商 */
  readonly capabilities: readonly MediaKind[];
  /** 声明式配置字段，设置页据此渲染表单，不再硬编码 */
  readonly configSchema: readonly ConfigField[];
  /** 静态校验配置（不发起网络） */
  validateConfig(config: ProviderConfig): ProviderValidation;
  /** 连通性检测 */
  probe(config: ProviderConfig, ctx: MediaProviderContext): Promise<ProviderProbeResult>;
  /** 生成；返回 0..n 个产物 */
  generate(
    request: MediaGenerateRequest,
    config: ProviderConfig,
    models: ProviderModel[],
    ctx: MediaProviderContext,
  ): Promise<MediaArtifact[]>;
}

export function defineMediaProvider(provider: MediaProvider): MediaProvider {
  return provider;
}

/** 契约自描述，供 /api/providers/contract 与 UI 展示 */
export const MEDIA_CONTRACT_DOC = {
  version: '1.0.0',
  entry: 'apps/api/data/providers/<id>.ts 默认导出 defineMediaProvider({...})',
  request: [
    { key: 'kind', type: 'image.generate | image.edit | video.generate', required: true, note: '由供应商能力决定' },
    { key: 'prompt', type: 'string', required: true, note: '正向提示词' },
    { key: 'negativePrompt', type: 'string?', required: false, note: '负向提示词' },
    { key: 'modelId', type: 'string?', required: false, note: '供应商内模型 id' },
    { key: 'sourceImageUrl', type: 'string?', required: false, note: '图生图参考图' },
    { key: 'width / height', type: 'number?', required: false, note: '期望尺寸，适配器可忽略' },
    { key: 'seed', type: 'number?', required: false, note: '随机种子' },
    { key: 'count', type: 'number?', required: false, note: '产出数量' },
    { key: 'extra', type: 'Record<string, unknown>?', required: false, note: '透传参数' },
  ],
  artifact: [
    { key: 'buffer', type: 'Uint8Array', required: true, note: '二进制内容' },
    { key: 'mime', type: 'string', required: true, note: 'image/png、video/mp4…' },
    { key: 'width / height', type: 'number?', required: false, note: '缺省由宿主嗅探' },
    { key: 'name', type: 'string?', required: false, note: '展示用名称' },
  ],
  context: [
    { key: 'saveArtifact', type: '(input) => SavedArtifact', note: '落盘并返回 /files 地址' },
    { key: 'readResource', type: '(url) => {buffer,fileName,mime}', note: '读取参考图' },
    { key: 'fetch / logger / now / signal', type: '宿主注入', note: '禁止直接读写文件系统' },
  ],
  hooks: [
    { key: 'capabilities', note: '声明支持 image.generate / image.edit / video.generate' },
    { key: 'configSchema', note: '声明配置字段，设置页自动渲染表单' },
    { key: 'validateConfig', note: '静态校验，不发网络' },
    { key: 'probe', note: '连通性检测' },
    { key: 'generate', note: '生成产物，唯一必须实现的业务方法' },
  ],
} as const;