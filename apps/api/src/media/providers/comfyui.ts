import fs from 'node:fs';
import path from 'node:path';
import {
  defineMediaProvider,
  type MediaArtifact,
  type MediaGenerateRequest,
  type MediaProviderContext,
  type ProviderConfig,
  type ProviderModel,
  type ProviderProbeResult,
  type ProviderValidation,
} from '@tokusya/shared';
import { WORKFLOW_DIR } from '../../store';

interface ComfyNode {
  class_type: string;
  inputs: Record<string, unknown>;
}

type ComfyWorkflow = Record<string, ComfyNode>;

function loadWorkflow(fileName?: string): ComfyWorkflow {
  if (!fileName) throw new Error('该供应商未配置工作流文件');
  const file = path.join(WORKFLOW_DIR, fileName);
  if (!fs.existsSync(file)) {
    throw new Error(
      `工作流文件不存在：data/workflows/${fileName}。请用 ComfyUI「工作流 → 导出(API)」导出后，在供应商里导入。`,
    );
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  const wf = (raw as { prompt?: ComfyWorkflow }).prompt ?? (raw as ComfyWorkflow);
  if (!wf || typeof wf !== 'object') throw new Error('工作流 JSON 结构异常');
  return JSON.parse(JSON.stringify(wf)) as ComfyWorkflow;
}

function autoDetect(wf: ComfyWorkflow) {
  const entries = Object.entries(wf);
  const texts = entries.filter(([, n]) => /CLIPTextEncode/i.test(n.class_type));
  // 有的模型（如 MiniMax-H3-Image）把提示词写在条件节点的 prompt 输入里，没有 CLIPTextEncode
  const inlinePrompt = entries.filter(([, n]) => typeof n.inputs?.prompt === 'string');
  const samplers = entries.filter(([, n]) => /KSampler|SamplerCustom/i.test(n.class_type));
  const saves = entries.filter(([, n]) => /SaveImage|SaveVideo|VHS_VideoCombine/i.test(n.class_type));
  return {
    promptNode: texts[0]?.[0] ?? inlinePrompt[0]?.[0],
    negativeNode: texts[1]?.[0],
    seedNode: samplers[0]?.[0],
    outputNode: saves[0]?.[0],
  };
}

/** 按节点实际拥有的输入名写入提示词（text 或 prompt），不硬编码 */
function setPrompt(node: ComfyNode, value: string) {
  if ('text' in node.inputs) node.inputs.text = value;
  else if ('prompt' in node.inputs) node.inputs.prompt = value;
  else throw new Error('提示词节点既没有 text 也没有 prompt 输入');
}

function comfyFetch(ctx: MediaProviderContext, baseUrl: string, pathname: string, init?: RequestInit, timeoutMs = 30_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const signal = ctx.signal ?? ctrl.signal;
  return ctx
    .fetch(baseUrl.replace(/\/$/, '') + pathname, { ...init, signal })
    .finally(() => clearTimeout(timer));
}

async function uploadReference(
  ctx: MediaProviderContext,
  baseUrl: string,
  sourceImageUrl: string,
): Promise<string> {
  const src = await ctx.readResource(sourceImageUrl);
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(src.buffer)], { type: src.mime }), src.fileName);
  form.append('overwrite', 'true');
  const res = await comfyFetch(ctx, baseUrl, '/upload/image', { method: 'POST', body: form }, 60_000);
  if (!res.ok) throw new Error(`上传参考图失败：${res.status}`);
  const data = (await res.json()) as { name?: string; subfolder?: string };
  return data.subfolder ? `${data.subfolder}/${data.name}` : (data.name ?? src.fileName);
}

