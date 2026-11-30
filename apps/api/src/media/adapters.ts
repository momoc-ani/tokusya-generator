import fs from 'node:fs';
import path from 'node:path';
import {
  type MediaArtifact,
  type MediaAsset,
  type MediaGenerateRequest,
  type MediaProvider,
  type MediaProviderContext,
  type Provider,
  type ProviderProbeResult,
} from '@tokusya/shared';
import { addMedia, MEDIA_DIR, newId, resolveAiKey, sniffImageSize } from '../store';
import { getAdapter, listAdapters } from './registry';

const GENERATED_DIR = path.join(MEDIA_DIR, 'generated');

export class MediaError extends Error {
  code: string;
  constructor(message: string, code = 'media_error') {
    super(message);
    this.code = code;
  }
}

export function saveImageBuffer(buf: Uint8Array, ext: string, nameHint: string): { url: string; absolutePath: string } {
  fs.mkdirSync(GENERATED_DIR, { recursive: true });
  const clean = (ext || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
  const fileName = `${newId(nameHint + '_')}.${clean}`;
  const absolutePath = path.join(GENERATED_DIR, fileName);
  fs.writeFileSync(absolutePath, Buffer.from(buf));
  return { url: `/files/generated/${fileName}`, absolutePath };
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

async function readResource(url: string): Promise<{ buffer: Uint8Array; fileName: string; mime: string }> {
  if (url.startsWith('/files/')) {
    const abs = path.resolve(MEDIA_DIR, url.replace('/files/', ''));
    if (!abs.startsWith(MEDIA_DIR) || !fs.existsSync(abs)) throw new MediaError(`参考图不存在：${url}`);
    const ext = path.extname(abs).slice(1).toLowerCase();
    const mime = Object.entries(MIME_EXT).find(([, v]) => v === ext)?.[0] ?? 'image/png';
    return { buffer: new Uint8Array(fs.readFileSync(abs)), fileName: path.basename(abs), mime };
  }
  const res = await fetch(url);
  if (!res.ok) throw new MediaError(`参考图下载失败：${res.status}`);
  return {
    buffer: new Uint8Array(await res.arrayBuffer()),
    fileName: path.basename(new URL(url).pathname) || 'source.png',
    mime: res.headers.get('content-type') ?? 'image/png',
  };
}

function createContext(): MediaProviderContext {
  return {
    fetch,
    logger: {
      info: (msg, meta) => console.log(`[media] ${msg}`, meta ?? ''),
      warn: (msg, meta) => console.warn(`[media] ${msg}`, meta ?? ''),
      error: (msg, meta) => console.error(`[media] ${msg}`, meta ?? ''),
    },
    saveArtifact: ({ buffer, mime, nameHint }) => {
      const ext = MIME_EXT[mime] ?? 'png';
      const saved = saveImageBuffer(buffer, ext, nameHint ?? 'artifact');
      const size = sniffImageSize(Buffer.from(buffer));
      return { ...saved, width: size.width, height: size.height };
    },
    readResource,
    now: () => Date.now(),
  };
}

export interface GenerateInput {
  provider: Provider;
  prompt: string;
  negativePrompt?: string;
  modelId?: string;
  sourceImageUrl?: string;
  count?: number;
  extra?: Record<string, unknown>;
  name?: string;
}

export interface GenerateResult {
  assets: MediaAsset[];
  provider: string;
  adapter: string;
  artifacts: number;
}

/** 把供应商配置 + 请求交给实现，统一落盘入库 */
export async function generateWithProvider(input: GenerateInput): Promise<GenerateResult> {
  const adapter = await resolveAdapter(input.provider);
  const validation = adapter.validateConfig(input.provider.config);
  if (!validation.ok) {
    throw new MediaError(`供应商配置不完整：${validation.errors.join('；')}`, 'invalid_config');
  }

  const model =
    input.provider.models.find((m) => m.id === input.modelId) ??
    input.provider.models.find((m) => m.kind !== 'asset');

  const request: MediaGenerateRequest = {
    kind: (model?.kind && model.kind !== 'asset' ? model.kind : 'image.generate') as MediaGenerateRequest['kind'],
    prompt: input.prompt,
    negativePrompt: input.negativePrompt,
    modelId: model?.id,
    sourceImageUrl: input.sourceImageUrl,
    count: input.count,
    extra: input.extra,
  };

  const artifacts = await adapter.generate(request, input.provider.config, input.provider.models, createContext());
  if (!artifacts.length) throw new MediaError('适配器没有返回任何产物', 'empty_result');

  const assets: MediaAsset[] = [];
  for (const artifact of artifacts) {
    assets.push(persistArtifact(artifact, input));
  }
  return { assets, provider: input.provider.id, adapter: adapter.id, artifacts: artifacts.length };
}

function persistArtifact(artifact: MediaArtifact, input: GenerateInput): MediaAsset {
  const ext = MIME_EXT[artifact.mime] ?? 'png';
  const saved = saveImageBuffer(artifact.buffer, ext, 'gen');
  const sniffed = sniffImageSize(Buffer.from(artifact.buffer));
  return addMedia({
    name: input.name ?? artifact.name ?? `${input.provider.name} · ${input.prompt.slice(0, 18)}`,
    url: saved.url,
    width: artifact.width ?? sniffed.width,
    height: artifact.height ?? sniffed.height,
    tags: ['AI生成'],
    source: input.provider.runtime === 'comfyui' ? 'comfyui' : 'ai',
    providerId: input.provider.id,
    modelId: input.modelId,
    prompt: input.prompt,
  });
}

async function resolveAdapter(provider: Provider): Promise<MediaProvider> {
  const adapter = await getAdapter(provider.runtime);
  if (!adapter) {
    const ids = (await listAdapters()).map((a) => a.id).join('、');
    throw new MediaError(
      `找不到适配器「${provider.runtime}」。可用实现：${ids}。自定义实现放到 apps/api/data/providers/*.ts。`,
      'adapter_missing',
    );
  }
  return adapter;
}

export async function probeProvider(provider: Provider): Promise<ProviderProbeResult> {
  try {
    const adapter = await resolveAdapter(provider);
    const validation = adapter.validateConfig(provider.config);
    if (!validation.ok) {
      return { ok: false, detail: validation.errors.join('；') };
    }
    const result = await adapter.probe(provider.config, createContext());
    const warnings = validation.warnings?.length ? `（${validation.warnings.join('；')}）` : '';
    return { ...result, detail: `${result.detail}${warnings}` };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
}

/* ------------------------------- URL 导入 --------------------------------- */

export async function importFromUrl(url: string, name?: string): Promise<MediaAsset> {
  if (!/^https?:\/\//i.test(url)) throw new MediaError('仅支持 http(s) 图片地址', 'bad_url');
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new MediaError(`下载失败：${res.status}`, 'download_failed');
  const type = res.headers.get('content-type') ?? '';
  if (!/image|octet-stream/i.test(type)) throw new MediaError(`不是图片资源：${type}`, 'not_image');
  const buf = new Uint8Array(await res.arrayBuffer());
  const ext = (type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '');
  const saved = saveImageBuffer(buf, ext, 'import');
  const size = sniffImageSize(Buffer.from(buf));
  return addMedia({
    name: name ?? (path.basename(new URL(url).pathname) || '导入图片'),
    url: saved.url,
    width: size.width,
    height: size.height,
    tags: ['导入'],
    source: 'url',
  });
}

export { resolveAiKey };