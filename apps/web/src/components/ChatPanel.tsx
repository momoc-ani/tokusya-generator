import { useEffect, useRef, useState } from 'react';
import type { DesignDoc } from '@tokusya/shared';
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
}

const QUICK = [
  '引擎盖贴樱花，右下一点',
  '换成深海蓝，哑光',
  '左右侧身对称贴青海波',
  '贴花旋转 -12 度，半透明',
  '看侧视图',
];

interface Props {
  design: DesignDoc;
  onDesign: (design: DesignDoc) => void;
  onVersion: () => void;
  engine: 'llm' | 'rules';
  model?: string;
  onOpenSettings: () => void;
}

export function ChatPanel({ design, onDesign, onVersion, engine, model, onOpenSettings }: Props) {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'hello',
      role: 'assistant',
      text: '我是这台 G6 的设计助手。可以直接说「引擎盖贴樱花」「漆面换成樱花粉」「右侧贴花放大一点」，我会改设计稿并留版本。',
      tools: [],
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef(false);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const send = async (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    abortRef.current = false;
    setInput('');

    const userId = `u_${Date.now()}`;
    const replyId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', text: content, tools: [] },
      { id: replyId, role: 'assistant', text: '', tools: [] },
    ]);

    const history = messages
      .filter((m) => m.text.trim())
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.text }));

    const update = (fn: (msg: Message) => Message) =>
      setMessages((prev) => prev.map((m) => (m.id === replyId ? fn(m) : m)));

    try {
      await chatStream({ designId: design.id, message: content, history }, {
        onEvent: (event) => {
          if (event.type === 'status') update((m) => ({ ...m, status: event.text }));
          if (event.type === 'text') update((m) => ({ ...m, text: m.text + event.delta, status: undefined }));
          if (event.type === 'tool_call')
            update((m) => ({
              ...m,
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
          if (event.type === 'done') {
            update((m) => ({ ...m, engine: event.engine, status: undefined }));
            onVersion();
          }
          if (event.type === 'error') update((m) => ({ ...m, text: `${m.text}\n[出错] ${event.message}`, status: undefined }));
        },
      });
    } catch (err) {
      update((m) => ({ ...m, text: `${m.text}\n[连接失败] ${(err as Error).message}`, status: undefined }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat">
      <div className="chat-head">
        <span className={`dot ${engine === 'rules' ? 'rules' : ''}`} />
        <strong style={{ fontSize: 12, fontWeight: 600 }}>设计助手</strong>
        <span className="pill" style={{ marginLeft: 2 }}>
          {engine === 'llm' ? model || 'OpenAI 兼容' : '本地指令解析'}
        </span>
        <div className="spacer" />
        <button className="text-btn" onClick={onOpenSettings}>
          接入模型
        </button>
      </div>

      <div className="chat-log" ref={logRef}>
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.tools.map((tool) => (
              <div key={tool.callId} className={`tool-card ${tool.ok === undefined ? '' : tool.ok ? 'ok' : 'fail'}`}>
                <span className="tool-icon">{tool.ok === undefined ? '·' : tool.ok ? '✓' : '!'}</span>
                <div>
                  <b>{tool.title}</b>
                  {tool.summary ? tool.summary : tool.ok === undefined ? '执行中…' : ''}
                </div>
              </div>
            ))}
            {(m.text || m.status) && (
              <div className="bubble">
                {m.text}
                {m.status && (
                  <span style={{ color: 'var(--text-3)', fontSize: 11, display: 'block', marginTop: m.text ? 6 : 0 }}>
                    {m.status}
                  </span>
                )}
              </div>
            )}
            {m.engine && <div className="msg-meta">engine: {m.engine}</div>}
          </div>
        ))}
      </div>

      <div className="chat-input">
        <div className="chips">
          {QUICK.map((q) => (
            <button key={q} className="chip" onClick={() => send(q)} disabled={busy}>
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
            {busy ? '生成中…' : 'Enter 发送 · Shift+Enter 换行'}
          </span>
          <div className="spacer" />
          <button className="primary-btn" onClick={() => void send(input)} disabled={busy || !input.trim()}>
            {busy ? <span className="spin" /> : '发送'}
          </button>
        </div>
      </div>
    </div>
  );
}