import { useEffect, useMemo, useRef, useState } from 'react';
import {
  SURFACE_LABELS,
  getVehicle,
  type Decal,
  type DesignDoc,
  type SurfaceId,
} from '@tokusya/shared';

interface Props {
  design: DesignDoc;
  selectedDecal: string | null;
  onSelect: (id: string | null) => void;
  onPatch: (patch: Partial<DesignDoc>) => void;
  onClose: () => void;
  onError: (message: string) => void;
}

const SURFACES: SurfaceId[] = ['hood', 'roof', 'left', 'right', 'front', 'rear'];
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * 2D 三视图画布：把每个语义面摊平，按真实比例排版。
 * 与 3D 共用 surface + u/v + width/height + rotation，改哪边都同步。
 */
export function FlatCanvas({ design, selectedDecal, onSelect, onPatch, onClose, onError }: Props) {
  const [surface, setSurface] = useState<SurfaceId>(design.decals[0]?.surface ?? 'hood');
  const [showGrid, setShowGrid] = useState(true);
  const hostRef = useRef<HTMLDivElement>(null);
  const vehicle = getVehicle(design.vehicleId);
  const spec = vehicle.surfaces[surface];
  const widthMm = spec.extent[0] * 1000;
  const heightMm = spec.extent[1] * 1000;

  const decals = useMemo(
    () => design.decals.filter((d) => d.surface === surface),
    [design.decals, surface],
  );
  const anchors = useMemo(
    () => design.anchors.filter((a) => a.surface === surface),
    [design.anchors, surface],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDecal) {
        onPatch({ decals: design.decals.filter((d) => d.id !== selectedDecal) });
        onSelect(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onPatch, design.decals, selectedDecal, onSelect]);

  const updateDecal = (id: string, patch: Partial<Decal>) =>
    onPatch({ decals: design.decals.map((d) => (d.id === id ? { ...d, ...patch } : d)) });

  const startDrag = (event: React.PointerEvent, decal: Decal) => {
    event.stopPropagation();
    onSelect(decal.id);
    const host = hostRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startU = decal.u;
    const startV = decal.v;

    const move = (ev: PointerEvent) => {
      const du = (ev.clientX - startX) / rect.width;
      const dv = -(ev.clientY - startY) / rect.height;
      updateDecal(decal.id, { u: clamp(startU + du, -0.6, 0.6), v: clamp(startV + dv, -0.6, 0.6) });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (event: React.PointerEvent, decal: Decal) => {
    event.stopPropagation();
    onSelect(decal.id);
    const host = hostRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const startX = event.clientX;
    const startW = decal.width;

    const move = (ev: PointerEvent) => {
      const delta = ((ev.clientX - startX) / rect.width) * 2;
      const next = clamp(startW + delta, 0.05, 1.4);
      updateDecal(decal.id, { width: next, height: next });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const wrapStyle =
    design.wrap.enabled && design.wrap.url
      ? {
          backgroundImage: `url(${design.wrap.url})`,
          backgroundSize: `${((design.wrap.scale * 1000) / widthMm) * 100}% auto`,
          backgroundRepeat: 'repeat',
          opacity: design.wrap.opacity,
        }
      : undefined;

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(1240px, 96vw)' }}>
        <div className="modal-head">
          <h2>2D 三视图画布</h2>
          <span className="pill">
            {vehicle.name} · 1 格 = 100mm
          </span>
          <div className="spacer" />
          <label className="text-btn" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} style={{ marginRight: 5 }} />
            网格
          </label>
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="flat-tabs">
          {SURFACES.map((s) => {
            const count = design.decals.filter((d) => d.surface === s).length;
            return (
              <button key={s} className={surface === s ? 'active' : ''} onClick={() => setSurface(s)}>
                {SURFACE_LABELS[s]}
                {count > 0 && <span className="flat-count">{count}</span>}
              </button>
            );
          })}
          <div className="spacer" />
          <span className="flat-size">
            {widthMm.toFixed(0)} × {heightMm.toFixed(0)} mm
          </span>
        </div>

        <div className="modal-body">
          <div className="flat-wrap">
            <div
              className="flat-canvas"
              ref={hostRef}
              style={{
                aspectRatio: `${widthMm} / ${heightMm}`,
                width: `min(100%, calc(62vh * ${(widthMm / heightMm).toFixed(4)}))`,
                margin: '0 auto',
                background: design.paint.color,
              }}
              onClick={() => onSelect(null)}
            >
              {wrapStyle && <div className="flat-wrap-pattern" style={wrapStyle} />}
              {showGrid && <div className="flat-grid" />}

              {anchors.map((anchor) => (
                <div
                  key={anchor.id}
                  className="flat-anchor"
                  style={{
                    left: `${(anchor.u + 0.5) * 100}%`,
                    top: `${(0.5 - anchor.v) * 100}%`,
                  }}
                >
                  <span>{anchor.label}</span>
                  <small>
                    {(anchor.u * widthMm).toFixed(0)}, {(anchor.v * heightMm).toFixed(0)}
                  </small>
                </div>
              ))}

              {decals.map((decal) => (
                <div
                  key={decal.id}
                  className={`flat-decal ${selectedDecal === decal.id ? 'active' : ''}`}
                  style={{
                    left: `${(decal.u + 0.5) * 100}%`,
                    top: `${(0.5 - decal.v) * 100}%`,
                    width: `${decal.width * 100}%`,
                    height: `${decal.height * 100}%`,
                    transform: `translate(-50%, -50%) rotate(${-decal.rotation}deg)`,
                    opacity: decal.opacity,
                  }}
                  onPointerDown={(e) => startDrag(e, decal)}
                  onWheel={(e) => {
                    e.preventDefault();
                    const next = clamp(decal.width * (e.deltaY > 0 ? 0.94 : 1.06), 0.05, 1.4);
                    updateDecal(decal.id, { width: next, height: next });
                  }}
                >
                  <img src={decal.url} alt={decal.name} draggable={false} />
                  {selectedDecal === decal.id && (
                    <>
                      <span className="flat-size-tag">
                        {Math.round(decal.width * widthMm)} × {Math.round(decal.height * heightMm)} mm
                      </span>
                      <span className="flat-handle" onPointerDown={(e) => startResize(e, decal)} />
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flat-hint">
            拖动移动 · 滚轮缩放 · 右下角手柄等比缩放 · Delete 删除 · 所有改动与 3D 实时同步
          </div>
        </div>

        <div className="modal-foot">
          <span style={{ fontSize: 11, color: 'var(--text-3)', marginRight: 'auto' }}>
            当前面：{SURFACE_LABELS[surface]} · {decals.length} 张贴花 · {anchors.length} 个锚点
          </span>
          <button className="primary-btn" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}