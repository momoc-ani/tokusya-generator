import { useState } from 'react';
import type { ConversationSummary } from '@tokusya/shared';

interface Props {
  conversations: ConversationSummary[];
  currentId: string;
  onOpen: (id: string) => void;
  onCreate: () => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  return `${Math.floor(hour / 24)} 天前`;
}

/** 会话库：每张卡片带车模缩略图、车型尺寸、贴花数与版本号 */
export function ConversationsModal({ conversations, currentId, onOpen, onCreate, onDelete, onClose }: Props) {
  const [busy, setBusy] = useState(false);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>会话</h2>
          <span className="pill">{conversations.length} 个设计对话</span>
          <div className="spacer" />
          <button
            className="primary-btn"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onCreate();
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <span className="spin" /> : '＋ 新建会话'}
          </button>
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="conv-grid">
            {conversations.map((conv) => (
              <div
                key={conv.id}
                className={`conv-card ${conv.id === currentId ? 'active' : ''}`}
                onClick={() => onOpen(conv.id)}
              >
                <div className="conv-thumb">
                  {conv.thumbnailUrl ? (
                    <img src={conv.thumbnailUrl} alt={conv.title} />
                  ) : (
                    <div className="conv-thumb-empty">
                      <span>{conv.vehicleName}</span>
                      <small>暂无预览</small>
                    </div>
                  )}
                  {conv.id === currentId && <span className="conv-current">当前</span>}
                </div>

                <div className="conv-body">
                  <div className="conv-title">{conv.title}</div>
                  <div className="conv-vehicle">
                    {conv.vehicleName}
                    {conv.demoOnly && <span className="pill bad">演示</span>}
                  </div>
                  {conv.dimensions && (
                    <div className="conv-dims">
                      {conv.dimensions.length} × {conv.dimensions.width} × {conv.dimensions.height} mm · 轴距{' '}
                      {conv.dimensions.wheelbase}
                    </div>
                  )}
                  <div className="conv-stats">
                    <span>{conv.decalCount} 贴花</span>
                    <span>{conv.wrapEnabled ? '整版包覆' : '单色漆'}</span>
                    <span>第 {conv.versionSeq} 版</span>
                    <span>{conv.messageCount} 条消息</span>
                  </div>
                  <div className="conv-foot">
                    <span>{timeAgo(conv.updatedAt)}</span>
                    <button
                      className="text-btn danger"
                      onClick={async (e) => {
                        e.stopPropagation();
                        await onDelete(conv.id);
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              </div>
            ))}

            {conversations.length === 0 && <div className="empty">还没有会话，点右上角新建</div>}
          </div>
        </div>
      </div>
    </div>
  );
}