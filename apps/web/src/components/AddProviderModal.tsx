import { useRef, useState } from 'react';
import { api } from '../api';

interface Props {
  onClose: () => void;
  onCreated: () => Promise<void>;
  onError: (message: string) => void;
}

type Imported = Awaited<ReturnType<typeof api.importProviderTs>>;

/**
 * 添加供应商：上传 .ts 文件，或直接粘贴其他 AI 产出的代码。
 * 代码按 MediaProvider 契约自检后落盘到 apps/api/data/providers，并自动注册供应商。
 */
export function AddProviderModal({ onClose, onCreated, onError }: Props) {
  const [mode, setMode] = useState<'upload' | 'paste'>('paste');
  const [source, setSource] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Imported | null>(null);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const readFile = async (file: File) => {
    const text = await file.text();
    setSource(text);
    setFileName(file.name);
    setMode('paste');
  };

  const submit = async () => {
    if (!source.trim()) return;
    setBusy(true);
    setError('');
    try {
      const imported = await api.importProviderTs({ source, fileName: fileName || undefined });
      setResult(imported);
      await onCreated();
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      onError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" style={{ zIndex: 60 }} onClick={onClose}>
      <div className="modal narrow" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>添加供应商</h2>
          <span className="pill">按 MediaProvider 契约导入</span>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          {!result && (
            <>
              <div className="notice">
                导入的 TS 必须默认导出 <code>defineMediaProvider({'{...}'})</code>，并实现{' '}
                <code>capabilities / configSchema / validateConfig / probe / generate</code>。
                没有现成代码时，先点「复制接入提示词」交给其他 AI 生成。
              </div>

              <div className="chips" style={{ marginBottom: 10 }}>
                <button
                  className={`chip`}
                  style={mode === 'paste' ? { borderColor: 'var(--cyan)', color: 'var(--cyan)' } : undefined}
                  onClick={() => setMode('paste')}
                >
                  粘贴代码
                </button>
                <button
                  className={`chip`}
                  style={mode === 'upload' ? { borderColor: 'var(--cyan)', color: 'var(--cyan)' } : undefined}
                  onClick={() => setMode('upload')}
                >
                  上传 .ts 文件
                </button>
              </div>

              {mode === 'upload' ? (
                <div
                  className="drop-zone"
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const file = e.dataTransfer.files?.[0];
                    if (file) void readFile(file);
                  }}
                >
                  点击选择或拖入 <b>*.ts</b> 适配器文件
                  <div style={{ marginTop: 6, fontSize: 11 }}>文件名可决定适配器 id，例如 my-vendor.ts</div>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                    <input
                      value={fileName}
                      onChange={(e) => setFileName(e.target.value)}
                      placeholder="文件名（可选，例如 my-vendor.ts）"
                      style={{ flex: 1 }}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{source.length} 字符</span>
                  </div>
                  <textarea
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                    placeholder={"import { defineMediaProvider } from '@tokusya/shared';\n\nexport default defineMediaProvider({\n  id: 'my-vendor',\n  ...\n});"}
                    style={{
                      width: '100%',
                      height: 260,
                      fontFamily: 'var(--mono)',
                      fontSize: 11.5,
                      lineHeight: 1.6,
                      resize: 'vertical',
                    }}
                  />
                </>
              )}

              <input
                ref={fileRef}
                type="file"
                accept=".ts,.js,text/typescript"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void readFile(file);
                }}
              />

              {error && (
                <div className="notice" style={{ marginTop: 12, borderColor: 'var(--danger)', color: '#ffc7c7' }}>
                  {error}
                </div>
              )}
            </>
          )}

          {result && (
            <>
              <div className="provider">
                <div className="provider-name">
                  {result.provider.name}
                  <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>· {result.provider.kindLabel}</span>
                  <span className="pill ok">{result.replaced ? '已更新' : '已注册'}</span>
                </div>
                <div className="provider-sub">{result.file}</div>
                <div className="provider-foot">
                  <span className={`pill ${result.validation.ok ? 'ok' : 'bad'}`}>{result.validation.detail}</span>
                  <span className={`pill ${result.probe.ok ? 'ok' : 'bad'}`}>{result.probe.detail}</span>
                </div>
              </div>
              <div className="models-table">
                <div className="model-row">
                  <span className="tag">adapter</span> {result.adapter.id}
                </div>
                <div className="model-row">
                  <span className="tag">能力</span> {result.adapter.capabilities.join(' / ')}
                </div>
                <div className="model-row">
                  <span className="tag">模型</span>{' '}
                  {result.provider.models.map((m) => `${m.name}(${m.kind})`).join('、') || '—'}
                </div>
              </div>
              <div className="notice" style={{ marginTop: 12 }}>
                下一步：在供应商卡片里点「编辑模型」，按该适配器声明的字段补齐地址与密钥，再点「检测连接」。
              </div>
            </>
          )}
        </div>

        <div className="modal-foot">
          {!result ? (
            <>
              <button className="ghost-btn" onClick={onClose}>
                取消
              </button>
              <button className="primary-btn" onClick={() => void submit()} disabled={busy || !source.trim()}>
                {busy ? <span className="spin" /> : '导入并注册'}
              </button>
            </>
          ) : (
            <button className="primary-btn" onClick={onClose}>
              完成
            </button>
          )}
        </div>
      </div>
    </div>
  );
}