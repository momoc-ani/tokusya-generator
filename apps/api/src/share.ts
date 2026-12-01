import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { clampAnchorCoord, type SurfaceId } from '@tokusya/shared';
import { DATA_DIR } from './store';

/**
 * 分享链接：只读快照 + 轻量批注。
 * token 走 URL 路径（/s/<token>），不可猜（12 字节 base64url），可撤销、可设过期。
 */

export type ShareRecord = {
  token: string;
  designId: string;
  title: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  allowComments: boolean;
};

export type ShareComment = {
  id: string;
  token: string;
  author: string;
  body: string;
  createdAt: string;
  anchor?: { surface: SurfaceId; u: number; v: number };
};

/* ---------------------------------- 纯函数 --------------------------------- */

export function createShareToken(): string {
  return crypto.randomBytes(12).toString('base64url');
}

/** 过期判定：撤销优先，其次过期；无过期时间视为长期有效 */
export function isShareActive(record: ShareRecord, now: Date = new Date()): boolean {
  if (record.revokedAt) return false;
  if (!record.expiresAt) return true;
  return new Date(record.expiresAt).getTime() > now.getTime();
}

/** 剩余有效天数（向下取整，已过期/撤销返回 0） */
export function shareDaysLeft(record: ShareRecord, now: Date = new Date()): number {
  if (!isShareActive(record, now)) return 0;
  if (!record.expiresAt) return -1; // -1 = 长期
  const ms = new Date(record.expiresAt).getTime() - now.getTime();
  return Math.max(0, Math.floor(ms / 86_400_000));
}

export function normalizeExpiry(days: number | null | undefined, now: Date = new Date()): string | null {
  if (days === null || days === undefined) return null;
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(now.getTime() + Math.min(days, 365) * 86_400_000).toISOString();
}

/** 标题兜底：空标题用设计名，再空用「未命名设计稿」 */
export function shareTitle(title: string | undefined, designName: string | undefined): string {
  const t = (title ?? '').trim();
  if (t) return t.slice(0, 60);
  const n = (designName ?? '').trim();
  return n ? n.slice(0, 60) : '未命名设计稿';
}

export function sharePath(token: string): string {
  return `/s/${token}`;
}

/** 批注字数限制，避免把大段文本塞进分享页 */
export function clampComment(body: string): string {
  return body.trim().slice(0, 500);
}

/* ---------------------------------- 存储 ---------------------------------- */

type ShareFile = { shares: ShareRecord[]; comments: ShareComment[] };

export type ShareStore = ReturnType<typeof makeShareStore>;

export function makeShareStore(dir: string = DATA_DIR) {
  const file = path.join(dir, 'shares.json');

  const read = (): ShareFile => {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ShareFile>;
      return { shares: raw.shares ?? [], comments: raw.comments ?? [] };
    } catch {
      return { shares: [], comments: [] };
    }
  };

  const write = (data: ShareFile) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  };

  return {
    /** 同一设计稿重复分享时复用未撤销、未过期的链接，避免一堆废链接 */
    create(
      designId: string,
      opts: { title?: string; designName?: string; expiresInDays?: number | null; allowComments?: boolean } = {},
      now: Date = new Date(),
    ): ShareRecord {
      const data = read();
      const alive = data.shares.find((s) => s.designId === designId && isShareActive(s, now));
      const title = shareTitle(opts.title, opts.designName);
      if (alive) {
        if (opts.title || opts.allowComments !== undefined) {
          alive.title = title;
          if (opts.allowComments !== undefined) alive.allowComments = opts.allowComments;
          write(data);
        }
        return alive;
      }
      const record: ShareRecord = {
        token: createShareToken(),
        designId,
        title,
        createdAt: now.toISOString(),
        expiresAt: normalizeExpiry(opts.expiresInDays, now),
        revokedAt: null,
        allowComments: opts.allowComments ?? true,
      };
      data.shares.push(record);
      write(data);
      return record;
    },

    listByDesign(designId: string, now: Date = new Date()): (ShareRecord & { active: boolean; daysLeft: number })[] {
      return read()
        .shares.filter((s) => s.designId === designId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((s) => ({ ...s, active: isShareActive(s, now), daysLeft: shareDaysLeft(s, now) }));
    },

    find(token: string): ShareRecord | null {
      return read().shares.find((s) => s.token === token) ?? null;
    },

    revoke(token: string, now: Date = new Date()): boolean {
      const data = read();
      const rec = data.shares.find((s) => s.token === token);
      if (!rec) return false;
      if (!rec.revokedAt) rec.revokedAt = now.toISOString();
      write(data);
      return true;
    },

    addComment(token: string, input: { author?: string; body: string; anchor?: ShareComment['anchor'] }, now: Date = new Date()) {
      const body = clampComment(input.body);
      if (!body) return null;
      const data = read();
      const comment: ShareComment = {
        id: 'cmt_' + crypto.randomBytes(6).toString('hex'),
        token,
        author: (input.author ?? '').trim().slice(0, 24) || '访客',
        body,
        createdAt: now.toISOString(),
        anchor: input.anchor
          ? { surface: input.anchor.surface, u: clampAnchorCoord(input.anchor.u), v: clampAnchorCoord(input.anchor.v) }
          : undefined,
      };
      data.comments.push(comment);
      write(data);
      return comment;
    },

    listComments(token: string): ShareComment[] {
      return read()
        .comments.filter((c) => c.token === token)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
  };
}

export const shareStore = makeShareStore();
