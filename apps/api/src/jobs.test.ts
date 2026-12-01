import { describe, expect, it } from 'vitest';
import {
  pageProgress,
  canCancel,
  isTerminal,
  pickNextJob,
  queueSummary,
  withQueuePositions,
  type JobRecord,
} from '@tokusya/shared';

function job(id: string, status: JobRecord['status'], createdAt: string): JobRecord {
  return {
    id,
    type: 'nest',
    designId: 'd1',
    params: {},
    status,
    progress: 0,
    createdAt,
  };
}

describe('任务队列状态机', () => {
  it('先提交先执行：pickNextJob 取最早的 queued', () => {
    const jobs = [
      job('b', 'queued', '2026-12-01T10:00:02.000Z'),
      job('a', 'queued', '2026-12-01T10:00:01.000Z'),
      job('c', 'running', '2026-12-01T10:00:00.000Z'),
    ];
    expect(pickNextJob(jobs)?.id).toBe('a');
  });

  it('没有排队任务时返回 undefined', () => {
    expect(pickNextJob([job('a', 'done', '2026-12-01T10:00:00.000Z')])).toBeUndefined();
  });

  it('排队位次按提交顺序从 1 开始，终态任务没有位次', () => {
    const jobs = [
      job('b', 'queued', '2026-12-01T10:00:02.000Z'),
      job('a', 'queued', '2026-12-01T10:00:01.000Z'),
      job('c', 'done', '2026-12-01T10:00:00.000Z'),
    ];
    const withPos = withQueuePositions(jobs);
    expect(withPos.find((j) => j.id === 'a')?.queuePosition).toBe(1);
    expect(withPos.find((j) => j.id === 'b')?.queuePosition).toBe(2);
    expect(withPos.find((j) => j.id === 'c')?.queuePosition).toBeUndefined();
  });

  it('只有排队中/执行中可以取消，终态不可取消', () => {
    expect(canCancel(job('a', 'queued', ''))).toBe(true);
    expect(canCancel(job('a', 'running', ''))).toBe(true);
    expect(canCancel(job('a', 'done', ''))).toBe(false);
    expect(canCancel(job('a', 'error', ''))).toBe(false);
    expect(canCancel(job('a', 'canceled', ''))).toBe(false);
  });

  it('终态判定覆盖 done/error/canceled', () => {
    expect(isTerminal(job('a', 'done', ''))).toBe(true);
    expect(isTerminal(job('a', 'error', ''))).toBe(true);
    expect(isTerminal(job('a', 'canceled', ''))).toBe(true);
    expect(isTerminal(job('a', 'queued', ''))).toBe(false);
    expect(isTerminal(job('a', 'running', ''))).toBe(false);
  });

  it('队列概览按状态计数', () => {
    const jobs = [
      job('a', 'queued', ''),
      job('b', 'queued', ''),
      job('c', 'running', ''),
      job('d', 'done', ''),
      job('e', 'error', ''),
      job('f', 'canceled', ''),
    ];
    expect(queueSummary(jobs)).toEqual({ queued: 2, running: 1, done: 1, error: 1, canceled: 1 });
  });
});

describe('按页推进的进度', () => {
  it('0/4 → 5%，2/4 → 50%，4/4 → 95%', () => {
    expect(pageProgress(0, 4)).toBe(5);
    expect(pageProgress(2, 4)).toBe(50);
    expect(pageProgress(4, 4)).toBe(95);
  });

  it('不做 100%：收尾留给 PDF 组装与自检', () => {
    expect(pageProgress(9, 9, 5, 95)).toBe(95);
  });

  it('越界与零页不会算出负数或 NaN', () => {
    expect(pageProgress(5, 4)).toBe(95);
    expect(pageProgress(-2, 4)).toBe(5);
    expect(pageProgress(1, 0)).toBe(5);
  });

  it('可自定义区间（给别的阶段留出百分比）', () => {
    expect(pageProgress(1, 2, 20, 60)).toBe(40);
  });
});
