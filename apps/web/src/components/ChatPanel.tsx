import { useEffect, useRef, useState } from 'react';
import type { ChatMetrics, ConversationMessage, DesignDoc } from '@tokusya/shared';
import { chatStream } from '../api';

interface ToolEntry {
  callId: string;
  name: string;
  title: string;
  ok?: boolean;
  summary?: string;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools: ToolEntry[];
  status?: string;
  engine?: string;
  metrics?: ChatMetrics;
  error?: boolean;
}

const QUICK = [
  '引擎盖贴樱花，右下一点',
  '换成深海蓝，哑光',
  '左右侧身对称贴青海波',
  '贴花旋转 -12 度，半透明',
  '看侧视图',
];

const TOOL_ICON: Record<string, string> = {
  add_decal: '＋',
  update_decal: '↺',
  remove_decal: '－',
  set_paint: '◐',
  set_camera: '◎',
  set_vehicle: '⇄',
  search_media: '⌕',
  generate_image: '✦',
  get_design: 'ⓘ',
};

function fmtMs(ms?: number) {
  if (!ms) return '—';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function MetricsRow({ metrics }: { metrics: ChatMetrics }) {
  return (
    <div className="metrics">
      <span className="metrics-item" title="从发送到第一个字">
        首字 {fmtMs(metrics.firstTokenMs)}
      </span>
      <span className="metrics-sep" />
      <span className="metrics-item" title={metrics.tokenSource === 'provider' ? '服务端 usage 统计' : '按字符估算'}>
        {metrics.tokensPerSec ?? '—'} tok/s
      </span>
      <span className="metrics-sep" />
      <span className="metrics-item">{metrics.tokens ?? 0} tok</span>
      {metrics.toolCalls ? (
        <>
          <span className="metrics-sep" />
          <span className="metrics-item">{metrics.toolCalls} 次工具</span>
        </>
      ) : null}
      <span className="metrics-sep" />
      <span className="metrics-item">{metrics.engine === 'llm' ? '模型' : '本地解析'}</span>
      {metrics.versionSeq ? (
        <>
          <span className="metrics-sep" />
          <span className="metrics-item metrics-version">第 {metrics.versionSeq} 版</span>
        </>
      ) : null}
    </div>
  );
}

interface Props {
  design: DesignDoc;
  conversationId: string;
  initialMessages?: ConversationMessage[];
  onDesign: (design: DesignDoc) => void;
  onVersion: () => void;
  engine: 'llm' | 'rules';
  model?: string;
  onOpenSettings: () => void;
}

const GREETING: Message = {
  id: 'hello',
  role: 'assistant',
  text: '我是这台车的设计助手。可以直接说「引擎盖贴樱花」「漆面换成樱花粉」「右侧贴花放大一点」，我会改设计稿并留版本。',
  tools: [],
};

export function ChatPanel({
  design,
  conversationId,
  initialMessages,
  onDesign,
  onVersion,
  engine,
  model,
  onOpenSettings,
}: Props) {
  const [messages, setMessages] = useState<Message[]>(() => {
    if (!initialMessages?.length) return [GREETING];
    return initialMessages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      tools: m.tools,
      metrics: m.metrics,
      engine: m.engine,
    }));
  });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    const el = logRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  };

  useEffect(() => {
    if (atBottom) scrollToBottom('smooth');
  }, [messages, atBottom]);

  const onScroll = () => {
    const el = logRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
  };

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    setAtBottom(true);
    setInput('');

    const userId = `u_${Date.now()}`;
    const replyId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', text: content, tools: [] },
      { id: replyId, role: 'assistant', text: '', tools: [], status: '正在理解需求…' },
    ]);

    const history = messages
      .filter((m) => m.text.trim())
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.text }));

    const update = (fn: (msg: Message) => Message) =>
      setMessages((prev) => prev.map((m) => (m.id === replyId ? fn(m) : m)));

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await chatStream(
        { conversationId, message: content, history },
        {
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'status') update((m) => ({ ...m, status: event.text }));
            if (event.type === 'text') update((m) => ({ ...m, text: m.text + event.delta, status: undefined }));
            if (event.type === 'tool_call')
              update((m) => ({
                ...m,
                status: undefined,
                tools: [...m.tools, { callId: event.callId, name: event.name, title: event.title }],
              }));
            if (event.type === 'tool_result')
              update((m) => ({
                ...m,
                tools: m.tools.map((t) =>
                  t.callId === event.callId ? { ...t, ok: event.ok, summary: event.summary } : t,
                ),
              }));
            if (event.type === 'design') onDesign(event.design);
            if (event.type === 'metrics') update((m) => ({ ...m, metrics: event.metrics }));
            if (event.type === 'done') {
              update((m) => ({ ...m, engine: event.engine, status: undefined }));
              onVersion();
            }
            if (event.type === 'error')
              update((m) => ({ ...m, text: `${m.text}\n[出错] ${event.message}`, status: undefined, error: true }));
          },
        },
      );
    } catch (err) {
      const aborted = (err as Error).name === 'AbortError';
      update((m) => ({
        ...m,
        status: undefined,
        error: !aborted,
        text: m.text || (aborted ? '已停止生成。' : `[连接失败] ${(err as Error).message}`),
      }));
    } finally {
      abortRef.current = null;
      setBusy(false);
      update((m) => ({ ...m, status: undefined }));
    }
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const last = messages[messages.length - 1];

  return (
    <div className="chat">
      <div className="chat-head">
        <span className={`dot ${engine === 'rules' ? 'rules' : ''}`} />
        <strong style={{ fontSize: 12, fontWeight: 600 }}>设计助手</strong>
        <span className="pill">{engine === 'llm' ? model || 'OpenAI 兼容' : '本地指令解析'}</span>
        <div className="spacer" />
        <button className="text-btn" onClick={onOpenSettings}>
          接入模型
        </button>
      </div>

      <div className="chat-log" ref={logRef} onScroll={onScroll}>
        {messages.map((m) => {
          const streaming = busy && m.id === last?.id && m.role === 'assistant';
          return (
            <div key={m.id} className={`msg ${m.role}`}>
              <div className="msg-avatar">{m.role === 'user' ? '你' : 'AI'}</div>
              <div className="msg-body">
                {m.tools.length > 0 && (
                  <div className="tool-timeline">
                    {m.tools.map((tool) => (
                      <div
                        key={tool.callId}
                        className={`tool-card ${tool.ok === undefined ? 'pending' : tool.ok ? 'ok' : 'fail'}`}
                      >
                        <span className="tool-icon">{TOOL_ICON[tool.name] ?? '·'}</span>
                        <div className="tool-text">
                          <b>{tool.title}</b>
                          <span>{tool.summary ?? (tool.ok === undefined ? '执行中…' : '')}</span>
                        </div>
                        {tool.ok === undefined ? (
                          <span className="tool-dot" />
                        ) : (
                          <span className={`tool-state ${tool.ok ? 'ok' : 'fail'}`}>{tool.ok ? '完成' : '失败'}</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {(m.text || m.status) && (
                  <div className={`bubble ${m.error ? 'error' : ''}`}>
                    {m.text}
                    {streaming && <span className="caret" />}
                    {m.status && !m.text && (
                      <span className="thinking">
                        {m.status}
                        <i />
                        <i />
                        <i />
                      </span>
                    )}
                    {m.status && m.text && <span className="status-line">{m.status}</span>}
                  </div>
                )}

                {m.metrics && <MetricsRow metrics={m.metrics} />}
              </div>
            </div>
          );
        })}
      </div>

      {!atBottom && (
        <button className="scroll-latest" onClick={() => { setAtBottom(true); scrollToBottom(); }}>
          ↓ 回到最新
        </button>
      )}

      <div className="chat-input">
        <div className="chips">
          {QUICK.map((q) => (
            <button key={q} className="chip" onClick={() => void send(q)} disabled={busy}>
              {q}
            </button>
          ))}
        </div>
        <textarea
          value={input}
          placeholder="说说你想要的效果，或直接下达修改指令…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
              e.preventDefault();
              void send(input);
            }
          }}
        />
        <div className="chat-actions">
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
            {busy ? '生成中…' : input ? `${input.length} 字 · Enter 发送` : 'Enter 发送 · Shift+Enter 换行'}
          </span>
          <div className="spacer" />
          {busy ? (
            <button className="ghost-btn" onClick={stop}>
              停止
            </button>
          ) : (
            <button className="primary-btn" onClick={() => void send(input)} disabled={!input.trim()}>
              发送
            </button>
          )}
        </div>
      </div>
    </div>
  );
}