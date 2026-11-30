import { useRef, useState } from 'react';
import { api } from '../api';
import { SURFACE_LABELS, type MediaAsset, type Provider, type SurfaceId } from '@tokusya/shared';

interface Props {
  media: MediaAsset[];
  providers: Provider[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onApply: (asset: MediaAsset, surface: SurfaceId, full?: boolean) => void;
  onError: (message: string) => void;
}

const SURFACES: SurfaceId[] = ['hood', 'roof', 'left', 'right', 'front', 'rear'];

export function MediaModal({ media, providers, onClose, onRefresh, onApply, onError }: Props) {
  const [surface, setSurface] = useState<SurfaceId>('hood');
  const [fullBleed, setFullBleed] = useState(true);
  const [url, setUrl] = useState('');
  const [prompt, setPrompt] = useState('');
  const [providerId, setProviderId] = useState(
    providers.find((p) => p.models.some((m) => m.kind === 'image.generate'))?.id ?? '',
  );
  const [generating, setGenerating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    setUploading(true);
    try {
      await api.uploadMedia(file);
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const generate = async () => {
    if (!prompt.trim()) return;
    setGenerating(true);
    try {
      await api.generateMedia({ providerId: providerId || undefined, prompt });
      setPrompt('');
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>素材中心</h2>
          <span className="pill">{media.length} 个素材</span>
          <div className="spacer" />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--text-3)' }}>贴到</span>
            <select value={surface} onChange={(e) => setSurface(e.target.value as SurfaceId)}>
              {SURFACES.map((s) => (
                <option key={s} value={s}>
                  {SURFACE_LABELS[s]}
                </option>
              ))}
            </select>
            <label className="text-btn" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={fullBleed}
                onChange={(e) => setFullBleed(e.target.checked)}
                style={{ marginRight: 4 }}
              />
              满幅
            </label>
          </div>
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="media-actions">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
                e.target.value = '';
              }}
            />
            <button className="ghost-btn" onClick={() => fileRef.current?.click()} disabled={uploading}>
              {uploading ? '上传中…' : '↑ 上传图片'}
            </button>
            <input
              placeholder="粘贴图片 URL 导入"
              value={url}
              style={{ flex: 1, minWidth: 220 }}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key !== 'Enter' || !url.trim()) return;
                try {
                  await api.importMedia(url.trim());
                  setUrl('');
                  await onRefresh();
                } catch (err) {
                  onError((err as Error).message);
                }
              }}
            />
            <button
              className="ghost-btn"
              onClick={async () => {
                if (!url.trim()) return;
                try {
                  await api.importMedia(url.trim());
                  setUrl('');
                  await onRefresh();
                } catch (err) {
                  onError((err as Error).message);
                }
              }}
            >
              导入
            </button>
          </div>

          <div
            className="drop-zone"
            style={{ marginBottom: 14 }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) void upload(file);
            }}
          >
            拖拽图片到这里，或点击「上传图片」。透明底 PNG / SVG 效果最好。
          </div>

          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            <select value={providerId} onChange={(e) => setProviderId(e.target.value)} style={{ minWidth: 190 }}>
              <option value="">选择图片供应商</option>
              {providers
                .filter((p) => p.enabled && p.models.some((m) => m.kind === 'image.generate'))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.kindLabel}
                  </option>
                ))}
            </select>
            <input
              placeholder="用本地 ComfyUI 生成图案，例如：赛博朋克霓虹星星，透明背景"
              value={prompt}
              style={{ flex: 1 }}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void generate();
              }}
            />
            <button className="primary-btn" onClick={() => void generate()} disabled={generating || !prompt.trim()}>
              {generating ? <span className="spin" /> : '生成'}
            </button>
          </div>

          <div className="media-grid">
            {media.map((asset) => (
              <div key={asset.id} className="media-card" onClick={() => onApply(asset, surface, fullBleed)}>
                <img src={asset.url} alt={asset.name} loading="lazy" />
                <div className="media-meta">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {asset.name}
                  </span>
                  <span style={{ color: 'var(--text-3)' }}>{asset.source === 'builtin' ? '内置' : asset.source}</span>
                </div>
              </div>
            ))}
            {media.length === 0 && <div className="empty">素材库为空</div>}
          </div>
        </div>
      </div>
    </div>
  );
}