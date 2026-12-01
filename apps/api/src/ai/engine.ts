import {
  SURFACE_LABELS,
  defaultAnchorsForSurface,
  getVehicle,
  type ChatEvent,
  type DesignDoc,
  type SurfaceId,
} from '@tokusya/shared';
import { addVersion, getSettings, listMedia, listProviders, publicAiConfig, resolveAiKey } from '../store';
import { listAllVehicles, resolveVehicle } from '../vehicles';
import { DesignEditor, TOOL_DEFINITIONS, executeTool, providerBrief, toolTitle } from './tools';
import { runRuleEngine } from './rules';

function systemPrompt(design: DesignDoc, mediaSummary: string) {
  const vehicle = resolveVehicle(design.vehicleId);
  const vehicleList = listAllVehicles()
    .map((item) => `${item.id}（${item.name}${item.demoOnly ? '，仅演示' : ''}）`)
    .join('、');
  return `你是「痛车生成器」的设计助手，服务于汽车贴花（itasha / 痛车）设计工作台。

当前车系：${vehicle.name}（车长 ${vehicle.dimensions?.length ?? 4400}mm，轴距 ${vehicle.dimensions?.wheelbase ?? 0}mm）
可贴的语义面：hood 引擎盖、roof 车顶、left 左侧身、right 右侧身、front 前脸、rear 车尾

可用车系（set_vehicle 只能填这些 id）：${vehicleList}

设计稿当前状态（JSON）：
${JSON.stringify({ paint: design.paint, decals: design.decals.map((d) => ({ id: d.id, name: d.name, surface: d.surface, u: d.u, v: d.v, width: d.width, height: d.height, rotation: d.rotation, opacity: d.opacity })), camera: design.camera })}

素材库（只能用这些 media_id / pattern，禁止编造 URL）：
${mediaSummary}

工作规则：
1. 一切改动都通过工具调用完成，不要只描述。可以一次调用多个工具完成多步需求。
2. 贴花坐标用语义参数：surface + u/v（-0.5~0.5 面内锚点）+ width/height（占该面比例）+ rotation（度）+ opacity。
3. 左右对称需求用 add_decal 的 mirror=true，不要手动算两侧坐标。
4. 尺寸参考：引擎盖或侧身满幅贴花 width 取 0.45~0.7；小点缀取 0.2~0.3。
5. 颜色必须是 #RRGGBB。用户说「樱花粉」「深海蓝」这类词时选合适色值，不要保留文字。
6. 用户要求生成新图案时才调用 generate_image；它依赖本地 ComfyUI，可能失败，失败就如实说明并建议先上传。
7. 回复用中文，口语、简短，说明做了什么（面、尺寸、角度），不要贴大段 JSON。
8. 用户提到打印、锚点、贴装时，提醒可用「打印校验」导出带 A/B/C/D 锚点的模板并回填实测间距。`;
}

function mediaSummary(): string {
  const media = listMedia();
  const builtin = media.filter((m) => m.source === 'builtin').slice(0, 20);
  const others = media.filter((m) => m.source !== 'builtin').slice(0, 20);
  const fmt = (m: (typeof media)[number]) => `- ${m.name}（id=${m.id}，标签：${m.tags.join('/') || '无'}）`;
  return [...builtin, ...others].map(fmt).join('\n') || '（素材库为空）';
}

export interface ChatOptions {
  design: DesignDoc;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  emit: (event: ChatEvent) => void;
}

export interface ChatResult {
  design: DesignDoc;
  engine: 'llm' | 'rules';
  model?: string;
  versionId?: string;
}

function ensureAnchors(editor: DesignEditor) {
  const surfaces = Array.from(new Set(editor.doc.decals.filter((d) => d.visible).map((d) => d.surface))) as SurfaceId[];
  for (const surface of surfaces) {
    if (!editor.doc.anchors.some((a) => a.surface === surface)) {
      editor.doc.anchors.push(...defaultAnchorsForSurface(surface));
    }
  }
}

type Emit = (event: ChatEvent) => void;

interface TurnStats {
  t0: number;
  firstTokenMs?: number;
  chars: number;
  tokens: number;
  steps: number;
  toolCalls: number;
}

