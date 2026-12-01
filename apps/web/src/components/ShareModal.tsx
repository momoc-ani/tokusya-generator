import { useEffect, useState } from 'react';
import { SURFACE_LABELS, describeAnchor, type CommentAnchor } from '@tokusya/shared';
import { api, type DesignCommentLinks, type ShareLink } from '../api';

interface Props {
  designId: string;
  designName: string;
  onClose: () => void;
  onError: (message: string) => void;
  /** 点批注 → 工作台把机位转到该位置 */
  onFocus: (anchor: CommentAnchor) => void;
  comments: DesignCommentLinks | null;
}

const EXPIRY_OPTIONS: Array<{ label: string; days: number | null }> = [
  { label: '长期有效', days: null },
  { label: '7 天', days: 7 },
  { label: '30 天', days: 30 },
];

/** 分享链接管理：生成 / 复制 / 撤销。链接指向只读页 /s/<token> */
export function ShareModal({ designId, designName, onClose, onError, onFocus, comments }: Props) {
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [days, setDays] = useState<number | null>(null);
  const [allowComments, setAllowComments] = useState(true);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      setLinks(await api.listShares(designId));
    } catch (err) {
      onError((err as Error).message);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designId]);

  const create = async () => {
    setBusy(true);
    try {
      await api.createShare(designId, { title: designName, expiresInDays: days, allowComments });
      await refresh();
      onError('分享链接已就绪，把地址发给客户或门店即可');
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: string) => {
    try {
      await api.revokeShare(token);
      await refresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const copy = async (link: ShareLink) => {
    const url = `${window.location.origin}${link.path}`;
    try {
      await navigator.clipboard.writeText(url);
      onError('链接已复制');
    } catch {
      onError(`复制失败，请手动选中：${url}`);
    }
  };

  const active = links.filter((l) => l.active);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal share-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>分享与协作</h2>
          <span className="pill">{active.length} 个有效链接</span>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <p className="share-hint" style={{ marginTop: 0 }}>
            收到链接的人不需要账号：能看 3D 效果、各面出图尺寸，并可留批注。设计稿只有你能改。
          </p>

          <div className="field-row" style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '12px 0' }}>
            <select value={String(days)} onChange={(e) => setDays(e.target.value === 'null' ? null : Number(e.target.value))}>
              {EXPIRY_OPTIONS.map((opt) => (
                <option key={opt.label} value={String(opt.days)}>
                  {opt.label}
                </option>
              ))}
            </select>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={allowComments} onChange={(e) => setAllowComments(e.target.checked)} />
              允许批注
            </label>
            <div className="spacer" style={{ flex: 1 }} />
            <button className="primary-btn" onClick={create} disabled={busy}>
              {busy ? '生成中…' : active.length ? '更新链接' : '生成链接'}
            </button>
          </div>

          {links.length === 0 && <p className="share-hint">还没有分享链接。</p>}

          {links.map((link) => (
            <div key={link.token} className={`share-row ${link.active ? '' : 'share-dead'}`}>
              <div className="share-link" title={`${window.location.origin}${link.path}`}>
                {window.location.origin}
                {link.path}
              </div>
              <span className="share-meta">
                {link.active ? (link.daysLeft === -1 ? '长期' : `剩 ${link.daysLeft} 天`) : '已失效'}
                {link.allowComments ? ' · 可批注' : ' · 只读'}
              </span>
              {link.active && (
                <>
                  <button className="ghost-btn" onClick={() => copy(link)}>
                    复制
                  </button>
                  <button className="ghost-btn" onClick={() => revoke(link.token)}>
                    撤销
                  </button>
                </>
              )}
            </div>
          ))}
        </div>

        <div className="modal-head" style={{ borderTop: '1px solid var(--line-soft)' }}>
          <h2>客户批注</h2>
          <span className="pill">{comments?.total ?? 0} 条</span>
        </div>

        <div className="modal-body">
          {!comments || comments.total === 0 ? (
            <p className="share-hint" style={{ marginTop: 0 }}>
              还没有批注。客户在分享页点车身留下批注后，会按位置列在这里，编号与车身上的粉色标记一致。
            </p>
          ) : (
            comments.links.map((link) => (
              <div key={link.token} style={{ marginBottom: 12 }}>
                <p className="share-hint" style={{ margin: '0 0 6px' }}>
                  {link.title} · {link.active ? (link.daysLeft === -1 ? '长期' : `剩 ${link.daysLeft} 天`) : '已失效'}
                </p>
                <ul className="share-comments">
                  {link.comments.map((c) => (
                    <li key={c.id}>
                      <b>
                        {c.index}. {c.author}
                      </b>
                      <span className="share-time">{new Date(c.createdAt).toLocaleString('zh-CN')}</span>
                      {c.anchor && (
                        <span className="share-anchor">
                          {describeAnchor(c.anchor, SURFACE_LABELS[c.anchor.surface])}
                        </span>
                      )}
                      <p>{c.body}</p>
                      {c.anchor && (
                        <button className="ghost-btn" onClick={() => onFocus(c.anchor!)}>
                          在车模上定位
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
