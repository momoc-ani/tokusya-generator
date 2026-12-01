import {
  SURFACE_LABELS,
  type DesignDoc,
  type MediaAsset,
  type Paint,
  type SurfaceId,
  type VehicleSpec,
} from '@tokusya/shared';

const SWATCHES = [
  '#f2b9d0',
  '#d81f2a',
  '#f2732b',
  '#ffc94d',
  '#1fa36b',
  '#1ad1c4',
  '#2f6df6',
  '#16305c',
  '#7b4bd8',
  '#14161c',
  '#f2f3f7',
  '#c9ccd4',
];

const FINISHES: Array<{ key: string; label: string; patch: Partial<Paint> }> = [
  { key: 'gloss', label: '亮光', patch: { roughness: 0.12, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.04 } },
  { key: 'satin', label: '缎面', patch: { roughness: 0.42, metalness: 0.35, clearcoat: 0.65, clearcoatRoughness: 0.22 } },
  { key: 'matte', label: '哑光', patch: { roughness: 0.78, metalness: 0.12, clearcoat: 0.18, clearcoatRoughness: 0.6 } },
  { key: 'pearl', label: '珍珠', patch: { roughness: 0.22, metalness: 0.62, clearcoat: 1, clearcoatRoughness: 0.08 } },
  { key: 'chrome', label: '电镀', patch: { roughness: 0.04, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.02 } },
];

interface Props {
  design: DesignDoc;
  vehicle: VehicleSpec;
  vehicles: VehicleSpec[];
  media: MediaAsset[];
  selectedDecal: string | null;
  onPatch: (patch: Partial<DesignDoc>) => void;
  onSelectDecal: (id: string | null) => void;
  onOpenMedia: () => void;
  anchorsVisible: boolean;
  onAnchorsVisible: (v: boolean) => void;
  onGenerateAnchors: () => void;
}