interface ToolCallDelta {
  id: string;
  name: string;
  args: string;
}

interface AssistantTurn {
  content: string;
  toolCalls: ToolCallDelta[];
  usage?: { completion_tokens?: number; prompt_tokens?: number };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 逐行读取 SSE，兼容 `data: {...}` 与 `[DONE]` */
async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, any>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        if (payload) {
          try {
            yield JSON.parse(payload) as Record<string, any>;
          } catch {
            /* 忽略非 JSON 心跳 */
          }
        }
      }
      index = buffer.indexOf('\n');
    }
  }
}

/** 统一处理流式与非流式响应，边收边吐字 */
async function consumeCompletion(res: Response, onDelta: (text: string) => void): Promise<AssistantTurn> {
  const contentType = res.headers.get('content-type') ?? '';

  if (!contentType.includes('text/event-stream')) {
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> } }>;
      usage?: { completion_tokens?: number; prompt_tokens?: number };
    };
    const msg = data.choices?.[0]?.message;
    const content = msg?.content ?? '';
    if (content) onDelta(content);
    return {
      content,
      toolCalls: (msg?.tool_calls ?? []).map((call) => ({
        id: call.id,
        name: call.function?.name ?? '',
        args: call.function?.arguments ?? '{}',
      })),
      usage: data.usage,
    };
  }

  let content = '';
  const acc = new Map<number, ToolCallDelta>();
  let usage: AssistantTurn['usage'];

  for await (const chunk of readSse(res.body as ReadableStream<Uint8Array>)) {
    const delta = (chunk.choices?.[0]?.delta ?? {}) as {
      content?: string;
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
    };
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      onDelta(delta.content);
    }
    for (const call of delta.tool_calls ?? []) {
      const index = call.index ?? 0;
      const current = acc.get(index) ?? { id: '', name: '', args: '' };
      if (call.id) current.id = call.id;
      if (call.function?.name) current.name = call.function.name;
      if (call.function?.arguments) current.args += call.function.arguments;
      acc.set(index, current);
    }
    if (chunk.usage) usage = chunk.usage as AssistantTurn['usage'];
  }

  return {
    content,
    toolCalls: [...acc.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call)
      .filter((call) => call.name),
    usage,
  };
}

/** 本地指令解析没有 token 流，按小片段吐字，保证同样的阅读节奏 */
async function streamRulesReply(editor: DesignEditor, message: string, emitText: (text: string) => void) {
  const reply = runRuleEngine(editor, message);
  const size = 3;
  for (let i = 0; i < reply.length; i += size) {
    emitText(reply.slice(i, i + size));
    if (i + size < reply.length) await sleep(10);
  }
}

export async function runChat({ design, message, history, emit }: ChatOptions): Promise<ChatResult> {
  const editor = new DesignEditor(design);
  const settings = getSettings();
  const key = resolveAiKey();
  const baseUrl = settings.ai.baseUrl?.replace(/\/$/, '');
  let engine: 'llm' | 'rules' = 'rules';
  let model: string | undefined;

  const stats: TurnStats = { t0: Date.now(), chars: 0, tokens: 0, steps: 0, toolCalls: 0 };
  const emitText = (delta: string) => {
    if (!delta) return;
    if (!stats.firstTokenMs) stats.firstTokenMs = Date.now() - stats.t0;
    stats.chars += delta.length;
    emit({ type: 'text', delta });
  };

  if (baseUrl) {
    try {
      emit({ type: 'status', text: `连接 ${settings.ai.model}…` });
      await runLlmLoop({ editor, message, history, emit, baseUrl, apiKey: key, model: settings.ai.model, emitText, stats });
      engine = 'llm';
      model = settings.ai.model;
    } catch (err) {
      const detail = (err as Error).message;
      emit({ type: 'status', text: `模型调用失败（${detail.slice(0, 120)}），改用本地指令解析` });
      await streamRulesReply(editor, message, emitText);
      engine = 'rules';
    }
  } else {
    emit({ type: 'status', text: '未配置文本模型，使用本地指令解析（可在设置 → 文本模型接入 OpenAI 兼容服务）' });
    await streamRulesReply(editor, message, emitText);
  }

  ensureAnchors(editor);
  const next: DesignDoc = { ...editor.doc, updatedAt: new Date().toISOString() };
  emit({ type: 'design', design: next, summary: editor.summary });

  const version = addVersion(next.id, message.slice(0, 28), 'ai', next);
  emit({ type: 'version', versionId: version.id });

  const elapsedMs = Date.now() - stats.t0;
  const tokens = stats.tokens > 0 ? stats.tokens : Math.round(stats.chars / 1.7);
  emit({
    type: 'metrics',
    metrics: {
      engine,
      firstTokenMs: stats.firstTokenMs,
      elapsedMs,
      chars: stats.chars,
      tokens,
      tokensPerSec: elapsedMs > 0 ? Number((tokens / (elapsedMs / 1000)).toFixed(1)) : undefined,
      tokenSource: stats.tokens > 0 ? 'provider' : 'estimated',
      steps: stats.steps,
      toolCalls: stats.toolCalls,
      versionSeq: version.seq,
    },
  });

  emit({ type: 'done', engine, model });
  return { design: next, engine, model, versionId: version.id };
}

