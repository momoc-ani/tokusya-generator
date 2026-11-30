import { useState } from 'react';
import type { AiEngineConfig, Provider } from '@tokusya/shared';
import { api } from '../api';

type Page = 'ui' | 'general' | 'text' | 'media' | 'about';

interface Props {
  providers: Provider[];
  ai: AiEngineConfig;
  onClose: () => void;
  onRefreshProviders: () => Promise<void>;
  onRefreshAi: () => Promise<void>;
  onError: (message: string) => void;
  onToast: (message: string) => void;
}

const NAV: Array<{ group?: string; key: Page; label: string; icon: string }> = [
  { key: 'ui', label: '界面设置', icon: '◐' },
  { key: 'general', label: '常规配置', icon: '⚙' },
  { group: '模型', key: 'text', label: '文本模型', icon: '⌘' },
  { group: '模型', key: 'media', label: '媒体模型', icon: '◍' },
  { group: '其他', key: 'about', label: '关于', icon: 'ⓘ' },
];

const RUNTIMES: Array<{ value: Provider['runtime']; label: string }> = [
  { value: 'comfyui', label: 'ComfyUI 本地工作流' },
  { value: 'openai-images', label: 'OpenAI 兼容图片接口' },
  { value: 'url-import', label: 'URL 导入（素材）' },
  { value: 'upload', label: '本地上传（素材）' },
];

