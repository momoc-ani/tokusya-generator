import fs from 'node:fs';
import path from 'node:path';
import type { MediaAsset, Provider } from '@tokusya/shared';
import { addMedia, MEDIA_DIR, newId, resolveAiKey, WORKFLOW_DIR } from '../store';
import { sniffImageSize } from '../store';

const GENERATED_DIR = path.join(MEDIA_DIR, 'generated');

export class MediaError extends Error {
  code: string;
  constructor(message: string, code = 'media_error') {
    super(message);
    this.code = code;
  }
}

export function saveImageBuffer(buf: Buffer, ext: string, nameHint: string): { url: string; fileName: string } {
  fs.mkdirSync(GENERATED_DIR, { recursive: true });
  const clean = (ext || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
  const fileName = `${newId(nameHint + '_')}.${clean}`;
  fs.writeFileSync(path.join(GENERATED_DIR, fileName), buf);
  return { url: `/files/generated/${fileName}`, fileName };
}

export interface GenerateInput {
  provider: Provider;
  modelId?: string;
  prompt: string;
  negative?: string;
  sourceImageUrl?: string;
  name?: string;
}

export interface GenerateResult {
  asset: MediaAsset;
  meta?: Record<string, unknown>;
}

/* ------------------------------ ComfyUI 适配器 ------------------------------ */

interface ComfyNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string };
}

type ComfyWorkflow = Record<string, ComfyNode>;

function loadWorkflow(fileName?: string): ComfyWorkflow {
  if (!fileName) throw new MediaError('该供应商未配置工作流文件', 'workflow_missing');
  const file = path.join(WORKFLOW_DIR, fileName);
  if (!fs.existsSync(file)) {
    throw new MediaError(
      `工作流文件不存在：data/workflows/${fileName}。请把 ComfyUI「工作流 → 导出(API)」得到的 JSON 放进该目录，或在供应商编辑里导入。`,
      'workflow_missing',
    );
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  const wf = (raw as { prompt?: ComfyWorkflow }).prompt ?? (raw as ComfyWorkflow);
  if (!wf || typeof wf !== 'object') throw new MediaError('工作流 JSON 结构异常', 'workflow_invalid');
  return JSON.parse(JSON.stringify(wf)) as ComfyWorkflow;
}

function autoDetectNodes(wf: ComfyWorkflow) {
  const entries = Object.entries(wf);
  const textEncoders = entries.filter(([, n]) => /CLIPTextEncode/i.test(n.class_type));
  const samplers = entries.filter(([, n]) => /KSampler|SamplerCustom/i.test(n.class_type));
  const saves = entries.filter(([, n]) => /SaveImage/i.test(n.class_type));
  return {
    promptNode: textEncoders[0]?.[0],
    negativeNode: textEncoders[1]?.[0],
    seedNode: samplers[0]?.[0],
    outputNode: saves[0]?.[0],
  };
}

function applyWorkflow(
  wf: ComfyWorkflow,
  provider: Provider,
  prompt: string,
  negative?: string,
  uploadedName?: string,
) {
  const auto = autoDetectNodes(wf);
  const cfg = provider.config;
  const promptNode = cfg.promptNode && wf[cfg.promptNode] ? cfg.promptNode : auto.promptNode;
  const negativeNode = cfg.negativeNode && wf[cfg.negativeNode] ? cfg.negativeNode : auto.negativeNode;
  const seedNode = cfg.seedNode && wf[cfg.seedNode] ? cfg.seedNode : auto.seedNode;
  const outputNode = cfg.outputNode && wf[cfg.outputNode] ? cfg.outputNode : auto.outputNode;

  if (promptNode) wf[promptNode].inputs.text = prompt;
  if (negativeNode && negative !== undefined) wf[negativeNode].inputs.text = negative;
  if (seedNode) {
    const seed = Math.floor(Math.random() * 1_000_000_000);
    if ('seed' in wf[seedNode].inputs) wf[seedNode].inputs.seed = seed;
    else if ('noise_seed' in wf[seedNode].inputs) wf[seedNode].inputs.noise_seed = seed;
  }
  if (uploadedName) {
    const inputNode = Object.entries(wf).find(([, n]) => /LoadImage|VHS_LoadVideo/i.test(n.class_type));
    if (inputNode && 'image' in inputNode[1].inputs) inputNode[1].inputs.image = uploadedName;
  }
  if (!outputNode) throw new MediaError('工作流里找不到 SaveImage 节点', 'workflow_invalid');
  return { outputNode, promptNode, seedNode };
}

async function comfyFetch(baseUrl: string, pathname: string, init?: RequestInit, timeoutMs = 30_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(baseUrl.replace(/\/$/, '') + pathname, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function comfyStats(baseUrl: string) {
  const res = await comfyFetch(baseUrl, '/system_stats', {}, 8000);
  if (!res.ok) throw new MediaError(`ComfyUI 返回 ${res.status}`, 'comfy_unreachable');
  return (await res.json()) as Record<string, unknown>;
}

async function uploadToComfy(baseUrl: string, buf: Buffer, fileName: string): Promise<string> {
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(buf)]), fileName);
  form.append('overwrite', 'true');
  const res = await comfyFetch(baseUrl, '/upload/image', { method: 'POST', body: form }, 60_000);
  if (!res.ok) throw new MediaError(`上传参考图失败：${res.status}`, 'comfy_upload_failed');
  const data = (await res.json()) as { name?: string; subfolder?: string };
  return data.subfolder ? `${data.subfolder}/${data.name}` : (data.name ?? fileName);
}

