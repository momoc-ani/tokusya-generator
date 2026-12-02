import { useEffect, useState } from 'react';
import type { PreflightReport } from '@tokusya/shared';
import {
  SURFACE_LABELS,
  type DesignDoc,
  type PrintManifest,
  type PrintSheet,
  type SurfaceId,
} from '@tokusya/shared';
import { api } from '../api';
import type { CarStudio } from '../studio/CarStudio';

interface PreviewRow {
  surface: SurfaceId;
  realWidthMm: number;
  realHeightMm: number;
  scale: number;
  anchorSpacingMm: number;
  decalCount: number;
}

interface Props {
  design: DesignDoc;
  vehicle: { id: string; name: string; surfaces: Record<string, { extent: [number, number] }> };
  studio: CarStudio | null;
  onDesign: (design: DesignDoc) => void;
  onClose: () => void;
  onError: (message: string) => void;
}

export function PrintModal({ design, vehicle, studio, onDesign, onClose, onError }: Props) {
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [manifest, setManifest] = useState<PrintManifest | null>(null);
  const [tiled, setTiled] = useState<Awaited<ReturnType<typeof api.printTiles>> | null>(null);
  const [tilePaper, setTilePaper] = useState<'A3' | 'A2' | 'A1' | 'A0'>('A1');
  const [baking, setBaking] = useState('');
  const [panels, setPanels] = useState<Awaited<ReturnType<typeof api.printPanels>> | null>(null);
  const [rollWidth, setRollWidth] = useState(1520);
  const [nest, setNest] = useState<Awaited<ReturnType<typeof api.printNest>> | null>(null);
  const [sampleDraft, setSampleDraft] = useState({ material: '', code: '', note: '' });
  const [checks, setChecks] = useState<Record<string, { x: string; y: string; margin: string }>>({});
  const [photoBusy, setPhotoBusy] = useState('');
  const [bakes, setBakes] = useState<Array<{ surface: string; url: string; pxW: number; pxH: number }>>([]);
  const [busy, setBusy] = useState(false);
  const [measured, setMeasured] = useState<Record<string, string>>({});
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [style, setStyle] = useState<'sparse' | 'full-wrap'>(design.liveryStyle ?? 'sparse');
  const [cutPdf, setCutPdf] = useState<Awaited<ReturnType<typeof api.cutPdf>> | null>(null);
  const [cutBusy, setCutBusy] = useState(false);
  const [cutJob, setCutJob] = useState<{ progress: number; message: string } | null>(null);
  const [preflightBusy, setPreflightBusy] = useState(false);

  /** 打开打印弹窗就先跑一遍，避免「点了导出才想起来没检查」 */
  useEffect(() => {
    let alive = true;
    api
      .preflight(design.id)
      .then((report) => alive && setPreflight(report))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [design.id]);
  const [result, setResult] = useState<string>('');

  const refresh = async () => {
    try {
      const data = await api.printPreview(design.id);
      setRows(data.preview as PreviewRow[]);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design.id, design.print.scaleFactor]);

  const exportSheets = async () => {
    setBusy(true);
    try {
      const data = await api.printSheets(design.id);
      setManifest(data);
      onDesign({ ...design, print: { ...design.print, lastCode: data.code } });
      await refresh();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const exportTiles = async () => {
    setBusy(true);
    try {
      const data = await api.printTiles(design.id, tilePaper);
      setTiled(data);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** 把分块 SVG 合成一份多页文档，用浏览器「另存为 PDF」即得多页 PDF */
  const printAllPages = async () => {
    if (!tiled) return;
    try {
      const [w, h] = tiled.paper.replace('mm', '').split('×').map((v) => Number(v.trim()));
      const pages: string[] = [];
      for (const sheet of tiled.surfaces) {
        for (const tile of sheet.tiles) {
          const res = await fetch(tile.url);
          const svg = await res.text();
          pages.push(`<section class="page">${svg.replace(/<\?xml[^>]*>/, '')}</section>`);
        }
      }
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <title>${tiled.code} · 1:1 分块打印</title>
        <style>
          @page { size: ${w}mm ${h}mm; margin: 0; }
          html, body { margin: 0; padding: 0; background: #fff; }
          .page { width: ${w}mm; height: ${h}mm; page-break-after: always; overflow: hidden; }
          .page:last-child { page-break-after: auto; }
          .page svg { width: 100%; height: 100%; display: block; }
          @media screen {
            body { background: #1a1d23; padding: 16px; }
            .page { margin: 0 auto 16px; box-shadow: 0 6px 24px rgba(0,0,0,.5); }
          }
        </style></head><body>${pages.join('')}
        <script>window.addEventListener('load', () => setTimeout(() => window.print(), 400));</script>
        </body></html>`;
      const win = window.open('', '_blank');
      if (!win) {
        onError('浏览器拦截了弹窗，请允许后重试');
        return;
      }
      win.document.write(html);
      win.document.close();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  /** 烘焙整版：按语义面渲染 1:1 平面图，含车漆/包覆/贴花 */
  const bakeAll = async () => {
    if (!studio) {
      onError('3D 场景尚未就绪');
      return;
    }
    const surfaces = Array.from(new Set(design.decals.filter((d) => d.visible).map((d) => d.surface)));
    if (!surfaces.length) {
      onError('没有可见贴花，先贴一张再烘焙');
      return;
    }
    try {
      const produced: Array<{ surface: string; url: string; pxW: number; pxH: number }> = [];
      for (const surface of surfaces) {
        setBaking(surface);
        const result = await studio.bakeSurface(surface, 40, design.paint.color);
        if (!result) continue;
        produced.push({ surface, url: result.dataUrl, pxW: result.pxW, pxH: result.pxH });
        setBakes([...produced]);
      }
      if (!produced.length) onError('烘焙失败：没有拿到可用的面数据');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBaking('');
    }
  };

  const exportPanels = async () => {
    setBusy(true);
    try {
      setPanels(await api.printPanels(design.id));
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (sheet: PrintSheet) => {
    const value = Number(measured[sheet.surface]);
    if (!value) {
      onError('请先量取 A–B 锚点间距并填入毫米数');
      return;
    }
    try {
      const data = await api.verifyPrint(design.id, {
        surface: sheet.surface,
        measuredMm: value,
        code: sheet.code,
      });
      onDesign({ ...design, print: data.print });
      setResult(
        `实测量 ${value}mm / 理论 ${data.expectedMm}mm，偏差 ${data.deltaPct}%。比例补偿系数已更新为 ${data.scaleFactor}，请重新导出打印。`,
      );
      await refresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>打印校验</h2>
          <span className="pill">{design.print.paper} · 100% 实际大小</span>
          {design.print.verifiedAt && (
            <span className="pill ok">已校验 ×{design.print.scaleFactor.toFixed(4)}</span>
          )}
          <div className="spacer" />
          <select
            value={tilePaper}
            onChange={(e) => setTilePaper(e.target.value as 'A3' | 'A2' | 'A1' | 'A0')}
            style={{ padding: '6px 8px' }}
            title="分块纸张"
          >
            <option value="A3">A3 分块</option>
            <option value="A2">A2 分块</option>
            <option value="A1">A1 分块</option>
            <option value="A0">A0 分块</option>
          </select>
          <button className="ghost-btn" onClick={() => void exportTiles()} disabled={busy}>
            1:1 分块
          </button>
          <button className="ghost-btn" onClick={() => void exportPanels()} disabled={busy}>
            板件出图
          </button>
          <button
            className="ghost-btn"
            disabled={cutBusy}
            title="图案 + Separation /CutContour 刀线合成单页 PDF；进队列后台跑，不阻塞弹窗"
            onClick={async () => {
              setCutBusy(true);
              setCutJob({ progress: 0, message: '排队中' });
              try {
                // 走任务队列：单页 150dpi 渲染约 10 秒，提交即返回，靠轮询拿进度
                const { job } = await api.enqueueJob({ type: 'cutpdf', designId: design.id, params: {} });
                setCutPdf(null);
                const poll = window.setInterval(async () => {
                  try {
                    const current = await api.getJob(job.id);
                    setCutJob({ progress: current.progress, message: current.message ?? '' });
                    if (current.status === 'done' && current.result?.data) {
                      window.clearInterval(poll);
                      setCutPdf(current.result.data as Awaited<ReturnType<typeof api.cutPdf>>);
                      setCutBusy(false);
                      setCutJob(null);
                    } else if (current.status === 'error' || current.status === 'canceled') {
                      window.clearInterval(poll);
                      setCutBusy(false);
                      setCutJob(null);
                      onError(current.error ?? '任务已取消');
                    }
                  } catch {
                    window.clearInterval(poll);
                    setCutBusy(false);
                    setCutJob(null);
                  }
                }, 900);
              } catch (err) {
                setCutBusy(false);
                setCutJob(null);
                onError((err as Error).message);
              }
            }}
          >
            {cutBusy
              ? `合成中 ${cutJob?.progress ?? 0}%${cutJob?.message ? ` · ${cutJob.message}` : ''}`
              : '刀线专色 PDF'}
          </button>
          <button className="ghost-btn" onClick={() => void bakeAll()} disabled={!!baking}>
            {baking ? `烘焙 ${baking}…` : '烘焙整版图'}
          </button>
          <button className="primary-btn" onClick={() => void exportSheets()} disabled={busy}>
            {busy ? <span className="spin" /> : '导出缩放模板'}
          </button>
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="notice">
            打印尺寸以「实车实测」为准：手动量出每个面的宽高填进来，比例就按实测走；车模推算值只作初值。
            <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                className="text-btn"
                disabled={!studio}
                onClick={() => {
                  if (!studio) return;
                  const measured = studio.measureSurfaceUnfold();
                  const entries = Object.entries(measured);
                  if (!entries.length) {
                    onError('车模还没加载完，稍后再试');
                    return;
                  }
                  const curvature = { ...design.surfaceCurvature };
                  entries.forEach(([surface, info]) => {
                    curvature[surface as keyof typeof curvature] = info.percent;
                  });
                  onDesign({ ...design, surfaceCurvature: curvature, updatedAt: new Date().toISOString() });
                  onError(
                    `已按模型测算：${entries.map(([s, i]) => `${s} ${i.percent}%`).join('　')}`,
                  );
                }}
                title="用车身网格的真实曲面面积 ÷ 投影面积，算出每面的展开系数"
              >
                按模型测算曲面系数
              </button>
              <span className="hint" style={{ fontSize: 11 }}>
                测的是三角面面积比，替代手填的曲面%；手填值仍可覆盖
              </span>
            </div>
          </div>

          {cutPdf && (
            <div className="preflight">
              <div className="calib-head">
                <b>刀线专色 PDF</b>
                <span className={cutPdf.verified.separation ? 'pill ok' : 'pill'} style={cutPdf.verified.separation ? undefined : { color: 'var(--danger)' }}>
                  {cutPdf.verified.separation ? `Separation /${cutPdf.spot.name} · ${cutPdf.spot.tint}` : '未写入专色'}
                </span>
                <div className="spacer" />
                <a className="ghost-btn" href={cutPdf.url} target="_blank" rel="noreferrer">
                  打开 PDF
                </a>
              </div>
              <ul className="preflight-list">
                <li className="preflight-pass">
                  <b>
                    {cutPdf.verified.pages} 页 · {cutPdf.verified.mediaBoxMm[0]?.[0]}×{cutPdf.verified.mediaBoxMm[0]?.[1]}mm ·{' '}
                    {cutPdf.pages[0]?.px[0]}×{cutPdf.pages[0]?.px[1]}px（{cutPdf.rasterDpi}dpi）
                  </b>
                  <span>
                    服务端回读自检：专色名 {cutPdf.verified.spotName}；图案按瓦片渲染后拼接，
                    刀线在专色通道里，系统预览通常不显示，用割字软件或印前 RIP 打开才看得到
                  </span>
                </li>
                <li className={cutPdf.ink.maxPct > cutPdf.ink.limitPct ? 'preflight-warn' : 'preflight-pass'}>
                  <b>
                    图案色彩空间 {cutPdf.imageColorSpace} ·{' '}
                    {cutPdf.iccProfile === 'system'
                      ? '系统 CMYK ICC 配置'
                      : cutPdf.iccProfile === 'builtin'
                        ? '内置 CMYK profile'
                        : '朴素换算（无色彩管理）'}
                  </b>
                  <span>
                    总墨量峰值 {cutPdf.ink.maxPct}%（平均 {cutPdf.ink.avgPct}%，限值 {cutPdf.ink.limitPct}%）；
                    超限像素 {(cutPdf.ink.overLimitRatio * 100).toFixed(3)}%。
                    图案已是 4 通道 CMYK 位图，印厂可直接按 CMYK 出片
                  </span>
                </li>
                {cutPdf.warnings.map((w) => (
                  <li key={w} className="preflight-warn">
                    <b>提示</b>
                    <span>{w}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="preflight">
            <div className="calib-head">
              <b>涂装风格</b>
              <span className="hint" style={{ margin: 0, fontSize: 12 }}>
                {style === 'full-wrap' ? '满版/带背景：留白目标不适用' : '大留白：默认留白 ≥60%'}
              </span>
              <div className="spacer" />
              {(['sparse', 'full-wrap'] as const).map((v) => (
                <button
                  key={v}
                  className={style === v ? 'chip active' : 'chip'}
                  onClick={async () => {
                    setStyle(v);
                    try {
                      // 先落库再复查，避免防抖保存与检查抢跑
                      const saved = await api.patchDesign(design.id, { liveryStyle: v });
                      onDesign(saved);
                      setPreflight(await api.preflight(design.id));
                    } catch (err) {
                      onError((err as Error).message);
                    }
                  }}
                >
                  {v === 'sparse' ? '大留白' : '满版/带背景'}
                </button>
              ))}
            </div>
            <div className="calib-head">
              <b>印前检查</b>
              {preflight && (
                <span className={preflight.ok ? 'pill ok' : 'pill'} style={preflight.ok ? undefined : { color: 'var(--danger)' }}>
                  {preflight.summary.fail} 项必须处理 · {preflight.summary.warn} 项建议确认
                </span>
              )}
              <div className="spacer" />
              <button
                className="ghost-btn"
                disabled={preflightBusy}
                onClick={async () => {
                  setPreflightBusy(true);
                  try {
                    setPreflight(await api.preflight(design.id));
                  } catch (err) {
                    onError((err as Error).message);
                  } finally {
                    setPreflightBusy(false);
                  }
                }}
              >
                {preflightBusy ? '检查中…' : preflight ? '重新检查' : '开始检查'}
              </button>
            </div>
            {preflight ? (
              <ul className="preflight-list">
                {preflight.items.map((item) => (
                  <li key={item.id} className={`preflight-${item.level}`}>
                    <b>{item.title}</b>
                    <span>{item.detail}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint" style={{ margin: '6px 0 0', fontSize: 12 }}>
                出图前跑一遍：出血、跨缝搭接、尺寸依据、曲面展开、刀线可识别、手绘层是否已烘焙。
              </p>
            )}
          </div>

          <div className="calib">
            <div className="calib-head">
              <b>现实尺寸校核</b>
              <span>
                出血
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={design.print.bleedMm}
                  onChange={(e) =>
                    onDesign({ ...design, print: { ...design.print, bleedMm: Number(e.target.value) } })
                  }
                />
                mm　材料拉伸
                <input
                  type="number"
                  min={-10}
                  max={10}
                  step={0.5}
                  value={design.print.materialStretchPct}
                  onChange={(e) =>
                    onDesign({ ...design, print: { ...design.print, materialStretchPct: Number(e.target.value) } })
                  }
                />
                %
                <span className="calib-hint">拉伸为正时按 1/(1+s) 缩图</span>
              </span>
            </div>

            <div className="calib-table">
              <div className="calib-row calib-title">
                <span>面</span>
                <span>车模推算</span>
                <span>实车实测（宽 × 高 mm）</span>
                <span>曲面%</span>
                <span>差值</span>
              </div>
              {(['hood', 'roof', 'left', 'right', 'front', 'rear'] as SurfaceId[]).map((surface) => {
                const spec = vehicle.surfaces[surface];
                const modelW = Math.round(spec.extent[0] * 1000);
                const modelH = Math.round(spec.extent[1] * 1000);
                const measured = design.surfaceSizes?.[surface];
                const diffW = measured ? (((measured.widthMm - modelW) / modelW) * 100).toFixed(1) : '';
                const diffH = measured ? (((measured.heightMm - modelH) / modelH) * 100).toFixed(1) : '';
                return (
                  <div key={surface} className="calib-row">
                    <span>{SURFACE_LABELS[surface]}</span>
                    <span className="calib-model">
                      {modelW} × {modelH}
                    </span>
                    <span className="calib-inputs">
                      <input
                        type="number"
                        placeholder={String(modelW)}
                        value={measured?.widthMm ?? ''}
                        onChange={(e) => {
                          const widthMm = Number(e.target.value);
                          const next = { ...(design.surfaceSizes ?? {}) };
                          if (!widthMm) delete next[surface];
                          else next[surface] = { widthMm, heightMm: measured?.heightMm ?? modelH };
                          onDesign({ ...design, surfaceSizes: next });
                        }}
                      />
                      ×
                      <input
                        type="number"
                        placeholder={String(modelH)}
                        value={measured?.heightMm ?? ''}
                        onChange={(e) => {
                          const heightMm = Number(e.target.value);
                          const next = { ...(design.surfaceSizes ?? {}) };
                          if (!heightMm) delete next[surface];
                          else next[surface] = { widthMm: measured?.widthMm ?? modelW, heightMm };
                          onDesign({ ...design, surfaceSizes: next });
                        }}
                      />
                    </span>
                    <span>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        step={0.5}
                        placeholder="0"
                        value={design.surfaceCurvature?.[surface] ?? ''}
                        onChange={(e) => {
                          const value = Number(e.target.value);
                          const next = { ...(design.surfaceCurvature ?? {}) };
                          if (!value) delete next[surface];
                          else next[surface] = value;
                          onDesign({ ...design, surfaceCurvature: next });
                        }}
                        style={{ width: 62, padding: '4px 6px' }}
                        title="曲面展开比平面多出的百分比，前后保/轮眉建议 5–8%"
                      />
                    </span>
                    <span className={measured ? 'calib-diff' : 'calib-diff muted'}>
                      {measured ? `${diffW}% / ${diffH}%` : '未实测'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="notice">
            每张贴花都带 A/B/C/D 四个定位锚点与 100mm 校验标尺。打印店按 100% 出图后，量取 A–B 锚点间距回填，
            系统按实测值补偿输出比例；贴装时把锚点对准车身基准，图案位置即与 3D 预览一致。
          </div>

          {rows.length === 0 && <div className="empty">当前没有可见贴花，导出的是仅含锚点与标尺的校准页</div>}

          {rows.map((row) => (
            <div key={row.surface} className="print-row">
              <div>
                <b style={{ fontSize: 13 }}>{SURFACE_LABELS[row.surface]}</b>
                <span className="k">
                  {row.decalCount} 张贴花 · 锚点 {design.anchors.filter((a) => a.surface === row.surface).length} 个
                </span>
              </div>
              <div>
                <span className="k">车身面尺寸</span>
                <span className="v">
                  {row.realWidthMm} × {row.realHeightMm}
                </span>
              </div>
              <div>
                <span className="k">输出比例</span>
                <span className="v">{row.scale >= 0.999 ? '1:1' : `1:${(1 / row.scale).toFixed(1)}`}</span>
              </div>
              <div>
                <span className="k">锚点 A–B</span>
                <span className="v">{row.anchorSpacingMm} mm</span>
              </div>
              <div className="verify-box">
                <input
                  placeholder="实测 mm"
                  value={measured[row.surface] ?? ''}
                  onChange={(e) => setMeasured((m) => ({ ...m, [row.surface]: e.target.value }))}
                />
                <button className="ghost-btn" onClick={() => void verify({ surface: row.surface } as PrintSheet)}>
                  校验
                </button>
              </div>
            </div>
          ))}

          {result && <div className="notice" style={{ borderColor: 'var(--cyan)', color: '#bfefff' }}>{result}</div>}

          {panels && (
            <div style={{ marginTop: 16 }}>
              <div className="section-title">
                板件出图 <b>{panels.code}</b>
              </div>
              <div className="notice">
                按真实钣金件出图，含 P1–P4 板件四角与红色参考点（门角/把手孔），能 1:1 时自动选大纸。施工先对位再赶平。
              </div>
              {panels.seams?.length ? (
                <div className="notice" style={{ borderColor: 'var(--accent, #6b3fa0)' }}>
                  <b>跨缝拆片</b>：{panels.seams.length} 条缝需要在实车拼缝处对齐
                  {panels.seams.map((seam) => (
                    <div key={seam.code} style={{ fontSize: 12, marginTop: 4 }}>
                      {seam.code}：{seam.panels
                        .map((id) => panels.panels.find((p) => p.panelId === id)?.name ?? id)
                        .join(' ↔ ')}
                      　（{seam.decals.map((d) => d.name).join('、')}　缝两侧 {seam.code}-A / {seam.code}-B 对位）
                    </div>
                  ))}
                  <div style={{ fontSize: 12, marginTop: 4, color: 'var(--text-3)' }}>
                    刀线：洋红虚线（每张图都带 data-layer="cut" 层）　搭接：
                    {panels.panels.find((p) => (p.overlapMm ?? 0) > 0)?.overlapMm ?? 12}mm（紫色斜纹，压在对侧下方）
                  </div>
                </div>
              ) : null}
              {panels.warnings.map((warning) => (
                <div key={warning} className="notice">
                  {warning}
                </div>
              ))}
              {panels.panels.map((sheet) => {
                const form = checks[sheet.panelId] ?? {
                  x: String(sheet.offsetXMm),
                  y: String(sheet.offsetYMm),
                  margin: String(sheet.bleedMm),
                };
                const setForm = (patch: Partial<typeof form>) =>
                  setChecks((prev) => ({ ...prev, [sheet.panelId]: { ...form, ...patch } }));

                return (
                  <div key={sheet.code} className="tile-block">
                    <div className="tile-head">
                      <b>{sheet.name}</b>
                      <span className={sheet.checked ? 'panel-check ok' : 'panel-check'}>
                        {sheet.checked ? '已试贴' : '未试贴'}
                      </span>
                      <span>
                        {sheet.widthMm} × {sheet.heightMm} mm · {sheet.paperKey} ·{' '}
                        {sheet.scale >= 0.999 ? '1:1' : `1:${(1 / sheet.scale).toFixed(1)}`} · 出血 {sheet.bleedMm}mm
                      </span>
                      <a className="text-btn" href={sheet.url} target="_blank" rel="noreferrer">
                        打开
                      </a>
                    </div>

                    <div className="panel-check-form">
                      <label>
                        横偏移
                        <input type="number" step={0.5} value={form.x} onChange={(e) => setForm({ x: e.target.value })} />
                        mm
                      </label>
                      <label>
                        纵偏移
                        <input type="number" step={0.5} value={form.y} onChange={(e) => setForm({ y: e.target.value })} />
                        mm
                      </label>
                      <label>
                        余量
                        <input
                          type="number"
                          step={1}
                          value={form.margin}
                          onChange={(e) => setForm({ margin: e.target.value })}
                        />
                        mm
                      </label>
                      <label className="text-btn" style={{ cursor: 'pointer' }}>
                        {photoBusy === sheet.panelId ? '上传中…' : '上传试贴照片'}
                        <input
                          type="file"
                          accept="image/*"
                          style={{ display: 'none' }}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setPhotoBusy(sheet.panelId);
                            try {
                              const asset = await api.uploadMedia(file);
                              await api.patchPanelCheck(design.id, sheet.panelId, {
                                offsetXMm: Number(form.x) || 0,
                                offsetYMm: Number(form.y) || 0,
                                marginMm: Number(form.margin) || 0,
                                photoUrl: asset.url,
                              });
                              setPanels(await api.printPanels(design.id));
                            } catch (err) {
                              onError((err as Error).message);
                            } finally {
                              setPhotoBusy('');
                            }
                          }}
                        />
                      </label>
                      <button
                        className="ghost-btn"
                        onClick={async () => {
                          try {
                            await api.patchPanelCheck(design.id, sheet.panelId, {
                              offsetXMm: Number(form.x) || 0,
                              offsetYMm: Number(form.y) || 0,
                              marginMm: Number(form.margin) || 0,
                            });
                            setPanels(await api.printPanels(design.id));
                          } catch (err) {
                            onError((err as Error).message);
                          }
                        }}
                      >
                        记录回填
                      </button>
                      <button
                        className="text-btn danger"
                        onClick={async () => {
                          try {
                            await api.clearPanelCheck(design.id, sheet.panelId);
                            setPanels(await api.printPanels(design.id));
                          } catch (err) {
                            onError((err as Error).message);
                          }
                        }}
                      >
                        清除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {bakes.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div className="section-title">
                整版烘焙图 <b>含车漆 / 包覆 / 贴花</b>
              </div>
              <div className="notice">
                每个语义面按正交视角渲染成 1:1 平面图（当前 40dpi，用于核对与示意）。点图片另存；打印店只收栅格图时可直接给这份。
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                <a className="ghost-btn" href="https://patchyimageeditor.com" target="_blank" rel="noreferrer">
                  在 Patchy 中精修（新标签）
                </a>
                <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                  把上面这张烘焙图拖进 Patchy 编辑 → 导出 PNG → 回到「素材中心」勾「满幅」贴回本面
                </span>
              </div>
              <div className="media-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
                {bakes.map((bake) => (
                  <a
                    key={bake.surface}
                    className="media-card"
                    href={bake.url}
                    download={`${design.name}-${bake.surface}-1to1.png`}
                  >
                    <img src={bake.url} alt={bake.surface} />
                    <div className="media-meta">
                      <span>{SURFACE_LABELS[bake.surface as keyof typeof SURFACE_LABELS] ?? bake.surface}</span>
                      <span style={{ color: 'var(--text-3)' }}>
                        {bake.pxW}×{bake.pxH}
                      </span>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )}

          {tiled && (
            <div style={{ marginTop: 16 }}>
              <div className="section-title">
                1:1 分块打印包 <b>{tiled.code}</b>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <button className="primary-btn" onClick={() => void printAllPages()}>
                  打印全部页（另存 PDF）
                </button>
                <span style={{ fontSize: 11, color: 'var(--text-3)', alignSelf: 'center' }}>
                  打开打印面板后选「另存为 PDF」，得到 {tiled.surfaces.reduce((n, s) => n + s.tiles.length, 0)} 页
                  {tiled.paper} 文档
                </span>
              </div>
              <div className="notice">
                按 100% 逐页打印后，按 <b>R行 C列</b> 拼接，相邻页保留 {tiled.surfaces[0]?.overlapMm ?? 15}mm 重叠；
                每页四角有对位十字，蓝色十字为定位锚点，A–B 间距仍用于比例校验。
              </div>
              {tiled.warnings.map((w) => (
                <div key={w} className="notice">
                  {w}
                </div>
              ))}

              {tiled.surfaces.map((sheet) => (
                <div key={sheet.surface} className="tile-block">
                  <div className="tile-head">
                    <b>{sheet.surfaceLabel}</b>
                    <span>
                      {sheet.realWidthMm} × {sheet.realHeightMm} mm
                      {sheet.deviceScale !== 1 && (
                        <>
                          {' '}
                          → 出图 {sheet.outputWidthMm} × {sheet.outputHeightMm} mm（设备补偿 ×{sheet.deviceScale}）
                        </>
                      )}
                      {' · '}
                      {sheet.cols}×{sheet.rows} 页 · 单页 {sheet.tileWidthMm}×{sheet.tileHeightMm} mm
                    </span>
                  </div>
                  <div className="tile-grid">
                    {sheet.tiles.map((tile) => (
                      <a key={tile.code} className="tile-link" href={tile.url} target="_blank" rel="noreferrer">
                        R{tile.row + 1}C{tile.col + 1}
                      </a>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="calib" style={{ marginTop: 20 }}>
            <div className="calib-head">
              <b>卷材排版</b>
              <span>
                卷宽
                <input
                  type="number"
                  min={300}
                  max={5000}
                  value={rollWidth}
                  onChange={(e) => setRollWidth(Number(e.target.value) || 1520)}
                  style={{ width: 70 }}
                />
                mm
              </span>
              <button
                className="text-btn"
                onClick={async () => {
                  try {
                    // 走任务队列：提交即返回，下面轮询到完成再显示结果
                    const { job } = await api.enqueueJob({
                      type: 'nest',
                      designId: design.id,
                      params: { rollWidthMm: rollWidth, gapMm: 20 },
                    });
                    setNest(null);
                    onError(`已加入队列（${job.id.slice(0, 10)}）`);
                    const poll = window.setInterval(async () => {
                      try {
                        const current = await api.getJob(job.id);
                        if (current.status === 'done' && current.result?.data) {
                          window.clearInterval(poll);
                          setNest(current.result.data as Awaited<ReturnType<typeof api.printNest>>);
                        } else if (current.status === 'error' || current.status === 'canceled') {
                          window.clearInterval(poll);
                          onError(current.error ?? '任务已取消');
                        }
                      } catch {
                        window.clearInterval(poll);
                      }
                    }, 700);
                  } catch (err) {
                    onError((err as Error).message);
                  }
                }}
              >
                提交排版任务
              </button>
            </div>
            {nest ? (
              <div style={{ fontSize: 12, lineHeight: 1.9 }}>
                用料 <b>{nest.rollLengthMm}mm</b>（约 {(nest.rollLengthMm / 1000).toFixed(2)}m）　利用率{' '}
                <b>{Math.round(nest.utilization * 100)}%</b>　间隙 {nest.gapMm}mm
                <div style={{ color: 'var(--text-3)' }}>
                  {nest.pieces.map((p) => `${p.name} ${p.width}×${p.height}`).join('　')}
                </div>
                <a href={nest.url} target="_blank" rel="noreferrer">
                  打开排版图
                </a>
                {nest.warnings.map((w) => (
                  <div key={w} style={{ color: 'var(--danger, #d33)' }}>
                    {w}
                  </div>
                ))}
              </div>
            ) : (
              <p className="hint" style={{ fontSize: 12 }}>
                按门店卷宽把板件排到一卷上，给出用料长度与排版图；片间距固定 20mm。
              </p>
            )}
          </div>

          <div className="calib" style={{ marginTop: 16 }}>
            <div className="calib-head">
              <b>门店色样</b>
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>打样后记录材料/色号，供门店与客户确认</span>
            </div>
            {(design.colorSamples ?? []).map((sample) => (
              <div key={sample.id} style={{ display: 'flex', gap: 8, fontSize: 12, alignItems: 'center', marginTop: 4 }}>
                <b>{sample.material || '未填材料'}</b>
                <span>{sample.code}</span>
                <span style={{ color: 'var(--text-3)' }}>{sample.note}</span>
                <button
                  className="text-btn"
                  style={{ marginLeft: 'auto' }}
                  onClick={async () => {
                    try {
                      const updated = await api.removeColorSample(design.id, sample.id);
                      onDesign(updated);
                    } catch (err) {
                      onError((err as Error).message);
                    }
                  }}
                >
                  删除
                </button>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              <input
                placeholder="材料（如 3M 2080）"
                value={sampleDraft.material}
                onChange={(e) => setSampleDraft({ ...sampleDraft, material: e.target.value })}
                style={{ width: 150 }}
              />
              <input
                placeholder="色号 / 打样编号"
                value={sampleDraft.code}
                onChange={(e) => setSampleDraft({ ...sampleDraft, code: e.target.value })}
                style={{ width: 130 }}
              />
              <input
                placeholder="备注（色差、覆膜…）"
                value={sampleDraft.note}
                onChange={(e) => setSampleDraft({ ...sampleDraft, note: e.target.value })}
                style={{ flex: 1, minWidth: 120 }}
              />
              <button
                className="text-btn"
                onClick={async () => {
                  if (!sampleDraft.material && !sampleDraft.code) {
                    onError('至少填材料或色号');
                    return;
                  }
                  try {
                    const res = await api.addColorSample(design.id, sampleDraft);
                    onDesign(res.design);
                    setSampleDraft({ material: '', code: '', note: '' });
                  } catch (err) {
                    onError((err as Error).message);
                  }
                }}
              >
                记录色样
              </button>
            </div>
          </div>

          {manifest && (
            <div style={{ marginTop: 14 }}>
              <div className="section-title">
                本次打印包 <b>{manifest.code}</b>
              </div>
              {manifest.warnings.map((w) => (
                <div key={w} className="notice">
                  {w}
                </div>
              ))}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {manifest.sheets.map((sheet) => (
                  <a key={sheet.code} className="ghost-btn" href={sheet.url} target="_blank" rel="noreferrer">
                    打开 {sheet.surfaceLabel} 模板（{sheet.paper} · {sheet.anchorSpacingMm}mm）
                  </a>
                ))}
              </div>
              <div style={{ marginTop: 10, fontSize: 11, color: 'var(--text-3)', lineHeight: 1.7 }}>
                浏览器打开 SVG 后按 ⌘P / Ctrl+P，选择「实际大小 / 100%」，关闭「适应页面」再打印或存为 PDF。
              </div>
            </div>
          )}
        </div>

        <div className="modal-foot">
          <span style={{ fontSize: 11, color: 'var(--text-3)', marginRight: 'auto' }}>
            校验记录：{design.print.verifiedAt ? new Date(design.print.verifiedAt).toLocaleString('zh-CN') : '尚未校验'}
            {design.print.measuredMm ? ` · 实测 ${design.print.measuredMm}mm / 理论 ${design.print.expectedMm}mm` : ''}
          </span>
          <button className="ghost-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}