export default defineMediaProvider({
  id: 'comfyui',
  name: 'ComfyUI 本地工作流',
  description: '提交 API 格式工作流，轮询 history 取回图片/视频；支持图生图参考图上传',
  capabilities: ['image.generate', 'image.edit', 'video.generate'],
  configSchema: [
    { key: 'baseUrl', label: 'ComfyUI 地址', type: 'string', required: true, placeholder: 'http://192.168.38.226:8190' },
    { key: 'workflow', label: '工作流文件', type: 'string', placeholder: 'xxx.api.json', help: '存放于 apps/api/data/workflows' },
    { key: 'promptNode', label: '正向提示词节点', type: 'string', help: '留空自动识别' },
    { key: 'negativeNode', label: '负向提示词节点', type: 'string', help: '留空自动识别' },
    { key: 'seedNode', label: '采样器节点', type: 'string', help: '留空自动识别' },
    { key: 'outputNode', label: '输出节点', type: 'string', help: 'SaveImage 节点 id' },
    { key: 'timeoutSec', label: '超时（秒）', type: 'number', default: 240 },
  ],

  validateConfig(config: ProviderConfig): ProviderValidation {
    const errors: string[] = [];
    if (!config.baseUrl) errors.push('缺少 ComfyUI 地址（baseUrl）');
    const warnings: string[] = [];
    if (!config.workflow) warnings.push('未配置工作流，生成前需要导入 API 格式 JSON');
    return { ok: errors.length === 0, errors, warnings };
  },

  async probe(config, ctx): Promise<ProviderProbeResult> {
    const baseUrl = config.baseUrl || 'http://127.0.0.1:8188';
    try {
      const res = await comfyFetch(ctx, baseUrl, '/system_stats', {}, 8000);
      if (!res.ok) return { ok: false, detail: `ComfyUI 返回 ${res.status}` };
      const stats = (await res.json()) as { devices?: Array<{ name?: string }> };
      const wfExists = config.workflow ? fs.existsSync(path.join(WORKFLOW_DIR, config.workflow)) : false;
      return {
        ok: wfExists,
        detail: `ComfyUI 在线${stats.devices?.[0]?.name ? `（${stats.devices[0].name}）` : ''}；工作流${
          wfExists ? '已就绪' : '未就绪，需导入 API 格式 JSON'
        }`,
        meta: { device: stats.devices?.[0]?.name, workflow: config.workflow ?? null },
      };
    } catch (err) {
      return { ok: false, detail: `无法连接 ComfyUI：${(err as Error).message}` };
    }
  },

  async generate(
    request: MediaGenerateRequest,
    config: ProviderConfig,
    _models: ProviderModel[],
    ctx: MediaProviderContext,
  ): Promise<MediaArtifact[]> {
    const baseUrl = config.baseUrl || 'http://127.0.0.1:8188';
    const wf = loadWorkflow(config.workflow);
    const detected = autoDetect(wf);

    let uploadedName: string | undefined;
    if (request.sourceImageUrl) {
      uploadedName = await uploadReference(ctx, baseUrl, request.sourceImageUrl);
    }
    // 遮罩单独上传：把遮罩画进原图 alpha 会让透明区的 RGB 归零，模型会把黑洞画进去
    let maskName: string | undefined;
    const maskUrl = (request.extra as { maskImageUrl?: string } | undefined)?.maskImageUrl;
    if (maskUrl) {
      maskName = await uploadReference(ctx, baseUrl, maskUrl);
    }

    const promptNode = (config.promptNode && wf[config.promptNode] ? config.promptNode : detected.promptNode) ?? undefined;
    const negativeNode =
      (config.negativeNode && wf[config.negativeNode] ? config.negativeNode : detected.negativeNode) ?? undefined;
    const seedNode = (config.seedNode && wf[config.seedNode] ? config.seedNode : detected.seedNode) ?? undefined;
    const outputNode =
      (config.outputNode && wf[config.outputNode] ? config.outputNode : detected.outputNode) ?? undefined;

    if (!outputNode) throw new Error('工作流里找不到输出节点（SaveImage）');
    if (promptNode) setPrompt(wf[promptNode], request.prompt);
    if (negativeNode && request.negativePrompt !== undefined) setPrompt(wf[negativeNode], request.negativePrompt);
    if (seedNode) {
      const seed = request.seed ?? Math.floor(Math.random() * 1_000_000_000);
      if ('seed' in wf[seedNode].inputs) wf[seedNode].inputs.seed = seed;
      else if ('noise_seed' in wf[seedNode].inputs) wf[seedNode].inputs.noise_seed = seed;
    }
    if (uploadedName) {
      const loader = Object.entries(wf).find(([, n]) => /LoadImage|VHS_LoadVideo/i.test(n.class_type));
      if (loader && 'image' in loader[1].inputs) loader[1].inputs.image = uploadedName;
    }
    if (maskName) {
      const maskNodeId = (config as { maskNode?: string }).maskNode;
      const maskNode = maskNodeId ? wf[maskNodeId] : undefined;
      if (maskNode && 'image' in maskNode.inputs) maskNode.inputs.image = maskName;
      else throw new Error('工作流配置了遮罩图，但找不到 maskNode（LoadImage 节点）');
    }

    const submit = await comfyFetch(
      ctx,
      baseUrl,
      '/prompt',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: wf, client_id: `tokusya_${ctx.now()}` }),
      },
      30_000,
    );
    if (!submit.ok) {
      throw new Error(`ComfyUI 拒绝任务：${submit.status} ${(await submit.text()).slice(0, 200)}`);
    }
    const { prompt_id: promptId } = (await submit.json()) as { prompt_id?: string };
    if (!promptId) throw new Error('ComfyUI 未返回 prompt_id');

    const deadline = ctx.now() + (config.timeoutSec ?? 240) * 1000;
    while (ctx.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      const hist = await comfyFetch(ctx, baseUrl, `/history/${promptId}`, {}, 20_000);
      if (!hist.ok) continue;
      const data = (await hist.json()) as Record<string, any>;
      const entry = data[promptId];
      if (!entry) continue;
      if (entry.status?.status_str === 'error') throw new Error('ComfyUI 执行报错，请检查工作流节点');
      const images = entry.outputs?.[outputNode]?.images ?? [];
      const files = entry.outputs?.[outputNode]?.gifs ?? [];
      const out = images[0] ?? files[0];
      if (!out) continue;

      const params = new URLSearchParams({
        filename: out.filename,
        subfolder: out.subfolder ?? '',
        type: out.type ?? 'output',
      });
      const fileRes = await comfyFetch(ctx, baseUrl, `/view?${params.toString()}`, {}, 60_000);
      if (!fileRes.ok) throw new Error(`取回结果失败：${fileRes.status}`);
      const buffer = new Uint8Array(await fileRes.arrayBuffer());
      const ext = (out.filename.split('.').pop() ?? 'png').toLowerCase();
      const mime = ext === 'mp4' ? 'video/mp4' : ext === 'webp' ? 'image/webp' : 'image/png';
      ctx.logger.info('comfyui 生成完成', { promptId, ext });
      return [{ buffer, mime, name: `comfy-${promptId.slice(0, 6)}` }];
    }
    throw new Error('生成超时：ComfyUI 未在预期时间内出图');
  },
});