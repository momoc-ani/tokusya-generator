import { useEffect, useState } from 'react';
import { SURFACE_LABELS, type DesignDoc, type PrintManifest, type PrintSheet, type SurfaceId } from '@tokusya/shared';
import { api } from '../api';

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
  onDesign: (design: DesignDoc) => void;
  onClose: () => void;
  onError: (message: string) => void;
}

export function PrintModal({ design, onDesign, onClose, onError }: Props) {
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [manifest, setManifest] = useState<PrintManifest | null>(null);
  const [tiled, setTiled] = useState<Awaited<ReturnType<typeof api.printTiles>> | null>(null);
  const [tilePaper, setTilePaper] = useState<'A3' | 'A2' | 'A1' | 'A0'>('A1');
  const [busy, setBusy] = useState(false);
  const [measured, setMeasured] = useState<Record<string, string>>({});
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
          <button className="primary-btn" onClick={() => void exportSheets()} disabled={busy}>
            {busy ? <span className="spin" /> : '导出缩放模板'}
          </button>
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body">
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

          {tiled && (
            <div style={{ marginTop: 16 }}>
              <div className="section-title">
                1:1 分块打印包 <b>{tiled.code}</b>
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
                      {sheet.realWidthMm} × {sheet.realHeightMm} mm · {sheet.cols}×{sheet.rows} 页 · 单页{' '}
                      {sheet.tileWidthMm}×{sheet.tileHeightMm} mm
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