import { useEffect, useRef, useState } from 'react';
import type { Decal, DesignDoc, VehicleSpec } from '@tokusya/shared';
import { renderPaintLayer } from '../studio/paintTexture';
import { CarStudio, type ViewName } from '../studio/CarStudio';

const VIEWS: Array<{ key: ViewName; label: string }> = [
  { key: 'persp', label: '自由视角' },
  { key: 'front', label: '前' },
  { key: 'side', label: '侧' },
  { key: 'rear', label: '后' },
  { key: 'top', label: '顶' },
];

interface StageProps {
  design: DesignDoc;
  vehicle: VehicleSpec;
  onStudio: (studio: CarStudio | null) => void;
  onCameraChange: (camera: { yaw: number; pitch: number; distance: number }) => void;
  showAnchors: boolean;
  showGrid: boolean;
}

export function Stage({ design, vehicle, onStudio, onCameraChange, showAnchors, showGrid }: StageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [studio, setStudio] = useState<CarStudio | null>(null);
  const loadedVehicle = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [view, setView] = useState<ViewName>('persp');

  // 面内绘制层 → 满幅贴花（纹理由笔画实时渲染）
  const paintDecals: Decal[] = (design.paintLayers ?? [])
    .map((layer): Decal | null => {
      const spec = vehicle.surfaces[layer.surface];
      if (!spec) return null;
      const url = renderPaintLayer(layer, spec.extent[0] / spec.extent[1]);
      if (!url) return null;
      return {
        id: `paint-${layer.surface}`,
        name: `绘制层 · ${layer.surface}`,
        url,
        surface: layer.surface,
        u: 0,
        v: 0,
        width: 1,
        height: 1,
        rotation: 0,
        opacity: layer.opacity,
        blend: 'normal' as const,
        flipX: false,
        visible: true,
      };
    })
    .filter((decal): decal is Decal => decal !== null);
  const paintRef = useRef<Decal[]>(paintDecals);
  paintRef.current = paintDecals;

  useEffect(() => {
    if (!hostRef.current) return;
    const instance = new CarStudio(hostRef.current);
    instance.onCameraChange(onCameraChange);
    setStudio(instance);
    onStudio(instance);
    return () => {
      onStudio(null);
      instance.dispose();
      setStudio(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!studio) return;
    if (loadedVehicle.current === design.vehicleId) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    studio
      .loadVehicle(vehicle)
      .then(() => {
        if (cancelled) return;
        loadedVehicle.current = design.vehicleId;
        studio.setPaint(design.paint);
        studio.applyWrap(design.wrap);
        studio.applyAnchors(design.anchors);
        studio.applyDecals([...design.decals, ...paintRef.current]);
        studio.setCamera(design.camera);
        studio.setAnchorsVisible(showAnchors);
        studio.setGrid(showGrid);
        setLoading(false);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        // 车模文件可能没随仓库提供（如 g6-official 的厂商资产），给出可操作的提示
        const missing =
          vehicle.kind === 'model' && vehicle.modelUrl
            ? `车模「${vehicle.name}」加载失败：若是 g6-official，请先执行 npm run fetch:vehicles 拉取演示车模，或改用 xpeng-g6 / toycar。`
            : '';
        setError(missing || err.message || '车模加载失败');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studio, vehicle.id]);

  useEffect(() => {
    studio?.setPaint(design.paint);
  }, [studio, design.paint]);

  useEffect(() => {
    studio?.applyWrap(design.wrap);
  }, [studio, design.wrap]);

  useEffect(() => {
    studio?.applyDecals([...design.decals, ...paintRef.current]);
  }, [studio, design.decals, paintDecals]);

  useEffect(() => {
    studio?.applyAnchors(design.anchors);
  }, [studio, design.anchors]);

  useEffect(() => {
    studio?.setAnchorsVisible(showAnchors);
  }, [studio, showAnchors]);

  useEffect(() => {
    studio?.setGrid(showGrid);
  }, [studio, showGrid]);

  return (
    <div className="stage">
      <div className="stage-canvas" ref={hostRef} />

      <div className="stage-toolbar">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            className={view === v.key ? 'active' : ''}
            onClick={() => {
              setView(v.key);
              studio?.setView(v.key);
            }}
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="stage-badges">
        <span className="badge live">{vehicle.name}</span>
        {vehicle.dimensions && (
          <span className="badge">
            {vehicle.dimensions.length} × {vehicle.dimensions.width} × {vehicle.dimensions.height} mm · 轴距{' '}
            {vehicle.dimensions.wheelbase}
          </span>
        )}
        {vehicle.demoOnly && <span className="badge warn">官方资产 · 仅本地演示</span>}
        <span className="badge">{design.decals.length} 张贴花</span>
        <span className="badge">{design.anchors.length} 个锚点</span>
      </div>

      <div className="stage-hint">左键旋转 · 滚轮缩放 · 右键平移</div>

      {(loading || error) && (
        <div className="loading-veil">
          {error ? `加载失败：${error}` : <span className="spin" />}
        </div>
      )}
    </div>
  );
}

export function OrthoPanel({ studio }: { studio: CarStudio | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);

  useEffect(() => {
    if (!studio || !ref.current || mounted.current) return;
    studio.mountOrthoViews(ref.current);
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [studio]);

  return (
    <div className="ortho">
      <div className="section-title">
        三视图 <b>正交投影 · 实时联动</b>
      </div>
      <div className="ortho-canvas">
        <div ref={ref} style={{ position: 'absolute', inset: 0 }} />
        <div className="ortho-labels">
          <span>FRONT 正视</span>
          <span>SIDE 侧视</span>
          <span>REAR 后视</span>
          <span>TOP 顶视</span>
        </div>
      </div>
    </div>
  );
}