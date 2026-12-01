import { useEffect, useMemo, useState } from 'react';
import { SURFACE_LABELS, describeAnchor, sortAnchored, type CommentAnchor, type DesignDoc } from '@tokusya/shared';
import type { CarStudio } from '../studio/CarStudio';
import { api, type ShareComment, type ShareView as ShareViewData } from '../api';
import { findVehicle, useVehicles } from '../vehicles';
import { Stage } from './Stage';

const AUTHOR_KEY = 'tokusya.shareAuthor';

/**
 * 只读分享页：客户/门店打开链接即可看车、看打印面尺寸、留批注。
 * 不接编辑态（无设计稿 PATCH、无对话、无供应商配置）。
 */
export function ShareView({ token }: { token: string }) {
  const [data, setData] = useState<ShareViewData | null>(null);
  const [error, setError] = useState('');
  const [comments, setComments] = useState<ShareComment[]>([]);
  const [author, setAuthor] = useState(() => localStorage.getItem(AUTHOR_KEY) ?? '');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [studio, setStudio] = useState<CarStudio | null>(null);
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState<CommentAnchor | null>(null);
  const { vehicles } = useVehicles();

  useEffect(() => {
    let alive = true;
    api
      .share(token)
      .then((res) => {
        if (!alive) return;
        setData(res);
        setComments(res.comments);
        document.title = `${res.share.title} · 痛车方案`;
      })
      .catch((err) => alive && setError((err as Error).message));
    return () => {
      alive = false;
    };
  }, [token]);

  const vehicle = useMemo(
    () => (data ? findVehicle(vehicles, data.vehicle.id) : null),
    [data, vehicles],
  );

  const dims = data?.vehicle.dimensions;

  /** 列表与车身标记共用一套顺序：带位置的按面从上到下，没位置的垫底 */
  const ordered = useMemo(() => sortAnchored(comments), [comments]);

  useEffect(() => {
    if (!studio) return;
    const pins = ordered
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.anchor)
      .map(({ c, i }) => ({ surface: c.anchor!.surface, u: c.anchor!.u, v: c.anchor!.v, index: i + 1 }));
    studio.applyCommentPins(pins);
  }, [studio, ordered]);

  const submit = async () => {
    if (!data || !draft.trim() || sending) return;
    setSending(true);
    try {
      localStorage.setItem(AUTHOR_KEY, author.trim());
      const comment = await api.addShareComment(token, { author: author.trim(), body: draft });
      setComments((prev) => [...prev, comment]);
      setDraft('');
      setPending(null);
      setPicking(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  if (error && !data) {
    return (
      <div className="share-page share-fail">
        <h1>链接打不开</h1>
        <p>{error}</p>
        <p className="share-hint">链接可能已过期或被撤销，请向店家重新索取。</p>
      </div>
    );
  }

  if (!data || !vehicle) {
    return (
      <div className="share-page share-fail">
        <p>加载中…</p>
      </div>
    );
  }

  const design: DesignDoc = data.design;
  const lifetime = data.share.daysLeft < 0 ? '长期有效' : `剩 ${data.share.daysLeft} 天`;

  return (
    <div className="share-page">
      <header className="share-head">
        <div>
          <h1>{data.share.title}</h1>
          <p className="share-sub">
            {data.vehicle.name}
            {dims ? ` · ${Math.round(dims.length)}×${Math.round(dims.width)}×${Math.round(dims.height)}mm` : ''} · {lifetime}
          </p>
        </div>
        <span className="pill">只读预览</span>
      </header>

      <div className="share-stage">
        <Stage
          design={design}
          vehicle={vehicle}
          onStudio={setStudio}
          onCameraChange={() => {}}
          showAnchors={false}
          showGrid={false}
        />
        {picking && (
          <div
            className="share-pick-layer"
            onClick={(e) => {
              const hit = studio?.anchorFromScreen(e.clientX, e.clientY);
              if (hit) {
                setPending(hit);
                setPicking(false);
              } else {
                setError('这一下没点到车身，再试一次（避开玻璃和地面）');
              }
            }}
          />
        )}
      </div>

      <div className="share-pick-bar">
        {picking ? (
          <span>在车身上点一下要批注的位置…</span>
        ) : pending ? (
          <span>
            已锚定：<b>{describeAnchor(pending, SURFACE_LABELS[pending.surface])}</b>
          </span>
        ) : (
          <span className="share-hint">想指定位置？点「在车身上选位置」再点车。</span>
        )}
        {!picking && (
          <button className="ghost-btn" onClick={() => { setPicking(true); setError(''); }}>
            {pending ? '重新选位置' : '在车身上选位置'}
          </button>
        )}
        {pending && !picking && (
          <button className="ghost-btn" onClick={() => setPending(null)}>
            清除
          </button>
        )}
      </div>

      <section className="share-block">
        <h2>打印面</h2>
        <table className="share-table">
          <thead>
            <tr>
              <th>面</th>
              <th>出图尺寸</th>
              <th>贴花</th>
            </tr>
          </thead>
          <tbody>
            {data.preview.map((row) => (
              <tr key={row.surface}>
                <td>{row.surfaceLabel}</td>
                <td>
                  {row.realWidthMm}×{row.realHeightMm}mm
                </td>
                <td>{row.decalCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="share-hint">
          出血 {data.print.bleedMm}mm · 搭接 {data.print.seamOverlapMm}mm · 拉伸补偿 {data.print.materialStretchPct}% ·
          最终以门店实测版型为准
        </p>
      </section>

      <section className="share-block">
        <h2>批注 {comments.length > 0 && <span className="pill">{comments.length}</span>}</h2>
        {comments.length === 0 && <p className="share-hint">还没有批注。</p>}
        <ul className="share-comments">
          {ordered.map((c, i) => (
            <li key={c.id}>
              <b>{i + 1}. {c.author}</b>
              <span className="share-time">{new Date(c.createdAt).toLocaleString('zh-CN')}</span>
              {c.anchor && (
                <span className="share-anchor">
                  {describeAnchor(c.anchor, SURFACE_LABELS[c.anchor.surface] ?? c.anchor.surface)}
                </span>
              )}
              <p>{c.body}</p>
            </li>
          ))}
        </ul>

        {data.share.allowComments ? (
          <div className="share-form">
            <input
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="你的名字（选填）"
              maxLength={24}
            />
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={pending ? '说说这个位置怎么改，例如「角色再往后 2cm」' : '想改哪里？例如「前门角色再往后 2cm」'}
              maxLength={500}
              rows={3}
            />
            <button className="primary-btn" onClick={submit} disabled={!draft.trim() || sending}>
              {sending ? '发送中…' : '留下批注'}
            </button>
          </div>
        ) : (
          <p className="share-hint">该分享未开放批注。</p>
        )}
        {error && <p className="share-error">{error}</p>}
      </section>
    </div>
  );
}
