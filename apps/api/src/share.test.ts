import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clampComment,
  isShareActive,
  makeShareStore,
  normalizeExpiry,
  shareDaysLeft,
  sharePath,
  shareTitle,
  type ShareRecord,
} from './share';

const rec = (patch: Partial<ShareRecord> = {}): ShareRecord => ({
  token: 'tok',
  designId: 'd1',
  title: 't',
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: null,
  revokedAt: null,
  allowComments: true,
  ...patch,
});

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokusya-share-'));
  return { dir, store: makeShareStore(dir) };
}

describe('分享链接有效性', () => {
  it('无过期时间视为长期有效', () => {
    expect(isShareActive(rec(), new Date('2030-01-01T00:00:00Z'))).toBe(true);
    expect(shareDaysLeft(rec(), new Date('2030-01-01T00:00:00Z'))).toBe(-1);
  });

  it('撤销优先于过期：即使未到期也失效', () => {
    const now = new Date('2026-01-02T00:00:00Z');
    expect(isShareActive(rec({ revokedAt: now.toISOString() }), now)).toBe(false);
    expect(shareDaysLeft(rec({ revokedAt: now.toISOString() }), now)).toBe(0);
  });

  it('过期后失效，临界点（正好到期）判为失效', () => {
    const expiresAt = '2026-01-08T00:00:00.000Z';
    expect(isShareActive(rec({ expiresAt }), new Date('2026-01-07T23:59:59Z'))).toBe(true);
    expect(isShareActive(rec({ expiresAt }), new Date('2026-01-08T00:00:00Z'))).toBe(false);
    expect(shareDaysLeft(rec({ expiresAt }), new Date('2026-01-07T23:59:59Z'))).toBe(0);
  });

  it('过期天数归一：<=0 或非法值当长期，上限 365 天', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(normalizeExpiry(0, now)).toBeNull();
    expect(normalizeExpiry(-3, now)).toBeNull();
    expect(normalizeExpiry(Number.NaN, now)).toBeNull();
    expect(normalizeExpiry(7, now)).toBe('2026-01-08T00:00:00.000Z');
    expect(normalizeExpiry(9999, now)).toBe('2027-01-01T00:00:00.000Z');
  });

  it('标题兜底顺序：显式标题 > 设计名 > 未命名', () => {
    expect(shareTitle('  ', ' 遐蝶痛车 ')).toBe('遐蝶痛车');
    expect(shareTitle('客户确认稿', '遐蝶痛车')).toBe('客户确认稿');
    expect(shareTitle(undefined, undefined)).toBe('未命名设计稿');
    expect(shareTitle('长'.repeat(80), 'x')).toHaveLength(60);
  });

  it('批注裁剪：去首尾空白、超长截断、空白返回空串', () => {
    expect(clampComment('  改一下前门位置  ')).toBe('改一下前门位置');
    expect(clampComment('字'.repeat(900))).toHaveLength(500);
    expect(clampComment('   ')).toBe('');
  });

  it('分享路径固定在 /s/ 下', () => {
    expect(sharePath('abc')).toBe('/s/abc');
  });
});

describe('分享存储', () => {
  it('同一设计稿复用未撤销的链接，不重复发新 token', () => {
    const { store } = tmpStore();
    const a = store.create('d1', { designName: '遐蝶' });
    const b = store.create('d1', { designName: '遐蝶' });
    expect(b.token).toBe(a.token);
    expect(store.listByDesign('d1')).toHaveLength(1);
  });

  it('撤销后再分享会发新链接，老链接保持失效', () => {
    const { store } = tmpStore();
    const a = store.create('d1', { designName: '遐蝶' });
    expect(store.revoke(a.token)).toBe(true);
    expect(isShareActive(store.find(a.token)!)).toBe(false);
    const b = store.create('d1', { designName: '遐蝶' });
    expect(b.token).not.toBe(a.token);
    expect(store.find(a.token)).toBeTruthy();
    expect(store.listByDesign('d1')).toHaveLength(2);
    expect(store.listByDesign('d1').filter((s) => s.active)).toHaveLength(1);
  });

  it('token 不可猜：12 字节 base64url，两条互不相同', () => {
    const { store } = tmpStore();
    const a = store.create('d1', {});
    const b = store.create('d2', {});
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(a.token).not.toBe(b.token);
  });

  it('批注按时间正序返回，空内容被拒绝', () => {
    const { store } = tmpStore();
    const s = store.create('d1', {});
    expect(store.addComment(s.token, { body: '   ' })).toBeNull();
    const first = store.addComment(s.token, { body: '前门角色再往后 2cm', author: '店长' }, new Date('2026-01-01T01:00:00Z'));
    const second = store.addComment(s.token, { body: '收到', author: '' }, new Date('2026-01-01T02:00:00Z'));
    const list = store.listComments(s.token);
    expect(list.map((c) => c.body)).toEqual(['前门角色再往后 2cm', '收到']);
    expect(list[0].author).toBe('店长');
    expect(list[1].author).toBe('访客');
    expect(first!.id).toMatch(/^cmt_/);
    expect(second!.createdAt).toBe('2026-01-01T02:00:00.000Z');
  });

  it('锚点批注：坐标夹到 ±0.55 后落盘，未给锚点则不带字段', () => {
    const { store } = tmpStore();
    const s = store.create('d1', {});
    const withAnchor = store.addComment(s.token, {
      body: '这里往后 2cm',
      anchor: { surface: 'left', u: 0.91, v: -0.42 },
    });
    expect(withAnchor!.anchor).toEqual({ surface: 'left', u: 0.55, v: -0.42 });
    const plain = store.addComment(s.token, { body: '整体不错' });
    expect(plain!.anchor).toBeUndefined();
  });

  it('落盘可重载：新实例能读到旧链接与批注', () => {
    const { dir, store } = tmpStore();
    const s = store.create('d1', { designName: '遐蝶', expiresInDays: 3 });
    store.addComment(s.token, { body: '看过了' });
    const reopened = makeShareStore(dir);
    expect(reopened.find(s.token)?.title).toBe('遐蝶');
    expect(reopened.listComments(s.token)).toHaveLength(1);
    expect(reopened.listByDesign('d1')[0].daysLeft).toBeGreaterThanOrEqual(0);
  });
});
