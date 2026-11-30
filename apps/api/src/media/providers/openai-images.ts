import {
  defineMediaProvider,
  type MediaGenerateRequest,
  type MediaProviderContext,
  type ProviderConfig,
  type ProviderProbeResult,
  type ProviderValidation,
} from '@tokusya/shared';

export default defineMediaProvider({
  id: 'openai-images',
  name: 'OpenAI 兼容图片接口',
  description: '调用 /images/generations，支持 b64_json 或图片 URL 返回',
  capabilities: ['image.generate'],
  configSchema: [
    { key: 'baseUrl', label: '接口地址', type: 'string', required: true, placeholder: 'https://api.openai.com/v1' },
    { key: 'model', label: '模型', type: 'string', placeholder: 'gpt-image-1' },
    { key: 'apiKeyEnv', label: '密钥环境变量', type: 'string', help: '留空则复用「文本模型」里配置的 API Key' },
    { key: 'size', label: '尺寸', type: 'select', options: [
      { value: '1024x1024', label: '1024 × 1024' },
      { value: '1536x1024', label: '1536 × 1024' },
      { value: '1024x1536', label: '1024 × 1536' },
    ], default: '1024x1024' },
    { key: 'timeoutSec', label: '超时（秒）', type: 'number', default: 120 },
  ],

  validateConfig(config: ProviderConfig): ProviderValidation {
    const errors: string[] = [];
    if (!config.baseUrl) errors.push('缺少接口地址（baseUrl）');
    return { ok: errors.length === 0, errors };
  },

  async probe(config: ProviderConfig, ctx: MediaProviderContext): Promise<ProviderProbeResult> {
    const key = config.apiKeyEnv ? process.env[config.apiKeyEnv] : '';
    if (!key) {
      return { ok: false, detail: config.apiKeyEnv ? `环境变量 ${config.apiKeyEnv} 为空` : '未直接配置密钥，将复用文本模型的 Key' };
    }
    try {
      const res = await ctx.fetch(`${config.baseUrl!.replace(/\/$/, '')}/models`, {
        headers: { authorization: `Bearer ${key}` },
      });
      return { ok: res.ok, detail: res.ok ? '接口可达、密钥有效' : `接口返回 ${res.status}` };
    } catch (err) {
      return { ok: false, detail: `无法连接：${(err as Error).message}` };
    }
  },

  async generate(request: MediaGenerateRequest, config: ProviderConfig, _models, ctx) {
    const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const key = config.apiKeyEnv ? process.env[config.apiKeyEnv] ?? '' : '';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), (config.timeoutSec ?? 120) * 1000);
    try {
      const res = await ctx.fetch(`${baseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          model: config.model || 'gpt-image-1',
          prompt: request.prompt,
          n: request.count ?? 1,
          size: config.size || '1024x1024',
          response_format: 'b64_json',
        }),
        signal: ctx.signal ?? ctrl.signal,
      });
      if (!res.ok) throw new Error(`图片服务返回 ${res.status}：${(await res.text()).slice(0, 200)}`);
      const data = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
      const items = data.data ?? [];
      if (!items.length) throw new Error('图片服务未返回图像');

      const artifacts = [];
      for (const item of items) {
        if (item.b64_json) {
          artifacts.push({ buffer: new Uint8Array(Buffer.from(item.b64_json, 'base64')), mime: 'image/png' });
        } else if (item.url) {
          const img = await ctx.fetch(item.url);
          artifacts.push({ buffer: new Uint8Array(await img.arrayBuffer()), mime: 'image/png' });
        }
      }
      if (!artifacts.length) throw new Error('图片服务未返回可用内容');
      return artifacts;
    } finally {
      clearTimeout(timer);
    }
  },
});