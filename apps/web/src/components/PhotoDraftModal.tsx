import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationSummary, DesignDoc, MediaAsset, VehicleSpec } from '@tokusya/shared';
import { api } from '../api';

type Pt = [number, number];

const CORNER_LABELS = ['左上', '右上', '右下', '左下'];

interface Props {
  vehicles: VehicleSpec[];
  media: MediaAsset[];
  defaultVehicleId: string;
  onRefreshMedia: () => Promise<void> | void;
  onClose: () => void;
  onCreated: (design: DesignDoc, conversation: ConversationSummary) => void;
  onError: (message: string) => void;
}

export function PhotoDraftModal({ vehicles, media, defaultVehicleId, onRefreshMedia, onClose, onCreated, onError }: Props) {
  const withPanels = useMemo(() => vehicles.filter((v) => (v.panels ?? []).length > 0), [vehicles]);
  const [vehicleId, setVehicleId] = useState(
    withPanels.find((v) => v.id === defaultVehicleId)?.id ?? withPanels[0]?.id ?? '',
  );
  const vehicle = withPanels.find((v) => v.id === vehicleId) ?? withPanels[0];
  const [panelId, setPanelId] = useState(vehicle?.panels?.[0]?.id ?? '');
  const panel = (vehicle?.panels ?? []).find((p) => p.id === panelId) ?? vehicle?.panels?.[0];

  const photos = useMemo(() => media.filter((m) => m.source === 'upload'), [media]);
  const patterns = useMemo(() => media.filter((m) => m.source === 'builtin'), [media]);
  const [photoId, setPhotoId] = useState(photos[0]?.id ?? '');
  const photo = photos.find((m) => m.id === photoId);
  const [patternId, setPatternId] = useState(patterns[0]?.id ?? '');
  const pattern = patterns.find((m) => m.id === patternId);

  const [corners, setCorners] = useState<Pt[]>([]);
  const [point, setPoint] = useState<Pt | null>(null);
  const [size, setSize] = useState({ widthMm: 0, heightMm: 0 });
  const [decalWidthMm, setDecalWidthMm] = useState(0);
  const [mapping, setMapping] = useState<Awaited<ReturnType<typeof api.photoMap>>['mapping'] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState<'' | 'upload' | 'map' | 'create'>('');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const imgWrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!panel) return;
    const s = panel.sizeMm ?? {
      widthMm: Math.round((panel.uRange[1] - panel.uRange[0]) * 2600),
      heightMm: Math.round((panel.vRange[1] - panel.vRange[0]) * 800),
    };
    setSize(s);
    setDecalWidthMm(Math.round(s.widthMm * 0.4));
  }, [panelId, panel]);

  useEffect(() => {
    setCorners([]);
    setPoint(null);
    setMapping(null);
  }, [photoId, panelId]);

  useEffect(() => {
    if (corners.length !== 4 || !panel || !vehicle) return;
    let cancelled = false;
    setBusy('map');
    void api
      .photoMap({
        vehicleId: vehicle.id,
        panelId: panel.id,
        corners,
        point: point ?? undefined,
        sizeMm: size,
        imageAspect: photo && photo.height ? photo.width / photo.height : 1,
      })
      .then((res) => {
        if (cancelled) return;
        setMapping(res.mapping);
        setNotes([]);
      })
      .catch((err) => {
        if (!cancelled) onError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setBusy('');
      });
    return () => {
      cancelled = true;
    };
  }, [corners, point, panel, vehicle, size, photo, onError]);

  const clickCanvas = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = imgWrap.current?.getBoundingClientRect();
    if (!box || !photo) return;
    const p: Pt = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    if (p[0] < 0 || p[1] < 0 || p[0] > 1 || p[1] > 1) return;
    if (corners.length < 4) {
      setCorners([...corners, p]);
      return;
    }
    setPoint(p);
  };

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const asset = await api.uploadMedia(file);
      await onRefreshMedia();
      setPhotoId(asset.id);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const create = async () => {
    if (!photo || !pattern || !vehicle || !panel || corners.length !== 4) return;
    setBusy('create');
    try {
      const res = await api.photoDraft({
        vehicleId: vehicle.id,
        panelId: panel.id,
        mediaId: photo.id,
        patternId: pattern.id,
        corners,
        point: point ?? undefined,
        sizeMm: size,
        decalWidthMm,
      });
      setNotes(res.notes);
      onCreated(res.design, res.conversation);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const ready = Boolean(photo && pattern && panel && corners.length === 4 && decalWidthMm > 0);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal photo-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>照片建稿</h2>
          <span className="calib-hint">点出板件四角 → 定毫米基准 → 选图案落位</span>
          <button className="ghost-btn" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="modal-body photo-body">
          <div className="photo-stage">
            {photo ? (
              <div className="photo-canvas" ref={imgWrap} onClick={clickCanvas}>
                <img src={photo.url} alt={photo.name} draggable={false} />
                <svg className="photo-overlay" viewBox="0 0 1 1" preserveAspectRatio="none">
                  {corners.length > 1 && (
                    <polygon
                      points={corners.map((p) => p.join(',')).join(' ')}
                      fill="rgba(255,79,163,0.12)"
                      stroke="var(--accent)"
                      strokeWidth={0.003}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  {corners.map((p, i) => (
                    <g key={i}>
                      <circle cx={p[0]} cy={p[1]} r={0.012} fill="var(--accent)" />
                      <text
                        x={p[0] + 0.016}
                        y={p[1] + 0.008}
                        fontSize={0.026}
                        fill="#fff"
                        stroke="#0b0d10"
                        strokeWidth={0.006}
                        paintOrder="stroke"
                      >
                        {i + 1}
                        {CORNER_LABELS[i]}
                      </text>
                    </g>
                  ))}
                  {point && (
                    <g>
                      <circle cx={point[0]} cy={point[1]} r={0.014} fill="none" stroke="#8be9fd" strokeWidth={0.004} vectorEffect="non-scaling-stroke" />
                      <line x1={point[0] - 0.03} y1={point[1]} x2={point[0] + 0.03} y2={point[1]} stroke="#8be9fd" strokeWidth={0.003} vectorEffect="non-scaling-stroke" />
                      <line x1={point[0]} y1={point[1] - 0.03} x2={point[0]} y2={point[1] + 0.03} stroke="#8be9fd" strokeWidth={0.003} vectorEffect="non-scaling-stroke" />
                    </g>
                  )}
                </svg>
              </div>
            ) : (
              <div className="photo-empty">
                <b>先传一张实车侧照</b>
                <span>正对着一块板件拍，四个角都能看清效果最好</span>
              </div>
            )}
            <div className="photo-tools">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void upload(file);
                  e.target.value = '';
                }}
              />
              <button className="ghost-btn" onClick={() => fileRef.current?.click()} disabled={uploading}>
                {uploading ? '上传中…' : '↑ 上传照片'}
              </button>
              {photos.length > 0 && (
                <select value={photoId} onChange={(e) => setPhotoId(e.target.value)}>
                  {photos.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              <button className="ghost-btn" onClick={() => setCorners([])} disabled={corners.length === 0}>
                重标四角
              </button>
            </div>
          </div>

          <div className="photo-panel">
            <div className="field">
              <label>车型</label>
              <select
                value={vehicleId}
                onChange={(e) => {
                  setVehicleId(e.target.value);
                  const next = withPanels.find((v) => v.id === e.target.value);
                  setPanelId(next?.panels?.[0]?.id ?? '');
                }}
              >
                {withPanels.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>板件</label>
              <select value={panelId} onChange={(e) => setPanelId(e.target.value)}>
                {(vehicle?.panels ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>
                板件实测（毫米）
                <span>决定照片的毫米比例</span>
              </label>
              <div className="photo-size">
                <input
                  type="number"
                  value={size.widthMm || ''}
                  onChange={(e) => setSize({ ...size, widthMm: Number(e.target.value) })}
                />
                ×
                <input
                  type="number"
                  value={size.heightMm || ''}
                  onChange={(e) => setSize({ ...size, heightMm: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="field">
              <label>图案</label>
              <select value={patternId} onChange={(e) => setPatternId(e.target.value)}>
                {patterns.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>
                图案宽度 <span>{decalWidthMm} mm</span>
              </label>
              <input
                type="range"
                min={Math.round(size.widthMm * 0.1)}
                max={Math.round(size.widthMm * 0.95)}
                step={10}
                value={decalWidthMm}
                onChange={(e) => setDecalWidthMm(Number(e.target.value))}
              />
            </div>

            <div className="photo-status">
              {corners.length < 4 ? (
                <span>
                  已点 {corners.length}/4，下一个：<b>{CORNER_LABELS[corners.length]}</b>（照片里板件的角）
                </span>
              ) : mapping ? (
                <span>
                  落点 u {mapping.u.toFixed(2)} / v {mapping.v.toFixed(2)} · 约{' '}
                  {photo && photo.width ? (mapping.mmPerUnitX / photo.width).toFixed(2) : '—'} mm/px
                  {mapping.inside ? '' : ' · 落在板件外'}
                </span>
              ) : (
                <span>{busy === 'map' ? '换算中…' : '四角已就位，点照片选择落点（默认板件中心）'}</span>
              )}
            </div>
            {notes.length > 0 && (
              <div className="photo-notes">
                {notes.map((n) => (
                  <div key={n}>· {n}</div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="modal-foot">
          <span className="calib-hint">照片标定只用于构图，施工尺寸需试贴确认</span>
          <button className="primary-btn" onClick={create} disabled={!ready || busy !== ''}>
            {busy === 'create' ? '建稿中…' : '生成设计稿'}
          </button>
        </div>
      </div>
    </div>
  );
}