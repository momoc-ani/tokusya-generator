import { useEffect, useMemo, useState } from 'react';
import type { DesignDoc, VehicleSpec } from '@tokusya/shared';
import { SURFACE_LABELS } from '@tokusya/shared';
import type { CarStudio } from '../studio/CarStudio';
import { api } from '../api';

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

/** 把多视角渲染 + 参考图排成一张效果图版面（离屏 canvas 绘制） */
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
  const refH = 520;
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

  // 背景
  ctx.fillStyle = '#0d0f13';
  ctx.fillRect(0, 0, W, H);

  // 头部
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

  // 左栏：参考图
  let y = HEAD;
  ctx.fillStyle = '#7f8896';
  ctx.font = font(22);
  ctx.fillText('设计依据 · 参考图', M, y + 24);
  const refBoxY = y + 40;
  ctx.fillStyle = '#161a20';
  ctx.fillRect(M, refBoxY, LEFT_W, refH);
  if (input.reference) {
    const img = await loadImage(input.reference);
    if (img) {
      const ratio = Math.min(LEFT_W / img.width, refH / img.height);
      const dw = img.width * ratio;
      const dh = img.height * ratio;
      ctx.drawImage(img, M + (LEFT_W - dw) / 2, refBoxY + (refH - dh) / 2, dw, dh);
    }
  } else {
    ctx.fillStyle = '#5a626f';
    ctx.font = font(20);
    ctx.fillText('（本稿未关联参考图）', M + 24, refBoxY + 48);
  }

  // 左栏：清单
  ctx.fillStyle = '#cfd6e2';
  ctx.font = font(21);
  input.meta.forEach((line, i) => {
    ctx.fillText(line, M, refBoxY + refH + 52 + i * 30);
  });

  // 右栏：视角网格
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

  // 页脚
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
  const [views, setViews] = useState<ViewImage[]>([]);
  const [sheet, setSheet] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 是否已配置能图生图的供应商（决定“能否送 AI 精修”的提示） */
  const [hasEditProvider, setHasEditProvider] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [providers, impls] = await Promise.all([api.providers(), api.providerImplementations()]);
        const runtimes = new Set(providers.filter((p) => p.enabled).map((p) => p.runtime));
        const capable = impls.some((impl) => runtimes.has(impl.id) && impl.capabilities.includes('image.edit'));
        if (!cancelled) setHasEditProvider(capable);
      } catch {
        if (!cancelled) setHasEditProvider(false);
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

  /** 逐机位出图并排版；参考图一起贴进版面 */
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
        if (url) shots.push({ label: preset.label, url });
      }
      setViews(shots);
      const loaded = await Promise.all(shots.map((shot) => loadImage(shot.url)));
      const url = await composeSheet({
        views: shots.map((shot, i) => ({ label: shot.label, img: loaded[i] })),
        reference: design.referenceImageUrl,
        title: `${vehicle.name} · ${design.name}`,
        subtitle: `效果图 · 第 ${versionSeq} 版 · ${new Date().toLocaleString('zh-CN')}`,
        meta: [
          `车型　${vehicle.name}`,
          `尺寸　${vehicle.dimensions ? `${Math.round(vehicle.dimensions.length * 1000)} × ${Math.round(vehicle.dimensions.width * 1000)} × ${Math.round(vehicle.dimensions.height * 1000)} mm` : '—'}`,
          `贴花　${decalCount} 张${surfaces.length ? `（${surfaces.map((s) => SURFACE_LABELS[s]).join('、')}）` : ''}`,
          `包覆　${design.wrap?.enabled ? '整版包覆' : '无'}`,
          `视角　${shots.map((s) => s.label).join(' / ')}`,
        ],
        footer: `同一份设计稿渲染，结构与贴花位置可直接对应 3D 工作台；毫米级施工尺寸以「打印校验」的分块页为准。`,
      });
      setSheet(url);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 把版面存进素材库，后续对话/打印都能引用 */
  const saveAsMedia = async () => {
    if (!sheet) return;
    setSaving(true);
    try {
      const blob = await (await fetch(sheet)).blob();
      const file = new File([blob], `效果图-${design.name}-第${versionSeq}版.png`, { type: 'image/png' });
      await api.uploadMedia(file);
      onSaved();
      onError('已存入素材中心');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** 下载到本地（受控环境可能拦截，另有存素材） */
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
              这是同一份设计稿的 3D 渲染，结构与贴花位置和 3D 工作台一致；施工尺寸仍以打印校验的 1:1 分块页为准。
              {hasEditProvider
                ? '已检测到图片编辑供应商，可把单张视角送 AI 精修（在素材中心里操作）。'
                : '要出“照片级”成品图，需先在设置 → 媒体模型配置 image.edit 供应商（如 ComfyUI 图生图工作流），当前只输出 3D 结构效果图。'}
            </p>
          </div>

          <div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
              <button className="primary-btn" onClick={generate} disabled={busy}>
                {busy ? '渲染中…' : sheet ? '重新生成' : '生成效果图'}
              </button>
              <button className="text-btn" onClick={download} disabled={!sheet}>
                下载 PNG
              </button>
              <button className="text-btn" onClick={saveAsMedia} disabled={!sheet || saving}>
                {saving ? '保存中…' : '存为素材'}
              </button>
              <div className="spacer" />
              <span className="hint" style={{ fontSize: 11 }}>
                {sheet ? `${views.length} 个视角 · 含参考图版面` : '未生成'}
              </span>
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
                <img src={sheet} alt="效果图版面" style={{ width: '100%', display: 'block' }} />
              ) : (
                <p className="hint" style={{ fontSize: 13, textAlign: 'center' }}>
                  选好视角后点「生成效果图」：
                  <br />
                  逐机位渲染 → 与参考图合成一张版面 → 可存素材或下载
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <span style={{ fontSize: 11, color: 'var(--text-3)', marginRight: 'auto' }}>
            视角只是相机切换，设计稿不会被改动
          </span>
          <button className="text-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