export function LeftPanel({
  design,
  vehicle,
  vehicles,
  media,
  selectedDecal,
  onPatch,
  onSelectDecal,
  onOpenMedia,
  anchorsVisible,
  onAnchorsVisible,
  onGenerateAnchors,
}: Props) {
  const paint = design.paint;

  const setPaint = (patch: Partial<Paint>) => onPatch({ paint: { ...paint, ...patch } });

  return (
    <aside className="rail">
      <section>
        <div className="section-title">车系</div>
        <select
          className="vehicle"
          value={design.vehicleId}
          onChange={(e) => onPatch({ vehicleId: e.target.value })}
        >
          {vehicles.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
        <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-3)', lineHeight: 1.6 }}>{vehicle.subtitle}</div>
        {vehicle.demoOnly && (
          <div className="notice" style={{ marginTop: 10 }}>
            官方车模仅用于本地演示，不可商用分发。对外版本请切换到「参数化 G6」或自有授权模型。
          </div>
        )}
      </section>

      <section>
        <div className="section-title">
          漆面 <b>{paint.color}</b>
        </div>
        <div className="swatches">
          {SWATCHES.map((color) => (
            <button
              key={color}
              className={`swatch ${paint.color.toLowerCase() === color ? 'active' : ''}`}
              style={{ background: color }}
              title={color}
              onClick={() => setPaint({ color })}
            />
          ))}
        </div>
        <div className="field">
          <label>
            自定义色 <input
              type="color"
              value={paint.color}
              onChange={(e) => setPaint({ color: e.target.value })}
              style={{ width: 42, height: 24, padding: 0, border: 'none', background: 'transparent' }}
            />
          </label>
        </div>
        <div className="chips" style={{ marginTop: 10 }}>
          {FINISHES.map((f) => (
            <button key={f.key} className="chip" onClick={() => setPaint(f.patch)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="field">
          <label>
            金属度 <span>{paint.metalness.toFixed(2)}</span>
          </label>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={paint.metalness}
            onChange={(e) => setPaint({ metalness: Number(e.target.value) })}
          />
        </div>
        <div className="field">
          <label>
            粗糙度 <span>{paint.roughness.toFixed(2)}</span>
          </label>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={paint.roughness}
            onChange={(e) => setPaint({ roughness: Number(e.target.value) })}
          />
        </div>
        <div className="field">
          <label>
            清漆 <span>{paint.clearcoat.toFixed(2)}</span>
          </label>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={paint.clearcoat}
            onChange={(e) => setPaint({ clearcoat: Number(e.target.value) })}
          />
        </div>
      </section>

      <section>
        <div className="section-title">
          整车包覆 <b>{design.wrap.enabled ? '开' : '关'}</b>
        </div>
        <div className="toggle-row">
          <span>整版铺满车身</span>
          <input
            type="checkbox"
            checked={design.wrap.enabled}
            onChange={(e) => onPatch({ wrap: { ...design.wrap, enabled: e.target.checked } })}
          />
        </div>
        <select
          style={{ width: '100%', marginTop: 6 }}
          value={media.find((m) => design.wrap.url.startsWith(m.url))?.url ?? design.wrap.url}
          onChange={(e) => {
            const url = e.target.value;
            const asset = media.find((m) => m.url === url);
            onPatch({ wrap: { ...design.wrap, url, enabled: !!url, mediaId: asset?.id } });
          }}
        >
          <option value="">选择包覆图案…</option>
          {media.map((m) => (
            <option key={m.id} value={m.url}>
              {m.name}
              {m.source === 'builtin' ? ' · 内置' : ''}
            </option>
          ))}
        </select>
        <div className="field">
          <label>
            图案密度 <span>{design.wrap.scale.toFixed(2)} m</span>
          </label>
          <input
            type="range"
            min={0.3}
            max={3}
            step={0.05}
            value={design.wrap.scale}
            onChange={(e) => onPatch({ wrap: { ...design.wrap, scale: Number(e.target.value) } })}
          />
        </div>
        <div className="field">
          <label>
            旋转 <span>{Math.round(design.wrap.rotation)}°</span>
          </label>
          <input
            type="range"
            min={-180}
            max={180}
            step={1}
            value={design.wrap.rotation}
            onChange={(e) => onPatch({ wrap: { ...design.wrap, rotation: Number(e.target.value) } })}
          />
        </div>
        <div className="field">
          <label>
            覆盖强度 <span>{Math.round(design.wrap.opacity * 100)}%</span>
          </label>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.01}
            value={design.wrap.opacity}
            onChange={(e) => onPatch({ wrap: { ...design.wrap, opacity: Number(e.target.value) } })}
          />
        </div>
        <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-3)', lineHeight: 1.6 }}>
          包覆是整版纹理（世界坐标三向投影），贴花是局部图案；两者可叠加，包覆做底、贴花做点缀。
        </div>
      </section>

      <section>
        <div className="section-title">
          贴花 <b>{design.decals.length}</b>
        </div>
        {design.decals.length === 0 && <div className="empty">还没有贴花，点下方按钮挑一张图案</div>}
        {design.decals.map((decal) => (
          <div
            key={decal.id}
            className={`layer ${selectedDecal === decal.id ? 'active' : ''}`}
            onClick={() => onSelectDecal(decal.id)}
          >
            <div className="layer-thumb" style={{ backgroundImage: `url(${decal.url})` }} />
            <div className="layer-body">
              <b>
                {decal.name}
                {decal.needsAttention && <em className="layer-flag">待定位</em>}
              </b>
              <span>
                {SURFACE_LABELS[decal.surface]} · {Math.round(decal.width * 100)}%
                {decal.sizing === 'fixed-mm' && decal.widthMm ? ` · 保宽 ${decal.widthMm}mm` : ''}
                {decal.rotation ? ` · ${decal.rotation}°` : ''}
              </span>
            </div>
            <button
              className="icon-btn"
              title="显示/隐藏"
              onClick={(e) => {
                e.stopPropagation();
                onPatch({
                  decals: design.decals.map((d) => (d.id === decal.id ? { ...d, visible: !d.visible } : d)),
                });
              }}
            >
              {decal.visible ? '◉' : '◎'}
            </button>
            <button
              className="icon-btn"
              title="删除"
              onClick={(e) => {
                e.stopPropagation();
                onPatch({ decals: design.decals.filter((d) => d.id !== decal.id) });
              }}
            >
              ✕
            </button>
          </div>
        ))}
        <button className="ghost-btn" style={{ width: '100%', marginTop: 8 }} onClick={onOpenMedia}>
          + 添加贴花 / 素材中心
        </button>
      </section>

      {(() => {
        const decal = design.decals.find((d) => d.id === selectedDecal);
        if (!decal) return null;
        const surfaceWidthMm = vehicle.surfaces[decal.surface].extent[0] * 1000;
        const surfaceHeightMm = vehicle.surfaces[decal.surface].extent[1] * 1000;
        const update = (p: Partial<typeof decal>) =>
          onPatch({
            decals: design.decals.map((d) => (d.id === decal.id ? { ...d, ...p } : d)),
          });
        return (
          <section style={{ borderTop: '1px solid var(--line-soft)', paddingTop: 12 }}>
            <div className="section-title">
              编辑贴花 <b>{SURFACE_LABELS[decal.surface]}</b>
            </div>
            <div className="field">
              <label>贴合面</label>
              <select value={decal.surface} onChange={(e) => update({ surface: e.target.value as SurfaceId })}>
                {(Object.keys(SURFACE_LABELS) as SurfaceId[]).map((s) => (
                  <option key={s} value={s}>
                    {SURFACE_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>
                水平 <span>{decal.u.toFixed(2)}</span>
              </label>
              <input type="range" min={-0.5} max={0.5} step={0.01} value={decal.u} onChange={(e) => update({ u: Number(e.target.value) })} />
            </div>
            <div className="field">
              <label>
                垂直 <span>{decal.v.toFixed(2)}</span>
              </label>
              <input type="range" min={-0.5} max={0.5} step={0.01} value={decal.v} onChange={(e) => update({ v: Number(e.target.value) })} />
            </div>
            {decal.needsAttention && (
              <div className="layer-warn">
                换车后这块找不到对应板件，位置暂按原车比例保留。
                <button className="chip" onClick={() => update({ needsAttention: false })}>
                  已放到新位置
                </button>
              </div>
            )}
            <div className="field">
              <label>
                物理尺寸锁定
                <span>
                  <input
                    type="checkbox"
                    checked={decal.sizing === 'fixed-mm'}
                    onChange={(e) =>
                      update(
                        e.target.checked
                          ? {
                              sizing: 'fixed-mm',
                              widthMm: decal.widthMm ?? Math.round(decal.width * surfaceWidthMm),
                              heightMm: decal.heightMm ?? Math.round(decal.height * surfaceHeightMm),
                            }
                          : { sizing: 'proportional', widthMm: undefined, heightMm: undefined },
                      )
                    }
                  />{' '}
                  {decal.sizing === 'fixed-mm' ? '保宽（换车不变）' : '跟随面比例'}
                </span>
              </label>
              {decal.sizing === 'fixed-mm' && (
                <input
                  type="number"
                  value={decal.widthMm ?? ''}
                  onChange={(e) => update({ widthMm: Number(e.target.value) || undefined })}
                />
              )}
            </div>
            <div className="field">
              <label>
                尺寸 <span>{Math.round(decal.width * 100)}%</span>
              </label>
              <input
                type="range"
                min={0.05}
                max={1.2}
                step={0.01}
                value={decal.width}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  update({ width: value, height: value });
                }}
              />
            </div>
            <div className="field">
              <label>
                旋转 <span>{Math.round(decal.rotation)}°</span>
              </label>
              <input type="range" min={-180} max={180} step={1} value={decal.rotation} onChange={(e) => update({ rotation: Number(e.target.value) })} />
            </div>
            <div className="field">
              <label>
                不透明度 <span>{Math.round(decal.opacity * 100)}%</span>
              </label>
              <input type="range" min={0.1} max={1} step={0.01} value={decal.opacity} onChange={(e) => update({ opacity: Number(e.target.value) })} />
            </div>
            <div className="chips" style={{ marginTop: 8 }}>
              <button className="chip" onClick={() => update({ flipX: !decal.flipX })}>
                {decal.flipX ? '取消镜像' : '水平镜像'}
              </button>
              <button
                className="chip"
                onClick={() => {
                  const mirrored = decal.surface === 'left' ? 'right' : 'left';
                  onPatch({
                    decals: [
                      ...design.decals,
                      {
                        ...decal,
                        id: `dec_${Math.random().toString(36).slice(2, 10)}`,
                        surface: mirrored,
                        flipX: !decal.flipX,
                      },
                    ],
                  });
                }}
                disabled={decal.surface !== 'left' && decal.surface !== 'right'}
              >
                复制到另一侧
              </button>
            </div>
          </section>
        );
      })()}

      <section>
        <div className="section-title">
          定位锚点 <b>{design.anchors.length}</b>
        </div>
        <div className="toggle-row">
          <span>3D 显示锚点</span>
          <input type="checkbox" checked={anchorsVisible} onChange={(e) => onAnchorsVisible(e.target.checked)} />
        </div>
        <button className="ghost-btn" style={{ width: '100%', marginTop: 6 }} onClick={onGenerateAnchors}>
          为已贴面生成 A/B/C/D 锚点
        </button>
        <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-3)', lineHeight: 1.6 }}>
          锚点用于打印后贴装对位，也是打印比例校验的基准。
        </div>
      </section>
    </aside>
  );
}