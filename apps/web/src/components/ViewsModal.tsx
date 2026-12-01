import { useEffect, useMemo, useState } from 'react';
import type { DesignDoc, VehicleSpec } from '@tokusya/shared';
import { SURFACE_LABELS } from '@tokusya/shared';
import type { CarStudio } from '../studio/CarStudio';
import { api } from '../api';
import { buildEditMask, maskCoverage } from '../studio/maskMath';

/** 预设机位：yaw 0=车头、±90=左右侧、180=车尾；pitch 为俯角 */
const PRESETS = [
  { key: 'front34', label: '前 3/4', yaw: -38, pitch: 11, distance: 7.6 },
  { key: 'left', label: '左侧', yaw: -90, pitch: 5, distance: 7.4 },
  { key: 'rear34', label: '后 3/4', yaw: -142, pitch: 11, distance: 7.6 },
  { key: 'right34', label: '右前 3/4', yaw: 40, pitch: 11, distance: 7.6 },
  { key: 'front', label: '前脸', yaw: 0, pitch: 7, distance: 7.6 },
  { key: 'top', label: '俯视', yaw: 0, pitch: 68, distance: 9 },
];

const DEFAULT_KEYS = ['front34', 'left', 'rear34', 'right34'];

interface ViewImage {
  label: string;
  url: string;
  /** 该图对应的机位，做遮罩时要按同一机位再渲两路遮罩 */
  preset?: { yaw: number; pitch: number; distance: number };
}

/** 局部重绘：按机位渲出剪影+贴花两路遮罩，做成 alpha=0 的待重绘图 */
async function buildMaskedSource(
  studio: CarStudio,
  shot: ViewImage,
  // 轮廓内缩 8px 把车身边线留在保留区；贴花外扩 24px，
  // 因为遮罩会被降到 latent 网格（8px/格），只护住图案像素救不回细线。
  erodePx = 8,
  dilatePx = 24,
): Promise<{ sourceUrl: string; maskUrl: string; coverage: number }> {
  if (!shot.preset) throw new Error('缺少机位信息，无法生成遮罩');
  const layers = studio.captureMaskLayers(shot.preset);
  const [srcImg, silImg, decImg] = await Promise.all([
    loadImage(shot.url),
    loadImage(layers.silhouette),
    loadImage(layers.decals),
  ]);
  if (!srcImg || !silImg || !decImg) throw new Error('遮罩图层加载失败');

  // ComfyUI 会把尺寸规整到 32 的倍数。这里用**裁剪**而不是缩放，
  // 否则保留区与原图错位，边缘会出现本不该有的重绘痕迹。
  const w = Math.max(64, Math.floor(srcImg.width / 32) * 32);
  const h = Math.max(64, Math.floor(srcImg.height / 32) * 32);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画布不可用');
  ctx.drawImage(srcImg, 0, 0, w, h, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h);

  // 两路遮罩按同一裁剪区取红通道（白=属于该层）
  const channel = (img: HTMLImageElement) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cc = c.getContext('2d');
    if (!cc) throw new Error('画布不可用');
    cc.drawImage(img, 0, 0, w, h, 0, 0, w, h);
    const data = cc.getImageData(0, 0, w, h).data;
    const out = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < out.length; i += 1, p += 4) out[i] = data[p];
    return out;
  };

  const mask = buildEditMask({
    silhouette: channel(silImg),
    decals: channel(decImg),
    width: w,
    height: h,
    erodePx,
    dilatePx,
  });

  // 遮罩单独出一张黑白图（白=重绘）。不能写进原图 alpha：
  // 画布导出时 alpha=0 的像素 RGB 会被清零，模型会把黑洞当成图案画进去。
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = w;
  maskCanvas.height = h;
  const mctx = maskCanvas.getContext('2d');
  if (!mctx) throw new Error('画布不可用');
  const maskImage = mctx.createImageData(w, h);
  for (let i = 0, p = 0; i < mask.length; i += 1, p += 4) {
    const v = mask[i] > 0 ? 255 : 0;
    maskImage.data[p] = v;
    maskImage.data[p + 1] = v;
    maskImage.data[p + 2] = v;
    maskImage.data[p + 3] = 255;
  }
  mctx.putImageData(maskImage, 0, 0);

  return {
    sourceUrl: canvas.toDataURL('image/png'),
    maskUrl: maskCanvas.toDataURL('image/png'),
    coverage: maskCoverage(mask),
  };
}