async function readSourceImage(url: string): Promise<{ buf: Buffer; fileName: string }> {
  if (url.startsWith('/files/')) {
    const abs = path.join(MEDIA_DIR, url.replace('/files/', ''));
    return { buf: fs.readFileSync(abs), fileName: path.basename(abs) };
  }
  const res = await fetch(url);
  if (!res.ok) throw new MediaError(`参考图下载失败：${res.status}`, 'source_unreachable');
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, fileName: path.basename(new URL(url).pathname) || 'source.png' };
}

async function comfyGenerate(input: GenerateInput): Promise<GenerateResult> {
  const { provider, prompt, negative, sourceImageUrl } = input;
  const baseUrl = provider.config.baseUrl || 'http://127.0.0.1:8188';
  const wf = loadWorkflow(provider.config.workflow);

  let uploadedName: string | undefined;
  if (sourceImageUrl) {
    const src = await readSourceImage(sourceImageUrl);
    uploadedName = await uploadToComfy(baseUrl, src.buf, src.fileName);
  }

  const { outputNode } = applyWorkflow(wf, provider, prompt, negative, uploadedName);
  const clientId = newId('tokusya_');

  const submit = await comfyFetch(
    baseUrl,
    '/prompt',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: wf, client_id: clientId }),
    },
    30_000,
  );
  if (!submit.ok) {
    const detail = await submit.text();
    throw new MediaError(`ComfyUI 拒绝任务：${submit.status} ${detail.slice(0, 220)}`, 'comfy_rejected');
  }
  const { prompt_id: promptId } = (await submit.json()) as { prompt_id?: string };
  if (!promptId) throw new MediaError('ComfyUI 未返回 prompt_id', 'comfy_rejected');

  const deadline = Date.now() + (provider.config.timeoutSec ?? 240) * 1000;
  let lastError = '';
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    const hist = await comfyFetch(baseUrl, `/history/${promptId}`, {}, 20_000);
    if (!hist.ok) {
      lastError = `history ${hist.status}`;
      continue;
    }
    const data = (await hist.json()) as Record<string, any>;
    const entry = data[promptId];
    if (!entry) continue;
    if (entry.status?.status_str === 'error') {
      throw new MediaError('ComfyUI 执行报错，请检查工作流节点', 'comfy_exec_error');
    }
    const images = entry.outputs?.[outputNode]?.images ?? [];
    const gifs = entry.outputs?.[outputNode]?.gifs ?? [];
    const out = images[0] ?? gifs[0];
    if (!out) continue;
    const params = new URLSearchParams({
      filename: out.filename,
      subfolder: out.subfolder ?? '',
      type: out.type ?? 'output',
    });
    const fileRes = await comfyFetch(baseUrl, `/view?${params.toString()}`, {}, 60_000);
    if (!fileRes.ok) throw new MediaError(`取回结果失败：${fileRes.status}`, 'comfy_fetch_failed');
    const buf = Buffer.from(await fileRes.arrayBuffer());
    const ext = (out.filename.split('.').pop() ?? 'png').toLowerCase();
    const { url } = saveImageBuffer(buf, ext, 'comfy');
    const size = sniffImageSize(buf);
    const asset = addMedia({
      name: input.name ?? `${provider.name} · ${prompt.slice(0, 18)}`,
      url,
      width: size.width,
      height: size.height,
      tags: ['AI生成', ...prompt.slice(0, 12).split(/\s+/)].filter(Boolean),
      source: 'comfyui',
      providerId: provider.id,
      modelId: input.modelId,
      prompt,
    });
    return { asset, meta: { promptId, provider: provider.id } };
  }
  throw new MediaError(`生成超时（${lastError || '等待 ComfyUI 出图'}）`, 'timeout');
}

