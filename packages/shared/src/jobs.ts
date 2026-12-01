/**
 * 任务队列的公共类型与状态机。
 *
 * 存在的理由：卷材排版、板件出图、分块打印这些活儿在门店侧是成批提交的，
 * 而且长任务（AI 重绘、模型生成）会阻塞请求。统一进队列后：
 *   - 前台只负责提交和看进度，刷新页面不丢；
 *   - 同一时间只跑一个重任务，避免抢显存/CPU；
 *   - 失败可重试，成功留产物地址。
 */

export type JobType = 'nest' | 'panels' | 'tiles' | 'ai-views' | 'cutpdf';
export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled';

export interface JobRecord {
  id: string;
  type: JobType;
  designId: string;
  designName?: string;
  params: Record<string, unknown>;
  status: JobStatus;
  /** 0–100，供界面画进度 */
  progress: number;
  message?: string;
  /** 产物：url + 摘要 */
  result?: { url?: string; summary?: string; data?: unknown };
  error?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** 排队位次（1 开始；非 queued 时为 undefined） */
  queuePosition?: number;
}

/**
 * 按页推进的进度换算：把 done/total 映射到 [from, to] 区间，
 * 用于「逐块板件渲染」这类页数可数的长任务。
 */
export function pageProgress(done: number, total: number, from = 5, to = 95): number {
  if (total <= 0) return from;
  const ratio = Math.min(1, Math.max(0, done / total));
  return Math.round(from + (to - from) * ratio);
}

/** 还能不能取消：只有排队中/执行中的任务可以取消 */
export function canCancel(job: JobRecord): boolean {
  return job.status === 'queued' || job.status === 'running';
}

/** 终态判断 */
export function isTerminal(job: JobRecord): boolean {
  return job.status === 'done' || job.status === 'error' || job.status === 'canceled';
}

/**
 * 从队列里挑下一个要执行的任务：按提交顺序先来先做。
 * 已被取消或已在执行的不参与。
 */
export function pickNextJob(jobs: JobRecord[]): JobRecord | undefined {
  return [...jobs]
    .filter((job) => job.status === 'queued')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
}

/** 重算排队位次（界面显示“第 N 位”） */
export function withQueuePositions(jobs: JobRecord[]): JobRecord[] {
  const queued = jobs
    .filter((job) => job.status === 'queued')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const order = new Map(queued.map((job, index) => [job.id, index + 1]));
  return jobs.map((job) => ({
    ...job,
    queuePosition: order.get(job.id),
  }));
}

/** 队列概览，给界面顶部用 */
export function queueSummary(jobs: JobRecord[]) {
  const count = (status: JobStatus) => jobs.filter((job) => job.status === status).length;
  return {
    queued: count('queued'),
    running: count('running'),
    done: count('done'),
    error: count('error'),
    canceled: count('canceled'),
  };
}


/** 一个待精修的视角图（先在浏览器里渲好、上传成素材，再交给队列慢慢跑） */
export interface AiViewSource {
  label: string;
  sourceUrl: string;
  /** 局部重绘遮罩（白=重画）；不传就是整幅重绘 */
  maskUrl?: string;
}

/**
 * AI 精修提示词：同一段模板，前端直接调供应商和队列里跑都用它，
 * 避免两处措辞不一致导致效果飘。
 */
export function buildAiViewPrompt(input: {
  vehicleName: string;
  label: string;
  masked?: boolean;
}): string {
  const { vehicleName, label, masked } = input;
  const base =
    `<Picture 1> 是一辆${vehicleName}的${label}渲染图。` +
    `把 <Picture 1> 重绘成摄影棚实拍照片：保留车身轮廓、车窗形状、轮毂样式、以及贴花的图案与位置不变；` +
    `漆面加入真实反射与高光，保留柔和接触阴影，背景保持深灰渐变。不要添加文字或水印，不要改变车身比例。`;
  return masked
    ? `${base}本次只在遮罩内重画漆面质感，遮罩外的像素请原样保留。`
    : base;
}
