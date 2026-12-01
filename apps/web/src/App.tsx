import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SURFACE_LABELS,
  getVehicle,
  type AiEngineConfig,
  type ConversationMessage,
  type ConversationSummary,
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
import { ConversationsModal } from './components/ConversationsModal';
import { FlatCanvas } from './components/FlatCanvas';
import { ProbePanel } from './components/ProbePanel';
import { findVehicle, useVehicles } from './vehicles';
import { PatchyModal } from './components/PatchyModal';
import { RetargetModal } from './components/RetargetModal';
import { PhotoDraftModal } from './components/PhotoDraftModal';
import { ViewsModal } from './components/ViewsModal';
import { JobsModal } from './components/JobsModal';
import { ShareModal } from './components/ShareModal';
import type { DesignCommentLinks } from './api';
import type { CarStudio } from './studio/CarStudio';

const LAST_CONVERSATION_KEY = 'tokusya.lastConversation';

export default function App() {
  const [design, setDesignState] = useState<DesignDoc | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const { vehicles, error: vehiclesError, refresh: refreshVehicles } = useVehicles();
  const [conversationId, setConversationId] = useState('');
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [ai, setAi] = useState<AiEngineConfig>({ baseUrl: '', model: '', temperature: 0.4, maxSteps: 6, hasApiKey: false });
  const [versions, setVersions] = useState<DesignVersion[]>([]);
  const [studio, setStudio] = useState<CarStudio | null>(null);
  const [selectedDecal, setSelectedDecal] = useState<string | null>(null);
  const [modal, setModal] = useState<
    | 'media'
    | 'print'
    | 'settings'
    | 'history'
    | 'conversations'
    | 'flat'
    | 'patchy'
    | 'vehicles'
    | 'retarget'
    | 'photo'
    | 'views'
    | 'jobs'
    | 'share'
    | null
  >(null);
  const [toast, setToast] = useState<{ text: string; err?: boolean } | null>(null);
  const [showAnchors, setShowAnchors] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [shareComments, setShareComments] = useState<DesignCommentLinks | null>(null);
  const [engine, setEngine] = useState<'llm' | 'rules'>('rules');
  const saveTimer = useRef<number | null>(null);

  /** 客户批注：跟着设计稿拉一次，用于车身编号牌与列表 */
  const refreshShareComments = useCallback(async () => {
    if (!design?.id) return;
    try {
      setShareComments(await api.designComments(design.id));
    } catch {
      setShareComments(null);
    }
  }, [design?.id]);

  const notify = useCallback((text: string, err = false) => {
    setToast({ text, err });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    void refreshShareComments();
  }, [refreshShareComments]);

  /** 车身粉色编号牌：取当前有效的那条分享链接，编号与分享页一致 */
  useEffect(() => {
    if (!studio) return;
    const link = shareComments?.links.find((l) => l.active);
    const pins = (link?.comments ?? [])
      .filter((c) => c.anchor)
      .map((c) => ({ surface: c.anchor!.surface, u: c.anchor!.u, v: c.anchor!.v, index: c.index }));
    studio.applyCommentPins(pins);
  }, [studio, shareComments, design?.id]);

  const focusComment = useCallback(
    (anchor: { surface: SurfaceId; u: number; v: number }) => {
      if (!studio || !studio.focusAnchor(anchor.surface, anchor.u, anchor.v)) {
        notify('这一面还没标定，暂时无法定位', true);
        return;
      }
      setModal(null);
      notify(`已定位：${SURFACE_LABELS[anchor.surface]} · u ${anchor.u} / v ${anchor.v}`);
    },
    [studio, notify],
  );

  const refreshMedia = useCallback(async () => setMedia(await api.media()), []);
  const refreshProviders = useCallback(async () => setProviders(await api.providers()), []);
  const refreshConversations = useCallback(async () => {
    const list = await api.conversations();
    setConversations(list);
    return list;
  }, []);
  const refreshVersions = useCallback(async () => {
    if (!conversationId) return;
    const detail = await api.conversation(conversationId);
    setVersions(detail.versions);
  }, [conversationId]);

  const openConversation = useCallback(async (id: string) => {
    const detail = await api.conversation(id);
    setConversationId(id);
    setDesignState(detail.design);
    setMessages(detail.messages);
    setVersions(detail.versions);
    window.localStorage.setItem(LAST_CONVERSATION_KEY, id);
  }, []);

  useEffect(() => {
    if (vehiclesError) {
      notify(`车系列表加载失败（${vehiclesError}），当前仅显示内置车系`, true);
    }
  }, [vehiclesError, notify]);

  useEffect(() => {
    (async () => {
      try {
        const [health, mediaList, providerList, settings, list] = await Promise.all([
          api.health(),
          api.media(),
          api.providers(),
          api.settings(),
          api.conversations(),
        ]);
        setEngine(health.engine === 'llm' ? 'llm' : 'rules');
        setAi(settings.ai);
        setMedia(mediaList);
        setProviders(providerList);

        let items = list;
        if (!items.length) {
          const created = await api.createConversation({ name: 'G6 · 樱色巡游' });
          items = await api.conversations();
          await openConversation(created.conversation.id);
        } else {
          const stored = window.localStorage.getItem(LAST_CONVERSATION_KEY);
          const target = items.find((c) => c.id === stored) ?? items[0];
          await openConversation(target.id);
        }
        setConversations(items);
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

  const applyMedia = async (asset: MediaAsset, surface: SurfaceId, full = false) => {
    if (!design) return;
    const decal = {
      id: `dec_${Math.random().toString(36).slice(2, 10)}`,
      name: asset.name,
      url: asset.url,
      surface,
      u: 0,
      v: 0,
      width: full ? 1 : 0.5,
      height: full ? 1 : 0.5,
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
    notify(`已贴到${SURFACE_LABELS[surface]}：${asset.name}${full ? '（满幅）' : ''}`);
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

  const captureThumbnail = useCallback(async () => {
    if (!studio || !conversationId) return;
    try {
      const dataUrl = studio.captureMain();
      await api.setConversationThumbnail(conversationId, dataUrl);
      await refreshConversations();
    } catch {
      /* 缩略图失败不影响主流程 */
    }
  }, [studio, conversationId, refreshConversations]);

  const createConversation = async () => {
    try {
      const created = await api.createConversation({
        name: `新会话 ${new Date().toLocaleDateString('zh-CN')}`,
        vehicleId: design?.vehicleId,
      });
      await refreshConversations();
      await openConversation(created.conversation.id);
      setModal(null);
      notify('已新建会话');
    } catch (err) {
      notify((err as Error).message, true);
    }
  };

  const removeConversation = async (id: string) => {
    try {
      await api.deleteConversation(id);
      const list = await refreshConversations();
      if (id === conversationId) {
        if (list.length) await openConversation(list[0].id);
        else await createConversation();
      }
      notify('会话已删除');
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

  const vehicle = findVehicle(vehicles, design.vehicleId);
  const currentConversation = conversations.find((c) => c.id === conversationId);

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
        <button className="ghost-btn" onClick={() => setModal('conversations')}>
          会话 {conversations.length}
        </button>
        <input
          className="design-name"
          value={design.name}
          onChange={(e) => patch({ name: e.target.value })}
          onBlur={() => void refreshConversations()}
        />
        <span className="pill">{vehicle.name}</span>
        <div className="spacer" />
        <button className="ghost-btn" onClick={() => setModal('flat')}>
          2D 画布
        </button>
        <button className="ghost-btn" onClick={() => setModal('patchy')}>
          精修
        </button>
        <button className="ghost-btn" onClick={() => setModal('vehicles')}>
          车系
        </button>
        <button className="ghost-btn" onClick={() => setModal('retarget')} title="把当前稿迁到另一款车">
          换车适配
        </button>
        <button className="ghost-btn" onClick={() => setModal('photo')} title="用实车照片标定板件建稿">
          照片建稿
        </button>
        <button
          className="ghost-btn"
          onClick={async () => {
            if (!design) return;
            try {
              const res = await api.mirrorSide(design.id);
              setDesignState(res.design);
              notify(res.mirrored ? '已镜像到另一侧（位置取反、图案翻转）' : '镜像未生效');
            } catch (err) {
              notify((err as Error).message, true);
            }
          }}
          title="把一侧的构图镜像到另一侧：位置取反、图案水平翻转、旋转取反"
        >
          镜像另一侧
        </button>
        <button className="ghost-btn" onClick={() => setModal('views')} title="按多个机位出图并与参考图合成版面">
          效果图
        </button>
        <button className="ghost-btn" onClick={() => setModal('media')}>
          素材中心
        </button>
        <button className="ghost-btn" onClick={() => setModal('jobs')} title="卷材排版 / 板件出图 等任务排队与状态">
          任务队列
        </button>
        <button className="ghost-btn" onClick={() => setModal('share')} title="生成只读链接给客户/门店：看效果、看尺寸、留批注">
          分享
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
          vehicle={vehicle}
          vehicles={vehicles}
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
          vehicle={vehicle}
          onStudio={setStudio}
          onCameraChange={(camera) => patch({ camera })}
          showAnchors={showAnchors}
          showGrid={showGrid}
        />
        <div className="side">
          <OrthoPanel studio={studio} />
          <ChatPanel
            key={conversationId}
            design={design}
            conversationId={conversationId}
            initialMessages={messages}
            onDesign={(next) => setDesign(next, false)}
            onVersion={async () => {
              await refreshVersions();
              window.setTimeout(() => void captureThumbnail(), 600);
            }}
            engine={engine}
            model={ai.model}
            onOpenSettings={() => setModal('settings')}
          />
        </div>
      </div>

      {modal === 'conversations' && (
        <ConversationsModal
          conversations={conversations}
          currentId={conversationId}
          onOpen={async (id) => {
            await openConversation(id);
            setModal(null);
          }}
          onCreate={createConversation}
          onDelete={removeConversation}
          onClose={() => setModal(null)}
        />
      )}

      {modal === 'flat' && (
        <FlatCanvas
          design={design}
          vehicle={vehicle}
          selectedDecal={selectedDecal}
          onSelect={setSelectedDecal}
          onPatch={patch}
          onClose={() => setModal(null)}
          onError={(message) => notify(message, true)}
        />
      )}

      {modal === 'photo' && (
        <PhotoDraftModal
          vehicles={vehicles}
          media={media}
          defaultVehicleId={design.vehicleId}
          onRefreshMedia={refreshMedia}
          onClose={() => setModal(null)}
          onCreated={async (next, conversation) => {
            await refreshConversations();
            await openConversation(conversation.id);
            setModal(null);
            notify(`照片建稿完成：${next.name}`);
          }}
          onError={(message) => notify(message, true)}
        />
      )}

      {modal === 'retarget' && (
        <RetargetModal
          design={design}
          vehicle={vehicle}
          vehicles={vehicles}
          onClose={() => setModal(null)}
          onCreated={async (next, conversation) => {
            await refreshConversations();
            await openConversation(conversation.id);
            setModal(null);
            notify(`已生成新稿：${next.name}`);
          }}
          onError={(message) => notify(message, true)}
        />
      )}

      {modal === 'vehicles' && (
        <ProbePanel
          onClose={() => setModal(null)}
          onAdopted={async () => {
            await refreshVehicles();
          }}
          onError={(message) => notify(message, true)}
          onToast={(message) => notify(message)}
        />
      )}

      {modal === 'patchy' && (
        <PatchyModal
          design={design}
          studio={studio}
          onClose={() => setModal(null)}
          onError={(message) => notify(message, true)}
        />
      )}

      {modal === 'views' && (
        <ViewsModal
          design={design}
          vehicle={vehicle}
          versionSeq={Math.max(1, versions.length)}
          studio={studio}
          onClose={() => setModal(null)}
          onSaved={async () => {
            await refreshMedia();
          }}
          onError={(message) => notify(message, true)}
        />
      )}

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

      {modal === 'jobs' && (
        <JobsModal onClose={() => setModal(null)} onError={(message) => notify(message, true)} />
      )}

      {modal === 'share' && design && (
        <ShareModal
          designId={design.id}
          designName={design.name}
          onClose={() => {
            setModal(null);
            void refreshShareComments();
          }}
          onError={(message) => notify(message, true)}
          onFocus={focusComment}
          comments={shareComments}
        />
      )}

      {modal === 'print' && (
        <PrintModal
          design={design}
          vehicle={vehicle}
          studio={studio}
          onDesign={(next) => setDesign(next)}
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
              <span className="pill">{currentConversation?.title ?? design.name}</span>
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