interface ViewsModalProps {
  design: DesignDoc;
  vehicle: VehicleSpec;
  versionSeq: number;
  studio: CarStudio | null;
  onClose: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
}

/** 把视角图 + 参考图排成一张效果图版面（离屏 canvas 绘制） */
async function composeSheet(input: {
  views: Array<{ label: string; img: HTMLImageElement | null }>;
  reference?: string;
  title: string;
  subtitle: string;
  meta: string[];
  footer: string;
}): Promise<string> {
  const W = 2400;
  const M = 60;
  const HEAD = 170;
  const LEFT_W = 520;
  const GAP = 32;
  const CELL_W = (W - M * 2 - LEFT_W - GAP * 2) / 2;
  const CELL_IMG_H = Math.round(CELL_W * 0.62);
  const CELL_H = CELL_IMG_H + 46;
  const rows = Math.ceil(input.views.length / 2);
  const gridH = rows * CELL_H + (rows - 1) * GAP;
  // 参考图按原始比例铺满左栏宽度，避免固定方框留下大片黑边
  const refImg = input.reference ? await loadImage(input.reference) : null;
  const refAspect = refImg ? refImg.width / Math.max(1, refImg.height) : 16 / 9;
  const refH = Math.round(LEFT_W / refAspect);
  const metaH = input.meta.length * 30 + 20;
  const bodyH = Math.max(gridH, refH + 60 + metaH);
  const FOOT = 110;
  const H = HEAD + bodyH + FOOT;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画布不可用');

  const font = (size: number, weight = 400) =>
    `${weight} ${size}px -apple-system, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif`;

  ctx.fillStyle = '#0d0f13';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = '#ffffff';
  ctx.font = font(48, 600);
  ctx.fillText(input.title, M, 92);
  ctx.fillStyle = '#9aa3b2';
  ctx.font = font(24);
  ctx.fillText(input.subtitle, M, 134);
  ctx.strokeStyle = '#242a33';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(M, HEAD - 24);
  ctx.lineTo(W - M, HEAD - 24);
  ctx.stroke();

  let y = HEAD;
  ctx.fillStyle = '#7f8896';
  ctx.font = font(22);
  ctx.fillText('设计依据 · 参考图', M, y + 24);
  const refBoxY = y + 40;
  ctx.fillStyle = '#161a20';
  ctx.fillRect(M, refBoxY, LEFT_W, refH);
  if (refImg) {
    ctx.drawImage(refImg, M, refBoxY, LEFT_W, refH);
  } else {
    ctx.fillStyle = '#5a626f';
    ctx.font = font(20);
    ctx.fillText('（本稿未关联参考图）', M + 24, refBoxY + 48);
  }

  ctx.fillStyle = '#cfd6e2';
  ctx.font = font(21);
  input.meta.forEach((line, i) => {
    ctx.fillText(line, M, refBoxY + refH + 52 + i * 30);
  });

  input.views.forEach((view, index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = M + LEFT_W + GAP + col * (CELL_W + GAP);
    const cellY = HEAD + row * (CELL_H + GAP);
    ctx.fillStyle = '#161a20';
    ctx.fillRect(x, cellY, CELL_W, CELL_IMG_H);
    const img = view.img;
    if (img) {
      const ratio = Math.min(CELL_W / img.width, CELL_IMG_H / img.height);
      const dw = img.width * ratio;
      const dh = img.height * ratio;
      ctx.drawImage(img, x + (CELL_W - dw) / 2, cellY + (CELL_IMG_H - dh) / 2, dw, dh);
    }
    ctx.fillStyle = '#e6ebf3';
    ctx.font = font(24, 500);
    ctx.fillText(view.label, x, cellY + CELL_IMG_H + 30);
  });

  ctx.fillStyle = '#6f7a89';
  ctx.font = font(21);
  ctx.fillText(input.footer, M, H - 44);

  return canvas.toDataURL('image/png');
}

/** 载入图片，失败返回 null（缺参考图不应让整张版面失败） */
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** dataURL → File，用于把渲染结果先存进素材库再送给供应商做图生图 */
async function dataUrlToFile(dataUrl: string, name: string) {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], name, { type: 'image/png' });
}

