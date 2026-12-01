import { useEffect, useMemo, useRef, useState } from 'react';
import type { SurfaceId, VehicleSpec } from '@tokusya/shared';
import { SURFACE_LABELS } from '@tokusya/shared';
import { CarStudio } from '../studio/CarStudio';

interface Draft {
  id: string;
  createdAt: string;
  spec: any;
  meta: {
    file?: string;
    stats?: any;
    warnings?: string[];
    normalization?: { rotateToZ: boolean; flipped: boolean; translate: [number, number, number] };
  };
  vehicle: VehicleSpec;
}

interface Props {
  onClose: () => void;
  onAdopted: () => Promise<void> | void;
  onError: (message: string) => void;
  onToast: (message: string) => void;
}

const SURFACES: SurfaceId[] = ['hood', 'roof', 'left', 'right', 'front', 'rear'];

/**
 * 探针微调面板：草稿 → 3D 预览 → 调六个面探针 → 采用为车系。
 * 探针坐标是包围盒归一化值，与 VehicleSpec 完全一致，采用后可直接使用。
 */
export function ProbePanel({ onClose, onAdopted, onError, onToast }: Props) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [spec, setSpec] = useState<VehicleSpec | null>(null);
  const [hits, setHits] = useState<Record<string, [number, number, number] | null>>({});
  const specRef = useRef<VehicleSpec | null>(null);
  specRef.current = spec;
  const dragTimer = useRef<number | null>(null);
  const [name, setName] = useState('');
  const hostRef = useRef<HTMLDivElement>(null);
  const studioRef = useRef<CarStudio | null>(null);
  const [loading, setLoading] = useState(false);

  const active = useMemo(() => drafts.find((d) => d.id === activeId) ?? null, [drafts, activeId]);
  const activeRef = useRef<Draft | null>(null);
  activeRef.current = active;

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/vehicles/drafts');
        if (!res.ok) throw new Error(`草稿接口返回 ${res.status}`);
        const payload = (await res.json()) as unknown;
        const list = Array.isArray(payload) ? (payload as Draft[]) : [];
        setDrafts(list);
        if (list[0]) {
          setActiveId(list[0].id);
          setSpec(structuredClone(list[0].vehicle));
          setName(list[0].vehicle.name);
        }
      } catch (err) {
        onError((err as Error).message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 3D 预览
  useEffect(() => {
    if (!hostRef.current) return;
    const studio = new CarStudio(hostRef.current);
    studioRef.current = studio;
    return () => {
      studio.dispose();
      studioRef.current = null;
    };
  }, []);

  // 探针拖拽：拖动中即时更新标记，稍后统一做服务端命中校验
  useEffect(() => {
    const studio = studioRef.current;
    if (!studio) return;
    studio.onProbeDrag = (key, origin) => {
      const surface = key as SurfaceId;
      setSpec((prev) => {
        if (!prev || !prev.surfaces[surface]?.probe) return prev;
        return {
          ...prev,
          surfaces: {
            ...prev.surfaces,
            [surface]: { ...prev.surfaces[surface], probe: { ...prev.surfaces[surface].probe, origin } },
          },
        };
      });
      const latest = specRef.current;
      if (latest) {
        const targets = latest.surfaces;
        studio.setProbeMarkers(
          SURFACES.filter((item) => targets[item]?.probe).map((item) => ({
            key: item,
            origin: item === surface ? origin : targets[item].probe.origin,
            dir: targets[item].probe.dir,
          })),
        );
      }
      if (dragTimer.current) window.clearTimeout(dragTimer.current);
      dragTimer.current = window.setTimeout(() => {
        const current = specRef.current;
        if (current && studioRef.current) void recompute(studioRef.current, current, activeRef.current);
      }, 260);
    };
    return () => {
      studio.onProbeDrag = undefined;
      if (dragTimer.current) window.clearTimeout(dragTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const studio = studioRef.current;
    if (!studio || !spec) return;
    setLoading(true);
    studio
      .loadVehicle(spec)
      .then(() => {
        setLoading(false);
        void recompute(studio, spec, active);
      })
      .catch((err: Error) => {
        setLoading(false);
        onError(`模型加载失败：${err.message}`);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec?.id]);

  /** 命中点以服务端几何为准（与标定同一套归一化） */
  const recompute = async (studio: CarStudio, target: VehicleSpec, draft: Draft | null) => {
    const markers = SURFACES.map((surface) => {
      const probe = target.surfaces[surface]?.probe;
      return {
        key: surface,
        origin: probe?.origin ?? [0.5, 1.5, 0.5],
        dir: probe?.dir ?? [0, -1, 0],
      };
    });
    studio.setProbeMarkers(markers as any);

    const modelPath = (draft?.meta?.file ?? '').includes('/web/public/')
      ? draft!.meta.file!.split('/web/public/')[1]
      : (draft?.meta?.file ?? 'vehicles/g6/G6.glb');

    try {
      const res = await fetch('/api/vehicles/probe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          path: modelPath,
          normalization: draft?.meta?.normalization,
          probes: markers.map((m) => ({ surface: m.key, origin: m.origin, dir: m.dir })),
        }),
      });
      if (!res.ok) throw new Error(`探针接口 ${res.status}`);
      const payload = (await res.json()) as { hits: Record<string, { pointMm: [number, number, number] } | null> };
      const next: Record<string, [number, number, number] | null> = {};
      for (const surface of SURFACES) {
        const hit = payload.hits?.[surface];
        next[surface] = hit ? hit.pointMm : null;
      }
      setHits(next);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const updateProbe = (surface: SurfaceId, axis: number, value: number) => {
    if (!spec) return;
    const probe = spec.surfaces[surface].probe;
    const origin = [...probe.origin] as [number, number, number];
    origin[axis] = value;
    const next: VehicleSpec = {
      ...spec,
      surfaces: { ...spec.surfaces, [surface]: { ...spec.surfaces[surface], probe: { ...probe, origin } } },
    };
    setSpec(next);
    if (studioRef.current) void recompute(studioRef.current, next, active);
  };

  const updateExtent = (surface: SurfaceId, axis: 0 | 1, value: number) => {
    if (!spec) return;
    const current = spec.surfaces[surface].extent;
    const extent: [number, number] = axis === 0 ? [value, current[1]] : [current[0], value];
    setSpec({ ...spec, surfaces: { ...spec.surfaces, [surface]: { ...spec.surfaces[surface], extent } } });
  };

  const adopt = async () => {
    if (!activeId) return;
    try {
      // 采用时把调过的探针/尺寸一并写回草稿
      await fetch(`/api/vehicles/drafts/${activeId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spec }),
      });
      const res = await fetch('/api/vehicles/adopt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ draftId: activeId, name }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? `HTTP ${res.status}`);
      await onAdopted();
      onToast('已采用为车系，可在左侧车系下拉里选到');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(1320px, 97vw)' }}>
        <div className="modal-head">
          <h2>车系标定</h2>
          <span className="pill">{drafts.length} 个草稿</span>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="probe-body">
          <aside className="probe-list">
            {drafts.map((draft) => (
              <button
                key={draft.id}
                className={`probe-item ${draft.id === activeId ? 'active' : ''}`}
                onClick={() => {
                  setActiveId(draft.id);
                  setSpec(structuredClone(draft.vehicle));
                  setName(draft.vehicle.name);
                }}
              >
                <b>{draft.vehicle.name}</b>
                <span>{draft.vehicle.dimensions ? `${draft.vehicle.dimensions.length}mm` : '—'}</span>
                <small>{new Date(draft.createdAt).toLocaleString('zh-CN')}</small>
              </button>
            ))}
            {!drafts.length && <div className="empty">还没有草稿，先在对话里让 agent 标定一个车模</div>}
          </aside>

          <div className="probe-main">
            <div className="probe-preview" ref={hostRef}>
              {loading && <div className="probe-loading"><span className="spin" /> 加载模型…</div>}
            </div>

            <div className="probe-wheels">
              <span>轴距</span>
              <input
                type="number"
                step={10}
                value={spec?.dimensions?.wheelbase ?? 0}
                onChange={(e) => {
                  if (!spec) return;
                  const wheelbase = Number(e.target.value);
                  setSpec({
                    ...spec,
                    dimensions: { ...spec.dimensions!, wheelbase },
                    ...(spec.wheels ? { wheels: { ...spec.wheels, wheelbaseMm: wheelbase } } : {}),
                  });
                }}
              />
              <span>mm</span>
              {spec?.wheels ? (
                <>
                  <span className="probe-wheel-tag">
                    轮毂 {spec.wheels.radiusMm}mm 半径 · 轮距 {spec.wheels.trackMm}mm
                  </span>
                </>
              ) : (
                <span className="probe-wheel-tag muted">未并入轮毂文件</span>
              )}
            </div>

            <div className="probe-tip">拖动预览里的粉色球即可调整探针；松手后自动做命中校验。</div>

            <div className="probe-table">
              <div className="probe-row probe-title">
                <span>面</span>
                <span>探针原点（归一化）</span>
                <span>满幅尺寸 m</span>
                <span>命中</span>
              </div>
              {SURFACES.map((surface) => {
                const probe = spec?.surfaces[surface]?.probe;
                const extent = spec?.surfaces[surface]?.extent;
                const hit = hits[surface];
                return (
                  <div key={surface} className="probe-row">
                    <span>{SURFACE_LABELS[surface]}</span>
                    <span className="probe-inputs">
                      {[0, 1, 2].map((axis) => (
                        <input
                          key={axis}
                          type="number"
                          step={0.02}
                          value={numberOr(probe?.origin[axis])}
                          onChange={(e) => updateProbe(surface, axis, Number(e.target.value))}
                        />
                      ))}
                    </span>
                    <span className="probe-inputs">
                      <input
                        type="number"
                        step={0.05}
                        value={numberOr(extent?.[0])}
                        onChange={(e) => updateExtent(surface, 0, Number(e.target.value))}
                      />
                      <input
                        type="number"
                        step={0.05}
                        value={numberOr(extent?.[1])}
                        onChange={(e) => updateExtent(surface, 1, Number(e.target.value))}
                      />
                    </span>
                    <span className={hit ? 'probe-hit ok' : 'probe-hit bad'}>
                      {hit ? `${hit[0]},${hit[1]},${hit[2]}` : '未命中'}
                    </span>
                  </div>
                );
              })}
            </div>

            {active?.meta?.warnings?.length ? (
              <div className="notice" style={{ marginTop: 8 }}>
                {active.meta.warnings.join('；')}
              </div>
            ) : null}
          </div>
        </div>

        <div className="modal-foot">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="车系显示名"
            style={{ width: 220, marginRight: 'auto' }}
          />
          <button className="ghost-btn" onClick={onClose}>
            关闭
          </button>
          <button className="primary-btn" onClick={() => void adopt()} disabled={!spec}>
            采用为车系
          </button>
        </div>
      </div>
    </div>
  );
}

function numberOr(value: number | undefined) {
  return value === undefined || Number.isNaN(value) ? '' : Number(value.toFixed(3));
}