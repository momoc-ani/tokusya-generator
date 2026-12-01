import { useEffect, useMemo, useRef, useState } from 'react';
import {
  SURFACE_LABELS,
  defaultAnchorsForSurface,
  getVehicle,
  listVehiclePanels,
  type Anchor,
  type CutPath,
  type Decal,
  type DesignDoc,
  type PaintLayer,
  type Stroke,
  type SurfaceId,
  type VehicleSpec,
} from '@tokusya/shared';

interface Props {
  design: DesignDoc;
  vehicle: VehicleSpec;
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
export function FlatCanvas({ design, vehicle, selectedDecal, onSelect, onPatch, onClose, onError }: Props) {
  const [surface, setSurface] = useState<SurfaceId>(design.decals[0]?.surface ?? 'hood');
  const [showGrid, setShowGrid] = useState(true);
  const [mode, setMode] = useState<'select' | 'brush' | 'eraser' | 'cut'>('select');
  const [cutDraft, setCutDraft] = useState<Array<[number, number]> | null>(null);
  const cutDraftRef = useRef<Array<[number, number]> | null>(null);
  const [color, setColor] = useState('#ff4fa3');
  const [brushSize, setBrushSize] = useState(0.02);
  const [brushOpacity, setBrushOpacity] = useState(1);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<Array<[number, number]> | null>(null);
  const [redoStack, setRedoStack] = useState<Stroke[]>([]);
  const hostRef = useRef<HTMLDivElement>(null);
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

  const paintLayers = design.paintLayers ?? [];
  const cutPaths = (design.cutPaths ?? []).filter((c) => c.surface === surface);
  const panels = listVehiclePanels(vehicle).filter((panel) => panel.surface === surface);
  const layer: PaintLayer | undefined = paintLayers.find((l) => l.surface === surface);
  const strokes = layer?.strokes ?? [];

  /** 把已提交的笔画重绘到覆盖层 */
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;
    const rect = host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const paintStroke = (stroke: Stroke) => {
      if (stroke.points.length < 1) return;
      ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
      ctx.strokeStyle = stroke.color;
      ctx.globalAlpha = stroke.opacity;
      ctx.lineWidth = Math.max(1, stroke.width * w);
      ctx.beginPath();
      stroke.points.forEach(([px, py], index) => {
        const x = px * w;
        const y = py * h;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      if (stroke.points.length === 1) {
        const [px, py] = stroke.points[0];
        ctx.lineTo(px * w + 0.01, py * h);
      }
      ctx.stroke();
    };

    strokes.forEach(paintStroke);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }, [strokes, surface, widthMm, heightMm]);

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

  const normPoint = (event: React.PointerEvent): [number, number] => {
    const rect = hostRef.current?.getBoundingClientRect();
    if (!rect) return [0, 0];
    return [
      clamp((event.clientX - rect.left) / rect.width, 0, 1),
      clamp((event.clientY - rect.top) / rect.height, 0, 1),
    ];
  };

  const paintSegment = (from: [number, number], to: [number, number]) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = mode === 'eraser' ? 'destination-out' : 'source-over';
    ctx.globalAlpha = brushOpacity;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, brushSize * w);
    ctx.beginPath();
    ctx.moveTo(from[0] * w, from[1] * h);
    ctx.lineTo(to[0] * w + 0.01, to[1] * h);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };

  const startAnchorDrag = (event: React.PointerEvent, anchor: Anchor) => {
    if (mode !== 'select') return;
    event.stopPropagation();
    const rect = hostRef.current?.getBoundingClientRect();
    if (!rect) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const u0 = anchor.u;
    const v0 = anchor.v;
    const move = (ev: PointerEvent) => {
      const du = (ev.clientX - startX) / rect.width;
      const dv = -(ev.clientY - startY) / rect.height;
      onPatch({
        anchors: (design.anchors ?? []).map((a) =>
          a.id === anchor.id ? { ...a, u: clamp(u0 + du, -0.6, 0.6), v: clamp(v0 + dv, -0.6, 0.6) } : a,
        ),
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const addAnchor = () => {
    const used = new Set(anchors.map((a) => a.label));
    const label = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].find((l) => !used.has(l)) ?? `P${anchors.length + 1}`;
    onPatch({
      anchors: [
        ...(design.anchors ?? []),
        { id: `anc_${Math.random().toString(36).slice(2, 10)}`, surface, label, u: 0, v: 0 },
      ],
    });
  };

  const resetAnchors = () => {
    onPatch({
      anchors: [...(design.anchors ?? []).filter((a) => a.surface !== surface), ...defaultAnchorsForSurface(surface)],
    });
  };

  const startPaint = (event: React.PointerEvent) => {
    if (mode === 'select') return;
    if (mode === 'cut') {
      event.stopPropagation();
      try {
        (event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId);
      } catch {
        /* 合成事件忽略 */
      }
      const point = normPoint(event);
      cutDraftRef.current = [point];
      setCutDraft([point]);
      return;
    }
    event.stopPropagation();
    try {
      (event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId);
    } catch {
      /* 合成事件没有真实 pointer，忽略 */
    }
    const point = normPoint(event);
    drawing.current = [point];
    paintSegment(point, point);
  };

  const movePaint = (event: React.PointerEvent) => {
    if (mode === 'cut') {
      const draft = cutDraftRef.current;
      if (!draft) return;
      const next: Array<[number, number]> = [...draft, normPoint(event)];
      cutDraftRef.current = next;
      setCutDraft(next);
      return;
    }
    const points = drawing.current;
    if (!points) return;
    const point = normPoint(event);
    const prev = points[points.length - 1];
    points.push(point);
    paintSegment(prev, point);
  };

  const endPaint = () => {
    if (mode === 'cut') {
      const draft = cutDraftRef.current;
      cutDraftRef.current = null;
      setCutDraft(null);
      if (!draft || draft.length < 2) return;
      const path: CutPath = {
        id: `cut_${Math.random().toString(36).slice(2, 10)}`,
        surface,
        label: '',
        closed: false,
        points: draft,
        color: '#e5322d',
      };
      onPatch({ cutPaths: [...(design.cutPaths ?? []), path] });
      return;
    }
    const points = drawing.current;
    drawing.current = null;
    if (!points || !points.length) return;
    const stroke: Stroke = {
      id: `str_${Math.random().toString(36).slice(2, 10)}`,
      tool: mode === 'eraser' ? 'eraser' : 'brush',
      color,
      width: brushSize,
      opacity: brushOpacity,
      points,
    };
    const existing = paintLayers.find((l) => l.surface === surface);
    const nextLayer: PaintLayer = existing
      ? { ...existing, strokes: [...existing.strokes, stroke] }
      : {
          id: `lyr_${Math.random().toString(36).slice(2, 10)}`,
          surface,
          visible: true,
          opacity: 1,
          strokes: [stroke],
        };
    onPatch({ paintLayers: [...paintLayers.filter((l) => l.surface !== surface), nextLayer] });
    setRedoStack([]);
  };

  const undoStroke = () => {
    if (!layer || !layer.strokes.length) return;
    const removed = layer.strokes[layer.strokes.length - 1];
    onPatch({
      paintLayers: paintLayers.map((l) =>
        l.surface === surface ? { ...l, strokes: l.strokes.slice(0, -1) } : l,
      ),
    });
    setRedoStack((stack) => [...stack, removed]);
  };

  const redoStroke = () => {
    if (!redoStack.length) return;
    const stroke = redoStack[redoStack.length - 1];
    setRedoStack((stack) => stack.slice(0, -1));
    const existing = paintLayers.find((l) => l.surface === surface);
    const nextLayer: PaintLayer = existing
      ? { ...existing, strokes: [...existing.strokes, stroke] }
      : {
          id: `lyr_${Math.random().toString(36).slice(2, 10)}`,
          surface,
          visible: true,
          opacity: 1,
          strokes: [stroke],
        };
    onPatch({ paintLayers: [...paintLayers.filter((l) => l.surface !== surface), nextLayer] });
  };

  const clearStrokes = () => {
    onPatch({ paintLayers: paintLayers.filter((l) => l.surface !== surface) });
    setRedoStack([]);
  };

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

        <div className="flat-tools">
          <button className={mode === 'select' ? 'active' : ''} onClick={() => setMode('select')}>
            选择
          </button>
          <button className={mode === 'brush' ? 'active' : ''} onClick={() => setMode('brush')}>
            ✎ 画笔
          </button>
          <button className={mode === 'eraser' ? 'active' : ''} onClick={() => setMode('eraser')}>
            ⌫ 橡皮
          </button>
          <button className={mode === 'cut' ? 'active' : ''} onClick={() => setMode('cut')}>
            ✂ 刀线
          </button>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} title="颜色" />
          <label>
            粗细
            <input
              type="range"
              min={0.004}
              max={0.08}
              step={0.002}
              value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
            />
            <span className="mono">{(brushSize * widthMm).toFixed(0)}mm</span>
          </label>
          <label>
            透明度
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={brushOpacity}
              onChange={(e) => setBrushOpacity(Number(e.target.value))}
            />
          </label>
          <div className="spacer" />
          <button onClick={undoStroke} disabled={!strokes.length}>
            撤销
          </button>
          <button onClick={redoStroke} disabled={!redoStack.length}>
            重做
          </button>
          <button onClick={clearStrokes} disabled={!strokes.length}>
            清空
          </button>
          <button onClick={addAnchor} disabled={mode !== 'select'}>
            ＋锚点
          </button>
          <button onClick={resetAnchors} disabled={mode !== 'select'}>
            四角默认
          </button>
          <button
            onClick={() => {
              const remaining = (design.cutPaths ?? []).filter((c) => c.surface !== surface);
              const last = cutPaths[cutPaths.length - 1];
              if (!last) return;
              onPatch({ cutPaths: [...remaining, ...cutPaths.filter((c) => c.id !== last.id)] });
            }}
            disabled={!cutPaths.length}
          >
            撤销刀线
          </button>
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

              {mode === 'select' &&
                panels.map((panel) => {
                  const [u0, u1] = panel.uRange;
                  const [v0, v1] = panel.vRange;
                  return (
                    <div
                      key={panel.id}
                      className="flat-panel"
                      style={{
                        left: `${Math.min(u0, u1) * 100}%`,
                        top: `${Math.min(v0, v1) * 100}%`,
                        width: `${Math.abs(u1 - u0) * 100}%`,
                        height: `${Math.abs(v1 - v0) * 100}%`,
                      }}
                    >
                      <span>
                        {panel.name}
                        {panel.sizeMm ? ` · ${panel.sizeMm.widthMm}×${panel.sizeMm.heightMm}mm` : ''}
                      </span>
                      {panel.referencePoints.map((point) => (
                        <i
                          key={point.label}
                          style={{ left: `${point.u * 100}%`, top: `${point.v * 100}%` }}
                          title={point.label}
                        />
                      ))}
                    </div>
                  );
                })}

              {anchors.map((anchor) => (
                <div
                  key={anchor.id}
                  className={`flat-anchor ${mode === 'select' ? 'draggable' : ''}`}
                  style={{
                    left: `${(anchor.u + 0.5) * 100}%`,
                    top: `${(0.5 - anchor.v) * 100}%`,
                    pointerEvents: mode === 'select' ? 'auto' : 'none',
                  }}
                  onPointerDown={(e) => startAnchorDrag(e, anchor)}
                  title={`${anchor.label}：拖动可调，坐标即打印基准`}
                >
                  <span>{anchor.label}</span>
                  <small>
                    {(anchor.u * widthMm).toFixed(0)}, {(anchor.v * heightMm).toFixed(0)}
                  </small>
                  {mode === 'select' && (
                    <button
                      className="flat-anchor-del"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPatch({ anchors: (design.anchors ?? []).filter((a) => a.id !== anchor.id) });
                      }}
                      title="删除该锚点"
                    >
                      ×
                    </button>
                  )}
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
                    pointerEvents: mode === 'select' ? 'auto' : 'none',
                  }}
                  onPointerDown={(e) => {
                    if (mode !== 'select') return;
                    startDrag(e, decal);
                  }}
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
              <svg className="flat-cut-layer" viewBox={`0 0 ${widthMm} ${heightMm}`} preserveAspectRatio="none">
                {cutPaths.map((path) => (
                  <polyline
                    key={path.id}
                    points={path.points.map(([x, y]) => `${(x * widthMm).toFixed(1)},${(y * heightMm).toFixed(1)}`).join(' ')}
                    fill="none"
                    stroke={path.color}
                    strokeWidth={2}
                    strokeDasharray="8 6"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {cutDraft && cutDraft.length > 1 && (
                  <polyline
                    points={cutDraft.map(([x, y]) => `${(x * widthMm).toFixed(1)},${(y * heightMm).toFixed(1)}`).join(' ')}
                    fill="none"
                    stroke="#e5322d"
                    strokeWidth={2}
                    strokeDasharray="8 6"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>

              <canvas
                ref={canvasRef}
                className="flat-paint"
                style={{
                  pointerEvents: mode === 'select' ? 'none' : 'auto',
                  cursor: mode === 'select' ? 'default' : 'crosshair',
                }}
                onPointerDown={startPaint}
                onPointerMove={movePaint}
                onPointerUp={endPaint}
                onPointerLeave={endPaint}
              />
            </div>
          </div>

      <div className="flat-hint">
            选择：拖动/滚轮缩放/手柄等比　｜　画笔：按住涂抹　｜　刀线：拖出折线（施工按线裁切），红虚线会印到 1:1 分块页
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