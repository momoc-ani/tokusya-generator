import { useEffect, useState } from 'react';
import type { JobRecord } from '@tokusya/shared';
import { api } from '../api';

interface Props {
  onClose: () => void;
  onError: (message: string) => void;
}

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '执行中',
  done: '已完成',
  error: '失败',
  canceled: '已取消',
};

const STATUS_COLOR: Record<string, string> = {
  queued: '#8a93a5',
  running: '#6b3fa0',
  done: '#2f9e6f',
  error: '#d0453b',
  canceled: '#8a93a5',
};

const TYPE_LABEL: Record<string, string> = {
  nest: '卷材排版',
  panels: '板件出图',
  tiles: '1:1 分块',
  'ai-views': 'AI 精修',
  cutpdf: '合成刀线 PDF',
};

/** 任务队列：轮询列表，能看到排队位次、进度、产物与重试 */
export function JobsModal({ onClose, onError }: Props) {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [summary, setSummary] = useState<Record<string, number>>({});

  const refresh = async () => {
    try {
      const res = await api.listJobs();
      setJobs(res.jobs);
      setSummary(res.summary);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(900px, 96vw)' }}>
        <div className="modal-head">
          <h2>任务队列</h2>
          <span className="pill">排队 {summary.queued ?? 0}</span>
          <span className="pill">执行 {summary.running ?? 0}</span>
          <span className="pill">完成 {summary.done ?? 0}</span>
          {(summary.error ?? 0) > 0 && <span className="pill">失败 {summary.error}</span>}
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} style={{ fontSize: 16 }}>
            ✕
          </button>
        </div>

        <div className="modal-body" style={{ maxHeight: '60vh', overflow: 'auto' }}>
          {jobs.length === 0 && (
            <p className="hint" style={{ fontSize: 13 }}>
              还没有任务。打印校验里的「生成排版」「板件出图」会进这里排队。
            </p>
          )}
          {jobs.map((job) => (
            <div
              key={job.id}
              style={{
                border: '1px solid var(--line)',
                borderRadius: 10,
                padding: '10px 12px',
                marginBottom: 8,
                display: 'grid',
                gridTemplateColumns: '1fr auto',
                gap: 8,
              }}
            >
              <div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <b style={{ fontSize: 13 }}>{TYPE_LABEL[job.type] ?? job.type}</b>
                  <span style={{ fontSize: 11, color: STATUS_COLOR[job.status], fontWeight: 600 }}>
                    {STATUS_LABEL[job.status] ?? job.status}
                    {job.status === 'queued' && job.queuePosition ? ` · 第 ${job.queuePosition} 位` : ''}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{job.designName}</span>
                </div>
                <div style={{ height: 4, background: 'var(--line)', borderRadius: 2, marginTop: 6 }}>
                  <div
                    style={{
                      width: `${job.progress}%`,
                      height: '100%',
                      background: STATUS_COLOR[job.status],
                      borderRadius: 2,
                      transition: 'width .3s',
                    }}
                  />
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 6 }}>
                  {job.error ? `错误：${job.error}` : job.message}
                  {job.result?.url && (
                    <>
                      {'　'}
                      <a href={job.result.url} target="_blank" rel="noreferrer">
                        打开产物
                      </a>
                    </>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                {(job.status === 'queued' || job.status === 'running') && (
                  <button
                    className="text-btn"
                    onClick={async () => {
                      try {
                        await api.cancelJob(job.id);
                        await refresh();
                      } catch (err) {
                        onError((err as Error).message);
                      }
                    }}
                  >
                    取消
                  </button>
                )}
                {(job.status === 'error' || job.status === 'canceled') && (
                  <button
                    className="text-btn"
                    onClick={async () => {
                      try {
                        await api.retryJob(job.id);
                        await refresh();
                      } catch (err) {
                        onError((err as Error).message);
                      }
                    }}
                  >
                    重试
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="modal-foot">
          <span style={{ fontSize: 11, color: 'var(--text-3)', marginRight: 'auto' }}>
            单并发执行：同一时间只跑一个任务，先提交先执行；重启后排队任务会继续
          </span>
          <button className="text-btn" onClick={() => void refresh()}>
            刷新
          </button>
          <button className="primary-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
