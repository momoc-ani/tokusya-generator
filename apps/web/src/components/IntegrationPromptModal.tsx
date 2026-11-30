import { useEffect, useState } from 'react';
import { api } from '../api';

interface Props {
  onClose: () => void;
  onError: (message: string) => void;
  onToast: (message: string) => void;
}

/**
 * 复制接入提示词：把契约、文件位置、注册命令、验收清单打包给外部 AI。
 * 提示词内容由服务端按契约生成，避免各处手写漂移。
 */
export function IntegrationPromptModal({ onClose, onError, onToast }: Props) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<'image.generate' | 'image.edit' | 'video.generate'>('image.generate');
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.integrationPrompt({ name, description, kind });
      setPrompt(res.prompt);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      onToast('提示词已复制，粘贴给任意 AI 即可');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      const area = document.getElementById('integration-prompt-text') as HTMLTextAreaElement | null;
      area?.select();
      onError('浏览器拒绝了剪贴板写入，已选中文本，请按 ⌘C 复制');
    }
  };

  return (
    <div className="modal-mask" style={{ zIndex: 60 }} onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>复制接入提示词</h2>
          <span className="pill">交给 Claude / Cursor / 任意 AI 实现</span>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="notice">
            提示词里包含完整 <code>MediaProvider</code> 契约（输入 / 输出 / 上下文）、文件位置、注册命令和验收清单。
            对方按提示词产出的 TS 文件丢进 <code>apps/api/data/providers/</code> 就会被自动加载。
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.7fr', gap: 10, marginBottom: 12 }}>
            <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
              供应商名称（可选）
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="某云 · 图片生成"
                style={{ width: '100%', marginTop: 4 }}
              />
            </label>
            <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
              接口说明（可选）
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="POST /v1/images/generations，返回 data[0].url"
                style={{ width: '100%', marginTop: 4 }}
              />
            </label>
            <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
              能力
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as typeof kind)}
                style={{ width: '100%', marginTop: 4 }}
              >
                <option value="image.generate">图片生成</option>
                <option value="image.edit">图片编辑</option>
                <option value="video.generate">视频生成</option>
              </select>
            </label>
          </div>

          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <button className="ghost-btn" onClick={() => void load()} disabled={loading}>
              {loading ? <span className="spin" /> : '按当前参数重新生成'}
            </button>
            <span style={{ fontSize: 11, color: 'var(--text-3)', alignSelf: 'center' }}>
              {prompt.length} 字符 · 含 TS 契约与骨架代码
            </span>
          </div>

          <textarea
            id="integration-prompt-text"
            readOnly
            value={prompt}
            style={{ width: '100%', height: 340, fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.6, resize: 'vertical' }}
          />
        </div>

        <div className="modal-foot">
          <button className="ghost-btn" onClick={onClose}>
            关闭
          </button>
          <button className="primary-btn" onClick={() => void copy()} disabled={!prompt}>
            {copied ? '已复制' : '复制提示词'}
          </button>
        </div>
      </div>
    </div>
  );
}