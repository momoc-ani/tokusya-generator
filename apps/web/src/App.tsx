import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SURFACE_LABELS,
  defaultAnchorsForSurface,
  getVehicle,
  type AiEngineConfig,
  type DesignDoc,
  type DesignVersion,
  type MediaAsset,
  type Provider,
  type SurfaceId,
} from '@tokusya/shared';
import { api } from './api';
import { Stage, OrthoPanel } from './components/Stage';
import { LeftPanel } from './components/LeftPanel';
import { ChatPanel } from './components/ChatPanel';
import { MediaModal } from './components/MediaModal';
import { PrintModal } from './components/PrintModal';
import { SettingsModal } from './components/SettingsModal';
import type { CarStudio } from './studio/CarStudio';

export default function App() {
  const [design, setDesignState] = useState<DesignDoc | null>(null);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [ai, setAi] = useState<AiEngineConfig>({ baseUrl: '', model: '', temperature: 0.4, maxSteps: 6, hasApiKey: false });
  const [versions, setVersions] = useState<DesignVersion[]>([]);
  const [studio, setStudio] = useState<CarStudio | null>(null);
  const [selectedDecal, setSelectedDecal] = useState<string | null>(null);
  const [modal, setModal] = useState<'media' | 'print' | 'settings' | 'history' | null>(null);
  const [toast, setToast] = useState<{ text: string; err?: boolean } | null>(null);
  const [showAnchors, setShowAnchors] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [engine, setEngine] = useState<'llm' | 'rules'>('rules');
  const saveTimer = useRef<number | null>(null);

  const notify = useCallback((text: string, err = false) => {
    setToast({ text, err });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  const refreshMedia = useCallback(async () => setMedia(await api.media()), []);
  const refreshProviders = useCallback(async () => setProviders(await api.providers()), []);
  const refreshVersions = useCallback(async () => {
    if (!design) return;
    setVersions(await api.versions(design.id));
  }, [design?.id]);

  useEffect(() => {
    (async () => {
      try {
        const [health, designs, mediaList, providerList, settings] = await Promise.all([
          api.health(),
          api.designs(),
          api.media(),
          api.providers(),
          api.settings(),
        ]);
        setEngine(health.engine === 'llm' ? 'llm' : 'rules');
        setAi(settings.ai);
        setMedia(mediaList);
        setProviders(providerList);
        const current = designs[0] ?? (await api.createDesign({ name: '未命名痛车' }));
        setDesignState(current);
        setVersions(await api.versions(current.id));
      } catch (err) {
        notify(`初始化失败：${(err as Error).message}`, true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = useCallback(
    (next: DesignDoc) => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        api.patchDesign(next.id, next).catch((err) => notify(`保存失败：${(err as Error).message}`, true));
      }, 350);
    },
    [notify],
  );

  const setDesign = useCallback(
    (next: DesignDoc, save = true) => {
      setDesignState(next);
      if (save) persist(next);
    },
    [persist],
  );

  const patch = useCallback(
    (partial: Partial<DesignDoc>) => {
      if (!design) return;
      setDesign({ ...design, ...partial });
    },
    [design, setDesign],
  );

  const applyMedia = async (asset: MediaAsset, surface: SurfaceId) => {
    if (!design) return;
    const decal = {
      id: `dec_${Math.random().toString(36).slice(2, 10)}`,
      name: asset.name,
      url: asset.url,
      surface,
      u: 0,
      v: 0,
      width: 0.5,
      height: 0.5,
      rotation: 0,
      opacity: 1,
      blend: 'normal' as const,
      flipX: false,
      visible: true,
      mediaId: asset.id,
    };
    setDesign({ ...design, decals: [...design.decals, decal] });
    setSelectedDecal(decal.id);
    setModal(null);
    notify(`已贴到${SURFACE_LABELS[surface]}：${asset.name}`);
  };

  const generateAnchors = async () => {
    if (!design) return;
    const surfaces = Array.from(new Set(design.decals.map((d) => d.surface))) as SurfaceId[];
    const targets = surfaces.length ? surfaces : (['hood'] as SurfaceId[]);
    try {
      const updated = await api.generateAnchors(design.id, targets);
      setDesignState(updated);
      notify(`已生成 ${targets.map((s) => SURFACE_LABELS[s]).join('、')} 的锚点`);
    } catch (err) {
      notify((err as Error).message, true);
    }
  };

  const exportCapture = (kind: 'main' | 'ortho') => {
    if (!studio) return;
    const data = kind === 'main' ? studio.captureMain() : studio.captureOrtho();
    if (!data) return;
    const link = document.createElement('a');
    link.href = data;
    link.download = `${design?.name ?? 'tokusya'}-${kind === 'main' ? 'view' : 'orthographic'}.png`;
    link.click();
    notify(kind === 'main' ? '已导出当前视角' : '已导出三视图');
  };

  if (!design) {
    return (
      <div className="loading-veil" style={{ position: 'fixed' }}>
        <span className="spin" />
      </div>
    );
  }

  const vehicle = getVehicle(design.vehicleId);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" />
          <div>
            痛车生成器
            <small>Tokusya Studio</small>
          </div>
        </div>
        <input
          className="design-name"
          value={design.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
        <span className="pill">{vehicle.name}</span>
        <div className="spacer" />
        <button className="ghost-btn" onClick={() => setModal('media')}>
          素材中心
        </button>
        <button className="ghost-btn" onClick={() => setModal('print')}>
          打印校验
        </button>
        <button className="ghost-btn" onClick={() => setModal('history')}>
          第 {Math.max(1, versions.length)} 版
        </button>
        <button className="ghost-btn" onClick={() => exportCapture('main')}>
          导出视角
        </button>
        <button className="ghost-btn" onClick={() => exportCapture('ortho')}>
          导出三视图
        </button>
        <button className="ghost-btn" onClick={() => setModal('settings')}>
          设置
        </button>
      </header>

      <div className="workspace">
        <LeftPanel
          design={design}
          media={media}
          selectedDecal={selectedDecal}
          onPatch={patch}
          onSelectDecal={setSelectedDecal}
          onOpenMedia={() => setModal('media')}
          anchorsVisible={showAnchors}
          onAnchorsVisible={setShowAnchors}
          onGenerateAnchors={generateAnchors}
        />
        <Stage
          design={design}
          onStudio={setStudio}
          onCameraChange={(camera) => patch({ camera })}
          showAnchors={showAnchors}
          showGrid={showGrid}
        />
        <div className="side">
          <OrthoPanel studio={studio} />
          <ChatPanel
            design={design}
            onDesign={(next) => setDesign(next, false)}
            onVersion={refreshVersions}
            engine={engine}
            model={ai.model}
            onOpenSettings={() => setModal('settings')}
          />
        </div>
      </div>

      {modal === 'media' && (
        <MediaModal
          media={media}
          providers={providers}
          onClose={() => setModal(null)}
          onRefresh={refreshMedia}
          onApply={applyMedia}
          onError={(message) => notify(message, true)}
        />
      )}

      {modal === 'print' && (
        <PrintModal
          design={design}
          onDesign={(next) => setDesignState(next)}
          onClose={() => setModal(null)}
          onError={(message) => notify(message, true)}
        />
      )}

      {modal === 'settings' && (
        <SettingsModal
          providers={providers}
          ai={ai}
          onClose={() => setModal(null)}
          onRefreshProviders={refreshProviders}
          onRefreshAi={async () => {
            const settings = await api.settings();
            setAi(settings.ai);
            const health = await api.health();
            setEngine(health.engine === 'llm' ? 'llm' : 'rules');
          }}
          onError={(message) => notify(message, true)}
          onToast={(message) => notify(message)}
        />
      )}

      {modal === 'history' && (
        <div className="modal-mask" onClick={() => setModal(null)}>
          <div className="modal narrow" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>版本历史</h2>
              <span className="pill">AI 每次改稿自动存档</span>
              <div className="spacer" />
              <button
                className="ghost-btn"
                onClick={async () => {
                  const version = await api.snapshot(design.id, '手动存档');
                  await refreshVersions();
                  notify(`已存档：${version.label}`);
                }}
              >
                存一版
              </button>
              <button className="icon-btn" onClick={() => setModal(null)} style={{ fontSize: 16 }}>
                ✕
              </button>
            </div>
            <div className="modal-body">
              {versions.length === 0 && <div className="empty">还没有版本</div>}
              {[...versions].reverse().map((version, index) => (
                <div key={version.id} className="layer" style={{ padding: '10px 12px' }}>
                  <span className="version-seq">第 {version.seq ?? versions.length - index} 版</span>
                  <div className="layer-body">
                    <b>{version.label}</b>
                    <span>
                      {new Date(version.createdAt).toLocaleString('zh-CN')} ·{' '}
                      {version.source === 'ai' ? '对话改稿' : version.source === 'restore' ? '版本恢复' : '手动存档'} ·{' '}
                      {version.doc.decals.length} 张贴花
                    </span>
                  </div>
                  {index === 0 && <span className="pill ok">当前</span>}
                  <button
                    className="ghost-btn"
                    onClick={async () => {
                      const restored = await api.restore(design.id, version.id);
                      setDesignState(restored);
                      await refreshVersions();
                      setModal(null);
                      notify('已恢复到该版本');
                    }}
                  >
                    恢复
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.text}</div>}
    </div>
  );
}