async function runLlmLoop(opts: {
  editor: DesignEditor;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  emit: Emit;
  baseUrl: string;
  apiKey: string;
  model: string;
  emitText: (text: string) => void;
  stats: TurnStats;
}) {
  const { editor, message, history, emit, baseUrl, apiKey, model, emitText, stats } = opts;
  const settings = getSettings();
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemPrompt(editor.doc, mediaSummary()) },
    ...history.slice(-8).map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: message },
  ];

  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const providers = providerBrief(listProviders());
  const maxSteps = settings.ai.maxSteps;
  let saidSomething = false;

  for (let step = 0; step < maxSteps; step++) {
    stats.steps = step + 1;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        tools: TOOL_DEFINITIONS,
        tool_choice: 'auto',
        temperature: settings.ai.temperature,
        stream: true,
        stream_options: { include_usage: true },
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${res.status} ${text.slice(0, 160)}`);
    }

    const turn = await consumeCompletion(res, emitText);
    if (turn.usage?.completion_tokens) stats.tokens += turn.usage.completion_tokens;

    if (turn.toolCalls.length) {
      messages.push({
        role: 'assistant',
        content: turn.content,
        tool_calls: turn.toolCalls.map((call, index) => ({
          id: call.id || `call_${step}_${index}`,
          type: 'function',
          function: { name: call.name, arguments: call.args || '{}' },
        })),
      });

      for (const call of turn.toolCalls) {
        const callId = call.id || `call_${step}_${call.name}`;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.args || '{}') as Record<string, unknown>;
        } catch {
          args = {};
        }
        emit({ type: 'tool_call', callId, name: call.name, title: toolTitle(call.name, args), args });
        const outcome = await executeTool(call.name, args, editor);
        stats.toolCalls += 1;
        emit({ type: 'tool_result', callId, name: call.name, ok: outcome.ok, summary: outcome.summary });
        messages.push({
          role: 'tool',
          tool_call_id: callId,
          content: JSON.stringify({ ok: outcome.ok, summary: outcome.summary, result: outcome.result }).slice(0, 4000),
        });
      }

      emit({
        type: 'design',
        design: { ...editor.doc, updatedAt: new Date().toISOString() },
        summary: editor.summary,
      });
      continue;
    }

    if (turn.content.trim()) {
      saidSomething = true;
      messages.push({ role: 'assistant', content: turn.content });
      break;
    }
    break;
  }

  if (!saidSomething) {
    const summary = [
      editor.summary.paintChanged ? '已更新车漆' : '',
      editor.summary.added.length ? `新增 ${editor.summary.added.length} 张贴花` : '',
      editor.summary.updated.length ? `调整 ${editor.summary.updated.length} 张贴花` : '',
      editor.summary.removed.length ? `删除 ${editor.summary.removed.length} 张贴花` : '',
    ]
      .filter(Boolean)
      .join('，');
    emitText(summary ? `${summary}。${providers.length ? `可用供应商 ${providers.length} 个。` : ''}` : '这次没有产生改动。');
  }
}