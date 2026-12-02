import fs from 'node:fs';
import path from 'node:path';
import {
  pageProgress,
  pickNextJob,
  queueSummary,
  withQueuePositions,
  type JobRecord,
  type JobStatus,
  type JobType,
} from '@tokusya/shared';
import { DATA_DIR, newId } from './store';
import { exportCutPdf, exportNestSheet, exportPanelSheets, exportTiledSheets } from './media/print';
import { generateWithProvider } from './media/adapters';
import { listProviders } from './store';
import { buildAiViewPrompt, type AiViewSource } from '@tokusya/shared';
import { resolveVehicle } from './vehicles';
import { getDesign } from './store';

/**
 * 任务队列：持久化到 data/jobs.json，单并发执行。
 *
 * 单并发是刻意的：门店机器要么在跑排版、要么在出图，同时跑只会抢 IO/显存。
 * 进程重启后 queued 任务会重新入列，running 任务标成 error（上次没跑完）。
 */

const JOB_FILE = path.join(DATA_DIR, 'jobs.json');
const MAX_JOBS = 200;
const CONCURRENCY = 1;

interface RunnerResult {
  url?: string;
  summary?: string;
  data?: unknown;
}

interface RunnerContext {
  /** 上报进度（0–100）与说明，界面实时刷新 */
  progress: (percent: number, message: string) => void;
  /** 任务是否已被取消：长任务在每一步之间检查，避免跑完才发现白干 */
  isCanceled: () => boolean;
}

type Runner = (job: JobRecord, ctx: RunnerContext) => Promise<RunnerResult>;

function loadJobs(): JobRecord[] {
  try {
    if (!fs.existsSync(JOB_FILE)) return [];
    const raw = JSON.parse(fs.readFileSync(JOB_FILE, 'utf8')) as JobRecord[];
    if (!Array.isArray(raw)) return [];
    // 上次进程没跑完的 running 任务，标记失败，避免永远卡住
    return raw.map((job) =>
      job.status === 'running'
        ? { ...job, status: 'error' as JobStatus, error: '服务重启，任务中断', finishedAt: new Date().toISOString() }
        : job,
    );
  } catch {
    return [];
  }
}

let jobs: JobRecord[] = loadJobs();
let running = 0;

function persist() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const trimmed = [...jobs]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_JOBS);
    fs.writeFileSync(JOB_FILE, JSON.stringify(trimmed, null, 2), 'utf8');
  } catch (err) {
    console.warn('[jobs] 持久化失败', (err as Error).message);
  }
}

const runners: Record<JobType, Runner> = {
  /** 卷材排版 */
  nest: async (job, _ctx) => {
    const design = getDesign(job.designId);
    if (!design) throw new Error('设计稿不存在');
    const vehicle = resolveVehicle(design.vehicleId);
    const layout = await exportNestSheet(design, vehicle, {
      rollWidthMm: Number(job.params.rollWidthMm ?? 1520),
      gapMm: Number(job.params.gapMm ?? 20),
    });
    return {
      url: layout.url,
      summary: `用料 ${layout.rollLengthMm}mm · 利用率 ${Math.round(layout.utilization * 100)}% · ${layout.pieces.length} 片`,
      data: layout,
    };
  },
  /** 板件逐块出图 */
  panels: async (job, _ctx) => {
    const design = getDesign(job.designId);
    if (!design) throw new Error('设计稿不存在');
    const vehicle = resolveVehicle(design.vehicleId);
    const manifest = await exportPanelSheets(design, vehicle);
    return {
      url: manifest.panels[0]?.url,
      summary: `${manifest.panels.length} 块板件 · 校验码 ${manifest.code}`,
      data: manifest,
    };
  },
  /** 合成 PDF：图案 + 专色刀线，单页 150dpi 约 10 秒，进度按板件页推进 */
  cutpdf: async (job, ctx) => {
    const design = getDesign(job.designId);
    if (!design) throw new Error('设计稿不存在');
    const vehicle = resolveVehicle(design.vehicleId);
    const panels = vehicle.panels ?? [];
    if (!panels.length) throw new Error('该车型还没有板件资料，先补板件再出刀线');

    ctx.progress(5, `准备渲染 ${panels.length} 块板件（150dpi）`);
    const manifest = await exportCutPdf(design, vehicle, {
      dpi: job.params.dpi ? Number(job.params.dpi) : undefined,
      onPage: (done, total) => {
        // 5% 起步，留 5% 给 PDF 组装与自检
        ctx.progress(pageProgress(done, total, 5, 95), `已渲染 ${done}/${total} 块板件`);
      },
    });
    if (ctx.isCanceled()) throw new Error('已取消');
    ctx.progress(98, '写入 PDF 并回读自检');
    return {
      url: manifest.url,
      summary: `${manifest.pages.length} 页 · ${manifest.rasterDpi}dpi · 专色 ${manifest.spot.name} · ${manifest.imageColorSpace} · 墨量峰值 ${manifest.ink.maxPct}%`,
      data: manifest,
    };
  },
  /** 1:1 分块 */
  tiles: async (job, _ctx) => {
    const design = getDesign(job.designId);
    if (!design) throw new Error('设计稿不存在');
    const vehicle = resolveVehicle(design.vehicleId);
    const manifest = await exportTiledSheets(design, vehicle, String(job.params.paper ?? 'A1'));
    return {
      url: manifest.surfaces[0]?.tiles?.[0]?.url,
      summary: `${manifest.surfaces.length} 个面 · 校验码 ${manifest.code}`,
      data: manifest,
    };
  },
  /** AI 精修：逐视角调图生图供应商，长任务，进度按视角数推进 */
  'ai-views': async (job, ctx) => {
    const design = getDesign(job.designId);
    if (!design) throw new Error('设计稿不存在');
    const vehicle = resolveVehicle(design.vehicleId);
    const sources = (job.params.sources as AiViewSource[] | undefined) ?? [];
    if (!sources.length) throw new Error('没有可精修的视角图');

    const providers = listProviders();
    const providerId = String(job.params.providerId ?? '');
    const provider =
      providers.find((p) => p.id === providerId) ??
      providers.find((p) => p.enabled && p.models.some((m) => m.kind === 'image.edit'));
    if (!provider) throw new Error('没有可用的图生图供应商，请先在设置里配置');

    const modelId = job.params.modelId ? String(job.params.modelId) : undefined;
    const assets: Array<{ label: string; url: string }> = [];
    const failures: string[] = [];

    for (let i = 0; i < sources.length; i += 1) {
      if (ctx.isCanceled()) break;
      const source = sources[i];
      ctx.progress(Math.round((i / sources.length) * 100), `精修 ${i + 1}/${sources.length} · ${source.label}`);
      try {
        const result = await generateWithProvider({
          provider,
          modelId,
          prompt: buildAiViewPrompt({
            vehicleName: vehicle.name,
            label: source.label,
            masked: Boolean(source.maskUrl),
          }),
          sourceImageUrl: source.sourceUrl,
          extra: source.maskUrl ? { maskImageUrl: source.maskUrl } : undefined,
          name: `效果图-${source.label}-AI`,
        });
        const asset = result.assets[0];
        if (asset) assets.push({ label: source.label, url: asset.url });
      } catch (err) {
        failures.push(`${source.label}：${(err as Error).message}`);
      }
    }

    if (!assets.length) throw new Error(failures.join('；') || '所有视角都失败了');
    return {
      url: assets[0].url,
      summary: `${assets.length} 个视角完成${failures.length ? `，${failures.length} 个失败` : ''}`,
      data: { assets, failures },
    };
  },
};