/* --------------------------- OpenAI 兼容图片适配器 --------------------------- */

async function openaiImageGenerate(input: GenerateInput): Promise<GenerateResult> {
  const { provider, prompt } = input;
  const baseUrl = (provider.config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  const key = provider.config.apiKeyEnv ? process.env[provider.config.apiKeyEnv] ?? '' : resolveAiKey();
  if (!key) throw new MediaError('未配置 API Key', 'api_key_missing');

  const res = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: provider.config.model || 'gpt-image-1',
      prompt,
      n: 1,
      size: '1024x1024',
      response_format: 'b64_json',
    }),
  });
  if (!res.ok) throw new MediaError(`图片服务返回 ${res.status}：${(await res.text()).slice(0, 200)}`, 'openai_error');
  const data = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
  const first = data.data?.[0];
  let buf: Buffer;
  if (first?.b64_json) buf = Buffer.from(first.b64_json, 'base64');
  else if (first?.url) {
    const img = await fetch(first.url);
    buf = Buffer.from(await img.arrayBuffer());
  } else throw new MediaError('图片服务未返回图像', 'openai_empty');

  const { url } = saveImageBuffer(buf, 'png', 'openai');
  const size = sniffImageSize(buf);
  const asset = addMedia({
    name: input.name ?? `${provider.name} · ${prompt.slice(0, 18)}`,
    url,
    width: size.width,
    height: size.height,
    tags: ['AI生成'],
    source: 'ai',
    providerId: provider.id,
    modelId: input.modelId,
    prompt,
  });
  return { asset };
}

/* ------------------------------- URL 导入 --------------------------------- */

export async function importFromUrl(url: string, name?: string): Promise<MediaAsset> {
  if (!/^https?:\/\//i.test(url)) throw new MediaError('仅支持 http(s) 图片地址', 'bad_url');
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new MediaError(`下载失败：${res.status}`, 'download_failed');
  const type = res.headers.get('content-type') ?? '';
  if (!/image|octet-stream/i.test(type)) throw new MediaError(`不是图片资源：${type}`, 'not_image');
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = (type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '');
  const { url: localUrl } = saveImageBuffer(buf, ext, 'import');
  const size = sniffImageSize(buf);
  return addMedia({
    name: name ?? (path.basename(new URL(url).pathname) || '导入图片'),
    url: localUrl,
    width: size.width,
    height: size.height,
    tags: ['导入'],
    source: 'url',
  });
}

/* --------------------------------- 入口 ---------------------------------- */

export async function generateWithProvider(input: GenerateInput): Promise<GenerateResult> {
  switch (input.provider.runtime) {
    case 'comfyui':
      return comfyGenerate(input);
    case 'openai-images':
      return openaiImageGenerate(input);
    default:
      throw new MediaError(`供应商 ${input.provider.name} 不支持生成，请改用上传或 URL 导入`, 'unsupported');
  }
}

export async function probeProvider(provider: Provider): Promise<{ ok: boolean; detail: string }> {
  if (provider.runtime === 'comfyui') {
    try {
      const stats = await comfyStats(provider.config.baseUrl || 'http://127.0.0.1:8188');
      const devices = (stats as { devices?: Array<{ name?: string }> }).devices ?? [];
      const wfExists = provider.config.workflow
        ? fs.existsSync(path.join(WORKFLOW_DIR, provider.config.workflow))
        : false;
      return {
        ok: wfExists,
        detail: `ComfyUI 在线${devices[0]?.name ? `（${devices[0].name}）` : ''}；工作流${
          wfExists ? '已就绪' : '未就绪，需导入 API 格式 JSON'
        }`,
      };
    } catch (err) {
      return { ok: false, detail: `无法连接 ComfyUI：${(err as Error).message}` };
    }
  }
  if (provider.runtime === 'openai-images') {
    return { ok: resolveAiKey().length > 0, detail: resolveAiKey() ? 'API Key 已配置' : '缺少 API Key' };
  }
  return { ok: true, detail: '本地能力，无需连接' };
}