export function ViewsModal({
  design,
  vehicle,
  versionSeq,
  studio,
  onClose,
  onSaved,
  onError,
}: ViewsModalProps) {
  const [selected, setSelected] = useState<string[]>(DEFAULT_KEYS);
  const [structural, setStructural] = useState<ViewImage[]>([]);
  const [ai, setAi] = useState<ViewImage[]>([]);
  const [view, setView] = useState<'structural' | 'ai'>('structural');
  const [sheet, setSheet] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProgress, setAiProgress] = useState('');
  /** 本轮 AI 图是否走了局部重绘 */
  const [aiMasked, setAiMasked] = useState(false);
  /** 能做图生图的供应商（MiniMax H3 / ComfyUI 之类） */
  const [editor, setEditor] = useState<{ id: string; modelId?: string; name: string } | null>(null);
  /** 支持局部重绘（带 SetLatentNoiseMask 的工作流）的供应商 */
  const [maskEditor, setMaskEditor] = useState<{ id: string; modelId?: string; name: string } | null>(null);
  /** 是否锁定车身轮廓与贴花（走遮罩局部重绘） */
  const [lockOutline, setLockOutline] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const providers = await api.providers();
        const usable = providers
          .filter((p) => p.enabled)
          .map((p) => {
            const model = p.models.find((m) => m.kind === 'image.edit');
            return model ? { id: p.id, modelId: model.id, name: p.name, workflow: String(p.config?.workflow ?? '') } : null;
          })
          .filter((v): v is { id: string; modelId: string; name: string; workflow: string } => Boolean(v));
        if (cancelled) return;
        setEditor(usable[0] ?? null);
        setMaskEditor(usable.find((p) => /mask/i.test(p.workflow)) ?? null);
      } catch {
        if (!cancelled) setEditor(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const decalCount = design.decals.length;
  const surfaces = useMemo(
    () => Array.from(new Set(design.decals.map((d) => d.surface))),
    [design.decals],
  );

  const toggle = (key: string) => {
    setSelected((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));
    setSheet('');
  };

  /** 用指定图集重排版面 */
  const buildSheet = async (kind: 'structural' | 'ai', list: ViewImage[]) => {
    const loaded = await Promise.all(list.map((item) => loadImage(item.url)));
    const url = await composeSheet({
      views: list.map((item, i) => ({ label: item.label, img: loaded[i] })),
      reference: design.referenceImageUrl,
      title: `${vehicle.name} · ${design.name}`,
      subtitle: `${kind === 'ai' ? 'AI 成品图' : '3D 结构效果图'} · 第 ${versionSeq} 版 · ${new Date().toLocaleString('zh-CN')}`,
      meta: [
        `车型　${vehicle.name}`,
        `尺寸　${
          vehicle.dimensions
            ? `${Math.round(vehicle.dimensions.length)} × ${Math.round(vehicle.dimensions.width)} × ${Math.round(vehicle.dimensions.height)} mm`
            : '—'
        }`,
        `贴花　${decalCount} 张${surfaces.length ? `（${surfaces.map((s) => SURFACE_LABELS[s]).join('、')}）` : ''}`,
        `包覆　${design.wrap?.enabled ? '整版包覆' : '无'}`,
        `视角　${list.map((v) => v.label).join(' / ')}`,
      ],
      footer:
        kind === 'ai'
          ? `AI 成品图由 ${(aiMasked ? maskEditor?.name : editor?.name) ?? '图生图供应商'} ${
              aiMasked ? '按遮罩局部重绘（轮廓与贴花保留原像素，仅重画漆面）' : '整幅重绘'
            }：车身结构与贴花位置沿用 3D 设计稿，施工尺寸仍以「打印校验」的分块页为准。`
          : `同一份设计稿渲染，结构与贴花位置可直接对应 3D 工作台；毫米级施工尺寸以「打印校验」的分块页为准。`,
    });
    setSheet(url);
  };

  /** 逐机位出结构图 */
  const generate = async () => {
    if (!studio) {
      onError('3D 场景还没准备好');
      return;
    }
    if (!selected.length) {
      onError('至少选一个视角');
      return;
    }
    setBusy(true);
    try {
      const picked = PRESETS.filter((p) => selected.includes(p.key));
      const shots: ViewImage[] = [];
      for (const preset of picked) {
        const url = studio.captureView(preset);
        if (url) shots.push({ label: preset.label, url, preset: { yaw: preset.yaw, pitch: preset.pitch, distance: preset.distance } });
      }
      setStructural(shots);
      setAi([]);
      setView('structural');
      await buildSheet('structural', shots);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 结构图逐张上传后交给任务队列精修（长任务，可看进度/取消） */
  const runAi = async () => {
    if (!editor) {
      onError('还没有可用的图生图供应商，请先在设置里配置');
      return;
    }
    if (!structural.length) {
      onError('先生成结构效果图');
      return;
    }
    setAiBusy(true);
    setAiProgress('上传视角图…');
    try {
      const sources: Array<{ label: string; sourceUrl: string; maskUrl?: string }> = [];
      for (const shot of structural) {
        const safeLabel = shot.label.replace(/[\\/:*?"<>|\s]+/g, '-');
        const useMask = lockOutline && Boolean(maskEditor) && Boolean(shot.preset) && Boolean(studio);
        let maskUrl: string | undefined;
        let sourceData = shot.url;
        if (useMask && studio) {
          const masked = await buildMaskedSource(studio, shot);
          maskUrl = (await api.uploadMedia(await dataUrlToFile(masked.maskUrl, `mask-${safeLabel}.png`))).url;
          sourceData = masked.sourceUrl;
        }
        const sourceUrl = (await api.uploadMedia(await dataUrlToFile(sourceData, `view-${safeLabel}.png`))).url;
        sources.push({ label: shot.label, sourceUrl, maskUrl });
      }

      setAiMasked(lockOutline && Boolean(maskEditor));
      const target = aiMasked || !maskEditor ? editor : maskEditor;
      const { job } = await api.enqueueJob({
        type: 'ai-views',
        designId: design.id,
        params: {
          providerId: (lockOutline && maskEditor ? maskEditor : target).id,
          modelId: (lockOutline && maskEditor ? maskEditor : target).modelId,
          sources,
        },
      });
      setAiProgress(`已排队（${job.id.slice(0, 10)}）`);

      // 轮询到完成；队列里也可以取消
      const poll = window.setInterval(async () => {
        try {
          const current = await api.getJob(job.id);
          if (current.status === 'running') {
            setAiProgress(`${current.progress}% · ${current.message ?? ''}`);
            return;
          }
          window.clearInterval(poll);
          setAiBusy(false);
          setAiProgress('');
          if (current.status === 'done') {
            const data = current.result?.data as { assets?: Array<{ label: string; url: string }> } | undefined;
            const assets = data?.assets ?? [];
            setAi(assets);
            setView('ai');
            await buildSheet('ai', assets);
            onSaved();
          } else if (current.status === 'canceled') {
            onError('精修任务已取消');
          } else {
            onError(current.error ?? '精修失败');
          }
        } catch {
          window.clearInterval(poll);
          setAiBusy(false);
          setAiProgress('');
        }
      }, 1200);
    } catch (err) {
      setAiBusy(false);
      setAiProgress('');
      onError((err as Error).message);
    }
  };

  const switchView = async (next: 'structural' | 'ai') => {
    const list = next === 'ai' ? ai : structural;
    if (!list.length) return;
    setView(next);
    await buildSheet(next, list);
  };

  const saveAsMedia = async () => {
    if (!sheet) return;
    setSaving(true);
    try {
      const file = await dataUrlToFile(sheet, `效果图-${design.name}-第${versionSeq}版.png`);
      await api.uploadMedia(file);
      onSaved();
      onError('已存入素材中心');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** 用 blob 打开大图（dataURL 直接 window.open 会被部分浏览器拦） */
  const openLarge = async () => {
    if (!sheet) return;
    const blob = await (await fetch(sheet)).blob();
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const download = () => {
    if (!sheet) return;
    const link = document.createElement('a');
    link.href = sheet;
    link.download = `效果图-${design.name}-第${versionSeq}版.png`;
    link.click();
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(1180px, 96vw)' }}>
        <div className="modal-head">
          <h2>多视角效果图</h2>
          <span className="pill">{vehicle.name}</span>
          <span className="pill">第 {versionSeq} 版</span>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body" style={{ display: 'grid', gridTemplateColumns: '300px 1fr', gap: 18 }}>
          <div>
            <div className="section-title">视角</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
              {PRESETS.map((preset) => {
                const active = selected.includes(preset.key);
                return (
                  <button
                    key={preset.key}
                    className={active ? 'chip active' : 'chip'}
                    onClick={() => toggle(preset.key)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="section-title">设计依据</div>
            {design.referenceImageUrl ? (
              <img
                src={design.referenceImageUrl}
                alt="参考图"
                style={{ width: '100%', borderRadius: 10, border: '1px solid var(--line)' }}
              />
            ) : (
              <p className="hint" style={{ fontSize: 12 }}>
                本稿没有关联参考图，版面会留空位；照片建稿或素材中心可补。
              </p>
            )}

            <div className="section-title" style={{ marginTop: 16 }}>
              说明
            </div>
            <p className="hint" style={{ fontSize: 12, lineHeight: 1.7 }}>
              结构图是同一份设计稿的 3D 渲染，贴花位置与工作台一致。
              {editor
                ? `已检测到图生图供应商「${editor.name}」${
                    maskEditor ? `，以及局部重绘工作流「${maskEditor.name}」：勾选「锁定轮廓与贴花」时只重画漆面，车身轮廓与贴花保留原像素` : '，可把每个视角重绘成实拍质感'
                  }。`
                : '要出实拍质感成品图，需先在设置 → 媒体模型配置 image.edit 供应商。'}
            </p>
          </div>

          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
              <button className="primary-btn" onClick={generate} disabled={busy || aiBusy}>
                {busy ? '渲染中…' : sheet ? '重新生成' : '生成效果图'}
              </button>
              <button
                className="text-btn"
                onClick={runAi}
                disabled={!structural.length || aiBusy || !editor}
                title={editor ? '逐视角送图生图，回存素材' : '未配置图生图供应商'}
              >
                {aiBusy ? `AI 精修中 ${aiProgress}` : ai ? '重新精修' : '送 AI 精修'}
              </button>
              <div className="spacer" />
              {structural.length > 0 && (
                <>
                  <button
                    className={view === 'structural' ? 'chip active' : 'chip'}
                    onClick={() => switchView('structural')}
                  >
                    3D 结构
                  </button>
                  <button
                    className={view === 'ai' ? 'chip active' : 'chip'}
                    onClick={() => switchView('ai')}
                    disabled={!ai.length}
                  >
                    AI 成品{ai.length ? ` ${ai.length}` : ''}
                  </button>
                </>
              )}
              <label
                className="text-btn"
                style={{ cursor: maskEditor ? 'pointer' : 'not-allowed', opacity: maskEditor ? 1 : 0.45 }}
                title={
                  maskEditor
                    ? '按机位渲出剪影与贴花遮罩，只重画漆面，轮廓与贴花保留原像素'
                    : '未配置局部重绘工作流（含 SetLatentNoiseMask）'
                }
              >
                <input
                  type="checkbox"
                  checked={lockOutline && Boolean(maskEditor)}
                  disabled={!maskEditor}
                  onChange={(e) => setLockOutline(e.target.checked)}
                  style={{ marginRight: 5 }}
                />
                锁定轮廓与贴花
              </label>
              <button className="text-btn" onClick={openLarge} disabled={!sheet}>
                查看大图
              </button>
              <button className="text-btn" onClick={download} disabled={!sheet}>
                下载 PNG
              </button>
              <button className="text-btn" onClick={saveAsMedia} disabled={!sheet || saving}>
                {saving ? '保存中…' : '存为素材'}
              </button>
            </div>

            <div
              style={{
                border: '1px solid var(--line)',
                borderRadius: 12,
                background: '#0b0d11',
                minHeight: 320,
                display: 'grid',
                placeItems: 'center',
                padding: sheet ? 0 : 24,
                overflow: 'hidden',
              }}
            >
              {sheet ? (
                <img
                  src={sheet}
                  alt="效果图版面"
                  onClick={openLarge}
                  style={{ width: '100%', display: 'block', cursor: 'zoom-in' }}
                />
              ) : (
                <p className="hint" style={{ fontSize: 13, textAlign: 'center' }}>
                  选好视角后点「生成效果图」：
                  <br />
                  逐机位渲染 → 与参考图合成一张版面
                  <br />
                  再点「送 AI 精修」可把结构图重绘成实拍质感
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <span style={{ fontSize: 11, color: 'var(--text-3)', marginRight: 'auto' }}>
            视角只是相机切换，设计稿不会被改动；AI 精修产出的是展示图，不进施工版型
          </span>
          <button className="text-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