function update(jobId: string, patch: Partial<JobRecord>) {
  jobs = jobs.map((job) => (job.id === jobId ? { ...job, ...patch } : job));
  persist();
}

/** 终态写入：任务已被取消就不再覆盖 */
function finish(jobId: string, patch: Partial<JobRecord>) {
  const current = jobs.find((job) => job.id === jobId);
  if (!current || current.status === 'canceled') return;
  update(jobId, patch);
}

/** 调度：有空位就取下一个 queued 任务执行 */
function pump() {
  while (running < CONCURRENCY) {
    const next = pickNextJob(jobs);
    if (!next) return;
    running += 1;
    // 让出一拍再启动：enqueue 能先返回、界面才看得到「排队中 第 N 位」
    setTimeout(() => {
      void runJob(next);
    }, 0);
    return;
  }
}

async function runJob(job: JobRecord) {
  const startedAt = new Date().toISOString();
  update(job.id, { status: 'running', startedAt, progress: 5, message: '开始执行' });
  try {
    const runner = runners[job.type];
    if (!runner) throw new Error(`未知任务类型：${job.type}`);
    // 不再在这里硬顶到 30%：进度由 runner 自己按实际进度上报，
    // 否则起点被抬高，界面上「已渲染 0/4」也会显示成 30%。
    const result = await runner(job, {
      progress: (percent, message) => {
        const current = jobs.find((row) => row.id === job.id);
        if (!current || current.status !== 'running') return;
        update(job.id, { progress: Math.min(99, Math.max(current.progress, percent)), message });
      },
      isCanceled: () => jobs.find((row) => row.id === job.id)?.status === 'canceled',
    });
    finish(job.id, {
      status: 'done',
      progress: 100,
      finishedAt: new Date().toISOString(),
      message: result.summary,
      result,
    });
  } catch (err) {
    finish(job.id, {
      status: 'error',
      finishedAt: new Date().toISOString(),
      message: '执行失败',
      error: (err as Error).message,
    });
  } finally {
    running -= 1;
    pump();
  }
}

export interface EnqueueInput {
  type: JobType;
  designId: string;
  designName?: string;
  params?: Record<string, unknown>;
}

/** 提交任务：入队后立刻返回，界面轮询列表看进度 */
export function enqueueJob(input: EnqueueInput): JobRecord {
  const job: JobRecord = {
    id: newId('job_'),
    type: input.type,
    designId: input.designId,
    designName: input.designName,
    params: input.params ?? {},
    status: 'queued',
    progress: 0,
    createdAt: new Date().toISOString(),
  };
  jobs = [...jobs, job];
  persist();
  pump();
  return job;
}

export function listJobs(): JobRecord[] {
  return withQueuePositions([...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
}

export function getJob(id: string): JobRecord | undefined {
  return listJobs().find((job) => job.id === id);
}

export function jobSummary() {
  return queueSummary(jobs);
}

/** 取消：排队中直接取消；执行中只能标记，等当前步骤跑完后不再推进 */
export function cancelJob(id: string): JobRecord | undefined {
  const job = jobs.find((row) => row.id === id);
  if (!job) return undefined;
  if (job.status !== 'queued' && job.status !== 'running') return job;
  update(id, {
    status: 'canceled',
    finishedAt: new Date().toISOString(),
    message: '已取消',
  });
  return getJob(id);
}

/** 失败/取消的任务重试：复制参数重新入队 */
export function retryJob(id: string): JobRecord | undefined {
  const job = jobs.find((row) => row.id === id);
  if (!job) return undefined;
  return enqueueJob({
    type: job.type,
    designId: job.designId,
    designName: job.designName,
    params: job.params,
  });
}