export function SettingsModal({
  providers,
  ai,
  onClose,
  onRefreshProviders,
  onRefreshAi,
  onError,
  onToast,
}: Props) {
  const [page, setPage] = useState<Page>('media');
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<Partial<Provider>>({
    name: '自定义供应商',
    kindLabel: '图片生成',
    subtitle: 'customProvider.ts',
    version: 'v1.0.0',
    runtime: 'comfyui',
    models: [{ id: 'model-1', name: '模型 1', kind: 'image.generate' }],
    config: { baseUrl: 'http://192.168.38.226:8190', timeoutSec: 240 },
  });
  const [form, setForm] = useState({
    baseUrl: ai.baseUrl,
    model: ai.model,
    apiKey: '',
    temperature: String(ai.temperature),
    maxSteps: String(ai.maxSteps),
  });
  const [probing, setProbing] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<Record<string, string>>({});

  const saveAi = async () => {
    try {
      await api.patchAi({
        baseUrl: form.baseUrl.trim(),
        model: form.model.trim(),
        apiKey: form.apiKey || undefined,
        temperature: Number(form.temperature) || 0.4,
        maxSteps: Number(form.maxSteps) || 6,
      });
      await onRefreshAi();
      onToast('文本模型配置已保存');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const probe = async (provider: Provider) => {
    setProbing(provider.id);
    try {
      const res = await api.probeProvider(provider.id);
      setProbeResult((prev) => ({ ...prev, [provider.id]: `${res.ok ? '✓' : '!'} ${res.detail}` }));
    } catch (err) {
      setProbeResult((prev) => ({ ...prev, [provider.id]: `! ${(err as Error).message}` }));
    } finally {
      setProbing(null);
    }
  };

  const createProvider = async () => {
    try {
      await api.createProvider(draft);
      setCreating(false);
      await onRefreshProviders();
      onToast('供应商已创建');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ height: '84vh' }}>
        <div className="modal-head">
          <h2>设置</h2>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="settings">
          <nav className="settings-nav">
            {NAV.map((item) => (
              <div key={item.key}>
                {item.group && <div className="group">{item.group}</div>}
                <button
                  className={page === item.key ? 'active' : ''}
                  onClick={() => {
                    setPage(item.key);
                    setEditing(null);
                    setCreating(false);
                  }}
                >
                  <span className="ico">{item.icon}</span>
                  {item.label}
                </button>
              </div>
            ))}
          </nav>

          <div className="settings-main">
            {page === 'media' && (
              <>
                <h3>媒体模型</h3>
                <div className="sub">
                  素材与图案的供应来源。每个供应商声明自己的运行时与模型，工作台按统一契约调用，新增来源只需加一条供应商。
                </div>

                <div className="provider-list">
                  {providers.map((provider) => {
                    const open = editing === provider.id;
                    const probeText = probeResult[provider.id];
                    return (
                      <div key={provider.id} className={`provider ${provider.enabled ? '' : 'disabled'}`}>
                        <div className="provider-top">
                          <div style={{ flex: 1 }}>
                            <div className="provider-name">
                              {provider.name}
                              <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>· {provider.kindLabel}</span>
                              {provider.builtin && <span className="pill">内置</span>}
                            </div>
                            <div className="provider-sub">{provider.subtitle}</div>
                          </div>
                          <div className="provider-actions">
                            <button className="text-btn" onClick={() => setEditing(open ? null : provider.id)}>
                              ✎ 编辑模型
                            </button>
                            <button
                              className="text-btn danger"
                              disabled={provider.builtin}
                              onClick={async () => {
                                try {
                                  await api.deleteProvider(provider.id);
                                  await onRefreshProviders();
                                } catch (err) {
                                  onError((err as Error).message);
                                }
                              }}
                            >
                              ⛁ 删除
                            </button>
                          </div>
                        </div>

                        <div className="provider-foot">
                          <span className="pill">{provider.version}</span>
                          <span className="pill">{provider.models.length} 个模型</span>
                          <span className="pill">{RUNTIMES.find((r) => r.value === provider.runtime)?.label}</span>
                          {probeText && <span className="pill ok">{probeText}</span>}
                          <div className="spacer" />
                          <button
                            className="text-btn"
                            onClick={() => void probe(provider)}
                            disabled={probing === provider.id}
                          >
                            {probing === provider.id ? '检测中…' : '检测连接'}
                          </button>
                          <label className="text-btn" style={{ cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={provider.enabled}
                              onChange={async (e) => {
                                try {
                                  await api.patchProvider(provider.id, { enabled: e.target.checked });
                                  await onRefreshProviders();
                                } catch (err) {
                                  onError((err as Error).message);
                                }
                              }}
                              style={{ marginRight: 4 }}
                            />
                            启用
                          </label>
                        </div>

                        {open && (
                          <div className="models-table">
                            {provider.models.map((model) => (
                              <div key={model.id} className="model-row">
                                <span className="tag">{model.kind}</span>
                                <b style={{ color: 'var(--text)' }}>{model.name}</b>
                                <span style={{ color: 'var(--text-3)' }}>{model.id}</span>
                              </div>
                            ))}

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
                              <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                                ComfyUI 地址
                                <input
                                  defaultValue={provider.config.baseUrl ?? ''}
                                  style={{ width: '100%', marginTop: 4 }}
                                  onBlur={async (e) => {
                                    try {
                                      await api.patchProvider(provider.id, {
                                        config: { ...provider.config, baseUrl: e.target.value.trim() },
                                      });
                                      await onRefreshProviders();
                                    } catch (err) {
                                      onError((err as Error).message);
                                    }
                                  }}
                                />
                              </label>
                              <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                                工作流文件
                                <input
                                  defaultValue={provider.config.workflow ?? ''}
                                  placeholder="xxx.api.json"
                                  style={{ width: '100%', marginTop: 4 }}
                                  onBlur={async (e) => {
                                    try {
                                      await api.patchProvider(provider.id, {
                                        config: { ...provider.config, workflow: e.target.value.trim() },
                                      });
                                      await onRefreshProviders();
                                    } catch (err) {
                                      onError((err as Error).message);
                                    }
                                  }}
                                />
                              </label>
                            </div>

                            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8 }}>
                              <label className="text-btn" style={{ cursor: 'pointer' }}>
                                导入 ComfyUI API 工作流
                                <input
                                  type="file"
                                  accept="application/json"
                                  style={{ display: 'none' }}
                                  onChange={async (e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (!file) return;
                                    try {
                                      const res = await api.uploadWorkflow(provider.id, file);
                                      onToast(
                                        `已导入，识别到提示词节点 ${res.detected.promptNode ?? '-'}、输出节点 ${res.detected.outputNode ?? '-'}`,
                                      );
                                      await onRefreshProviders();
                                    } catch (err) {
                                      onError((err as Error).message);
                                    }
                                  }}
                                />
                              </label>
                              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                                节点 id 会在导入时自动识别，也可手填 promptNode / outputNode
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {creating ? (
                  <div className="provider" style={{ marginTop: 12 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        显示名称
                        <input
                          value={draft.name ?? ''}
                          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                          style={{ width: '100%', marginTop: 4 }}
                        />
                      </label>
                      <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        类型标签
                        <input
                          value={draft.kindLabel ?? ''}
                          onChange={(e) => setDraft({ ...draft, kindLabel: e.target.value })}
                          style={{ width: '100%', marginTop: 4 }}
                        />
                      </label>
                      <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        脚本名 / 副标题
                        <input
                          value={draft.subtitle ?? ''}
                          onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })}
                          style={{ width: '100%', marginTop: 4 }}
                        />
                      </label>
                      <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        运行时
                        <select
                          value={draft.runtime}
                          onChange={(e) => setDraft({ ...draft, runtime: e.target.value as Provider['runtime'] })}
                          style={{ width: '100%', marginTop: 4 }}
                        >
                          {RUNTIMES.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="provider-foot">
                      <button className="primary-btn" onClick={() => void createProvider()}>
                        创建
                      </button>
                      <button className="ghost-btn" onClick={() => setCreating(false)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="provider-add">
                    <button
                      onClick={() => {
                        setDraft({
                          name: '本地 ComfyUI',
                          kindLabel: '图片生成',
                          subtitle: 'localComfy.ts',
                          version: 'v1.0.0',
                          runtime: 'comfyui',
                          models: [{ id: 'flux-1', name: 'FLUX.1', kind: 'image.generate' }],
                          config: { baseUrl: 'http://192.168.38.226:8190', timeoutSec: 240 },
                        });
                        setCreating(true);
                      }}
                    >
                      ＋ 添加供应商
                    </button>
                    <button
                      onClick={() => {
                        setDraft({
                          name: '自定义供应商',
                          kindLabel: '图片生成',
                          subtitle: 'customProvider.ts',
                          version: 'v1.0.0',
                          runtime: 'openai-images',
                          models: [{ id: 'custom-model', name: '自定义模型', kind: 'image.generate' }],
                          config: {},
                        });
                        setCreating(true);
                      }}
                    >
                      ⌾ 添加自定义供应商
                    </button>
                  </div>
                )}
              </>
            )}

            {page === 'text' && (
              <>
                <h3>文本模型</h3>
                <div className="sub">
                  对话式改稿走 OpenAI 兼容协议（/chat/completions + function calling）。填 DashScope、DeepSeek、
                  自建网关都可以；未配置时自动降级为本地指令解析。
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, maxWidth: 640 }}>
                  <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    Base URL
                    <input
                      value={form.baseUrl}
                      placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                      onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                      style={{ width: '100%', marginTop: 4 }}
                    />
                  </label>
                  <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    模型
                    <input
                      value={form.model}
                      placeholder="qwen-plus"
                      onChange={(e) => setForm({ ...form, model: e.target.value })}
                      style={{ width: '100%', marginTop: 4 }}
                    />
                  </label>
                  <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    API Key {ai.hasApiKey ? '（已配置，留空则不修改）' : '（未配置）'}
                    <input
                      type="password"
                      value={form.apiKey}
                      placeholder={ai.hasApiKey ? '••••••••' : 'sk-...'}
                      onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                      style={{ width: '100%', marginTop: 4 }}
                    />
                  </label>
                  <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    Temperature
                    <input
                      value={form.temperature}
                      onChange={(e) => setForm({ ...form, temperature: e.target.value })}
                      style={{ width: '100%', marginTop: 4 }}
                    />
                  </label>
                  <label style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    单轮最大工具步数
                    <input
                      value={form.maxSteps}
                      onChange={(e) => setForm({ ...form, maxSteps: e.target.value })}
                      style={{ width: '100%', marginTop: 4 }}
                    />
                  </label>
                </div>
                <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
                  <button className="primary-btn" onClick={() => void saveAi()}>
                    保存
                  </button>
                  <button
                    className="ghost-btn"
                    onClick={async () => {
                      try {
                        const health = await api.health();
                        onToast(`当前引擎：${health.engine === 'llm' ? health.ai.model : '本地指令解析'}`);
                      } catch (err) {
                        onError((err as Error).message);
                      }
                    }}
                  >
                    检查引擎状态
                  </button>
                </div>
                <div className="notice" style={{ marginTop: 16, maxWidth: 640 }}>
                  密钥只存本机 data/settings.json，接口返回时只给「已配置」标记，不回传明文。
                </div>
              </>
            )}

            {page === 'ui' && (
              <>
                <h3>界面设置</h3>
                <div className="sub">工作台显示项与默认视角。</div>
                <div className="notice" style={{ maxWidth: 620 }}>
                  视口拖动、三视图与锚点叠加都是实时渲染；需要更高的三视图精度时，用「导出」拿到正交渲染图。
                </div>
              </>
            )}

            {page === 'general' && (
              <>
                <h3>常规配置</h3>
                <div className="sub">本地运行信息。</div>
                <div className="models-table" style={{ borderTop: 'none' }}>
                  <div className="model-row">
                    <span className="tag">API</span> http://127.0.0.1:8787
                  </div>
                  <div className="model-row">
                    <span className="tag">Web</span> http://127.0.0.1:5173
                  </div>
                  <div className="model-row">
                    <span className="tag">数据</span> apps/api/data（设计稿 / 素材 / 版本 / 打印包）
                  </div>
                  <div className="model-row">
                    <span className="tag">车模</span> apps/web/public/vehicles
                  </div>
                </div>
              </>
            )}

            {page === 'about' && (
              <>
                <h3>关于</h3>
                <div className="sub">痛车生成器 · TOKUSYA STUDIO</div>
                <div className="models-table" style={{ borderTop: 'none', gap: 10 }}>
                  <div className="model-row">
                    <span className="tag">架构</span> React + three.js 工作台 / Fastify 设计服务 / OpenAI 兼容 Agent
                  </div>
                  <div className="model-row">
                    <span className="tag">贴花</span> DecalGeometry 投影，不依赖车模 UV，换车不用重做素材
                  </div>
                  <div className="model-row">
                    <span className="tag">打印</span> 语义面模板 + A/B/C/D 锚点 + 100mm 标尺 + 实测回填补偿
                  </div>
                  <div className="model-row">
                    <span className="tag">模型</span> ToyCar（CC0）、参数化 G6（原创几何）、G6 官方模型（仅演示）
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}