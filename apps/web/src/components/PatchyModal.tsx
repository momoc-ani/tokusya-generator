import { useState } from 'react';
import { SURFACE_LABELS, type DesignDoc, type SurfaceId } from '@tokusya/shared';
import type { CarStudio } from '../studio/CarStudio';

interface Props {
  design: DesignDoc;
  studio: CarStudio | null;
  onClose: () => void;
  onError: (message: string) => void;
}

const SURFACES: SurfaceId[] = ['hood', 'roof', 'left', 'right', 'front', 'rear'];

/**
 * Patchy 网页版精修：iframe 直接嵌 rtsoft.com/patchy（已确认无嵌入限制）。
 * 105MB WASM，首次加载较慢；无打印能力，CMYK 仅作证明。
 */
export function PatchyModal({ design, studio, onClose, onError }: Props) {
  const [surface, setSurface] = useState<SurfaceId>('hood');
  const [baked, setBaked] = useState<{ url: string; pxW: number; pxH: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const bake = async () => {
    if (!studio) {
      onError('3D 场景尚未就绪');
      return;
    }
    setBusy(true);
    try {
      const result = await studio.bakeSurface(surface, 40, design.paint.color);
      if (!result) {
        onError('该面还没有可烘焙的内容');
        return;
      }
      setBaked({ url: result.dataUrl, pxW: result.pxW, pxH: result.pxH });
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal patchy-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Patchy 精修</h2>
          <span className="pill">网页版 · MIT · 本地渲染</span>
          <div className="spacer" />
          <a className="text-btn" href="https://rtsoft.com/patchy/" target="_blank" rel="noreferrer">
            新标签打开
          </a>
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="patchy-body">
          <aside className="patchy-rail">
            <div className="section-title">1. 烘焙要修的图</div>
            <select value={surface} onChange={(e) => setSurface(e.target.value as SurfaceId)}>
              {SURFACES.map((s) => (
                <option key={s} value={s}>
                  {SURFACE_LABELS[s]}
                </option>
              ))}
            </select>
            <button className="primary-btn" style={{ width: '100%', marginTop: 8 }} onClick={() => void bake()} disabled={busy}>
              {busy ? <span className="spin" /> : '烘焙当前面'}
            </button>

            {baked && (
              <>
                <a className="patchy-thumb" href={baked.url} download={`${design.name}-${surface}.png`}>
                  <img src={baked.url} alt={surface} />
                </a>
                <div className="patchy-meta">
                  {baked.pxW} × {baked.pxH} px · 点图下载
                </div>
              </>
            )}

            <div className="section-title" style={{ marginTop: 14 }}>
              2. 在右侧编辑
            </div>
            <ol className="patchy-steps">
              <li>把下载的 PNG 拖进右侧 Patchy 窗口</li>
              <li>用它的画笔/图层/滤镜修图</li>
              <li>File → Export 导出 PNG</li>
              <li>回到「素材中心」勾「满幅」贴回本面</li>
            </ol>

            <div className="notice" style={{ marginTop: 12 }}>
              首次加载约 105MB WASM，会慢；数据只在本地浏览器里处理，不上传。网页版无打印，CMYK 只能预览。
            </div>
          </aside>

          <div className="patchy-frame patchy-fallback">
            <div className="patchy-card">
              <h3>Patchy 网页版无法内嵌</h3>
              <p>
                它需要 <code>cross-origin isolation</code>（COOP + COEP），而父页一旦开启 COEP，
                跨域 iframe 又要求对方返回 <code>Cross-Origin-Resource-Policy</code>，rtsoft.com 没有给。
                两个条件无法同时满足，只能作为独立页面打开。
              </p>
              <p>
                另外实测到 rtsoft.com 的下载速度约 <b>31 KB/s</b>，而网页版需要
                <b> 105MB wasm + 84MB data</b>，首次打开基本不可用；镜像到本地也不现实。
              </p>

              <div className="patchy-actions">
                <a className="primary-btn" href="https://rtsoft.com/patchy/" target="_blank" rel="noreferrer">
                  新标签打开网页版
                </a>
                <a className="ghost-btn" href="https://github.com/SethRobinson/Patchy/releases" target="_blank" rel="noreferrer">
                  下载桌面版（推荐）
                </a>
              </div>

              <div className="notice" style={{ marginTop: 14 }}>
                桌面版才有打印、CMYK 导出和 MCP（可让 AI agent 直接驱动它修图）。
                网页版只适合临时改一改，而且数据不出浏览器。
              </div>

              <h4>推荐流程</h4>
              <ol className="patchy-steps" style={{ marginTop: 6 }}>
                <li>左侧「烘焙当前面」→ 点缩略图下载 PNG</li>
                <li>在 Patchy（桌面版优先）里打开这张图，用图层/蒙版/滤镜精修</li>
                <li>导出 PNG → 回到「素材中心」勾「满幅」贴回本面</li>
                <li>再走打印校验出 1:1 分块与多页 PDF</li>
              </ol>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}