import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import {
  defaultAnchorsForSurface,
  getVehicle,
  designInputSchema,
  SURFACE_LABELS,
  type ChatEvent,
  type DesignDoc,
  type SurfaceId,
} from '@tokusya/shared';
import {
  addVersion,
  createNewDesign,
  deleteDesign,
  ensureDirs,
  getDesign,
  getSettings,
  listDesigns,
  listMedia,
  listProviders,
  listVersions,
  MEDIA_DIR,
  newId,
  patchAiSettings,
  patchDesign,
  persistDesign,
  publicAiConfig,
  removeMedia,
  removeProvider,
  restoreVersion,
  saveProviders,
  seedIfEmpty,
  sniffImageSize,
  upsertProvider,
  WORKFLOW_DIR,
} from './store';
import { generateWithProvider, importFromUrl, probeProvider } from './media/adapters';
import { computeSheetFrame, exportPrintSheets, printFileDir } from './media/print';
import { runChat } from './ai/engine';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';

ensureDirs();
seedIfEmpty();

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });

await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: 40 * 1024 * 1024 } });

/* --------------------------------- 静态资源 -------------------------------- */

app.register(fastifyStatic, { root: MEDIA_DIR, prefix: '/files/', decorateReply: false });
app.register(fastifyStatic, { root: printFileDir(), prefix: '/prints/', decorateReply: false });

const webDist = path.resolve(import.meta.dirname, '../../web/dist');
if (fs.existsSync(webDist)) {
  app.register(fastifyStatic, { root: webDist, prefix: '/', decorateReply: false });
}

/* ---------------------------------- 健康检查 -------------------------------- */

app.get('/api/health', async () => {
  const settings = getSettings();
  return {
    ok: true,
    engine: settings.ai.baseUrl ? 'llm' : 'rules',
    ai: publicAiConfig(),
    vehicles: ['g6-official', 'xpeng-g6', 'toycar'],
  };
});

/* ---------------------------------- 设计稿 --------------------------------- */

app.get('/api/designs', async () => listDesigns());

app.post('/api/designs', async (req) => {
  const body = designInputSchema.partial().parse(req.body ?? {});
  return createNewDesign(body);
});

app.get('/api/designs/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  return design;
});

app.patch('/api/designs/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const updated = patchDesign(id, req.body ?? {});
  if (!updated) return reply.code(404).send({ error: '设计稿不存在' });
  return updated;
});

app.delete('/api/designs/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  deleteDesign(id);
  return reply.send({ ok: true });
});

app.get('/api/designs/:id/versions', async (req) => {
  const { id } = req.params as { id: string };
  return listVersions(id);
});

app.post('/api/designs/:id/versions', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const label = (req.body as { label?: string })?.label ?? '手动存档';
  return addVersion(id, label, 'manual', design);
});

app.post('/api/designs/:id/versions/:versionId/restore', async (req, reply) => {
  const { id, versionId } = req.params as { id: string; versionId: string };
  const restored = restoreVersion(id, versionId);
  if (!restored) return reply.code(404).send({ error: '版本不存在' });
  return restored;
});

/* --------------------------------- 定位锚点 -------------------------------- */

app.post('/api/designs/:id/anchors', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { surfaces?: SurfaceId[]; reset?: boolean };
  const surfaces =
    body.surfaces ??
    (Array.from(new Set(design.decals.map((d) => d.surface))) as SurfaceId[]);
  const target = surfaces.length ? surfaces : (['hood'] as SurfaceId[]);
  const next: DesignDoc = {
    ...design,
    anchors: body.reset
      ? target.flatMap((s) => defaultAnchorsForSurface(s))
      : [
          ...design.anchors.filter((a) => !target.includes(a.surface)),
          ...target.flatMap((s) => defaultAnchorsForSurface(s)),
        ],
    updatedAt: new Date().toISOString(),
  };
  return persistDesign(next);
});

app.patch('/api/designs/:id/anchors/:anchorId', async (req, reply) => {
  const { id, anchorId } = req.params as { id: string; anchorId: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const patch = (req.body ?? {}) as { u?: number; v?: number; label?: string };
  const anchors = design.anchors.map((a) =>
    a.id === anchorId
      ? {
          ...a,
          u: Math.min(0.6, Math.max(-0.6, patch.u ?? a.u)),
          v: Math.min(0.6, Math.max(-0.6, patch.v ?? a.v)),
          label: patch.label ?? a.label,
        }
      : a,
  );
  return persistDesign({ ...design, anchors, updatedAt: new Date().toISOString() });
});

/* --------------------------------- 打印校验 -------------------------------- */

app.get('/api/designs/:id/print', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const vehicle = getVehicle(design.vehicleId);
  const surfaces = Array.from(new Set(design.decals.filter((d) => d.visible).map((d) => d.surface)));
  const preview = surfaces.map((surface) => {
    const frame = computeSheetFrame(design, vehicle, surface);
    return {
      surface,
      surfaceLabel: SURFACE_LABELS[surface],
      realWidthMm: Math.round(frame.realWmm),
      realHeightMm: Math.round(frame.realHmm),
      scale: Number(frame.scale.toFixed(4)),
      anchorSpacingMm: Number(frame.anchorSpacingMm.toFixed(1)),
      decalCount: design.decals.filter((d) => d.surface === surface && d.visible).length,
    };
  });
  return { print: design.print, preview, anchors: design.anchors };
});

app.post('/api/designs/:id/print/sheets', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });

  const surfaces = Array.from(new Set(design.decals.filter((d) => d.visible).map((d) => d.surface)));
  let withAnchors = design;
  if (surfaces.some((s) => !design.anchors.some((a) => a.surface === s))) {
    withAnchors = {
      ...design,
      anchors: [
        ...design.anchors,
        ...surfaces
          .filter((s) => !design.anchors.some((a) => a.surface === s))
          .flatMap((s) => defaultAnchorsForSurface(s)),
      ],
    };
  }
  const manifest = await exportPrintSheets(withAnchors, getVehicle(withAnchors.vehicleId));
  persistDesign({ ...withAnchors, print: { ...withAnchors.print, lastCode: manifest.code } });
  return manifest;
});

app.post('/api/designs/:id/print/verify', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { surface?: SurfaceId; measuredMm?: number; code?: string };
  if (!body.measuredMm || body.measuredMm < 10) return reply.code(400).send({ error: '请输入实测锚点间距（毫米）' });
  const surface = body.surface ?? design.decals[0]?.surface ?? 'hood';
  const frame = computeSheetFrame(design, getVehicle(design.vehicleId), surface);
  const expected = frame.anchorSpacingMm;
  const factor = Math.min(2, Math.max(0.5, (design.print.scaleFactor * expected) / body.measuredMm));
  const deltaPct = ((body.measuredMm - expected) / expected) * 100;
  const next = persistDesign({
    ...design,
    print: {
      ...design.print,
      measuredMm: Number(body.measuredMm.toFixed(1)),
      expectedMm: Number(expected.toFixed(1)),
      scaleFactor: Number(factor.toFixed(4)),
      verifiedAt: new Date().toISOString(),
      lastCode: body.code ?? design.print.lastCode,
    },
    updatedAt: new Date().toISOString(),
  });
  return {
    print: next.print,
    expectedMm: Number(expected.toFixed(1)),
    measuredMm: body.measuredMm,
    deltaPct: Number(deltaPct.toFixed(2)),
    scaleFactor: next.print.scaleFactor,
  };
});

/* ---------------------------------- 素材 ---------------------------------- */

app.get('/api/media', async () => listMedia());

app.post('/api/media/upload', async (req, reply) => {
  const file = await req.file();
  if (!file) return reply.code(400).send({ error: '没有收到文件' });
  const buf = await file.toBuffer();
  const ext = (file.filename.split('.').pop() ?? 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) {
    return reply.code(400).send({ error: '仅支持 png / jpg / webp / gif / svg' });
  }
  const dir = path.join(MEDIA_DIR, 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `${newId('up_')}.${ext === 'jpeg' ? 'jpg' : ext}`;
  fs.writeFileSync(path.join(dir, fileName), buf);
  const size = sniffImageSize(buf);
  const { addMedia } = await import('./store');
  return addMedia({
    name: file.filename.replace(/\.[^.]+$/, ''),
    url: `/files/uploads/${fileName}`,
    width: size.width,
    height: size.height,
    tags: ['上传'],
    source: 'upload',
  });
});

app.post('/api/media/import', async (req, reply) => {
  const body = (req.body ?? {}) as { url?: string; name?: string };
  if (!body.url) return reply.code(400).send({ error: '缺少 url' });
  try {
    return await importFromUrl(body.url, body.name);
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

app.delete('/api/media/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const ok = removeMedia(id);
  return ok ? { ok } : reply.code(404).send({ error: '素材不存在' });
});

app.post('/api/media/generate', async (req, reply) => {
  const body = (req.body ?? {}) as {
    providerId?: string;
    modelId?: string;
    prompt?: string;
    negative?: string;
    sourceImageUrl?: string;
  };
  if (!body.prompt) return reply.code(400).send({ error: '缺少 prompt' });
  const provider = listProviders().find((p) => p.id === body.providerId) ?? listProviders()[0];
  if (!provider) return reply.code(400).send({ error: '没有可用供应商' });
  try {
    const result = await generateWithProvider({
      provider,
      modelId: body.modelId,
      prompt: body.prompt,
      negative: body.negative,
      sourceImageUrl: body.sourceImageUrl,
    });
    return result;
  } catch (err) {
    return reply.code(502).send({ error: (err as Error).message });
  }
});

/* --------------------------------- 供应商 --------------------------------- */

app.get('/api/providers', async () => listProviders());

app.post('/api/providers', async (req) => upsertProvider(null, (req.body ?? {}) as any));

app.patch('/api/providers/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const existing = listProviders().find((p) => p.id === id);
  if (!existing) return reply.code(404).send({ error: '供应商不存在' });
  return upsertProvider(id, (req.body ?? {}) as any);
});

app.delete('/api/providers/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  return removeProvider(id) ? { ok: true } : reply.code(400).send({ error: '内置供应商不可删除' });
});

app.post('/api/providers/:id/probe', async (req, reply) => {
  const { id } = req.params as { id: string };
  const provider = listProviders().find((p) => p.id === id);
  if (!provider) return reply.code(404).send({ error: '供应商不存在' });
  return probeProvider(provider);
});

/** 导入 ComfyUI「导出(API)」的 workflow JSON 并自动识别提示词/输出节点 */
app.post('/api/providers/:id/workflow', async (req, reply) => {
  const { id } = req.params as { id: string };
  const provider = listProviders().find((p) => p.id === id);
  if (!provider) return reply.code(404).send({ error: '供应商不存在' });
  const file = await req.file();
  if (!file) return reply.code(400).send({ error: '没有收到工作流文件' });
  const buf = await file.toBuffer();
  let wf: Record<string, any>;
  try {
    wf = JSON.parse(buf.toString('utf8')) as Record<string, any>;
  } catch {
    return reply.code(400).send({ error: '文件不是合法 JSON' });
  }
  const graph = wf.prompt ?? wf;
  const entries = Object.entries(graph as Record<string, any>);
  if (!entries.length || !entries.every(([, n]) => n && typeof n === 'object' && 'class_type' in n)) {
    return reply.code(400).send({
      error: '这是 UI 格式工作流。请在 ComfyUI 里用「工作流 → 导出(API)」重新导出后再上传。',
    });
  }
  const textEncoders = entries.filter(([, n]) => /CLIPTextEncode/i.test(n.class_type));
  const samplers = entries.filter(([, n]) => /KSampler|SamplerCustom/i.test(n.class_type));
  const saves = entries.filter(([, n]) => /SaveImage/i.test(n.class_type));
  const fileName = `${provider.id}.api.json`;
  fs.mkdirSync(WORKFLOW_DIR, { recursive: true });
  fs.writeFileSync(path.join(WORKFLOW_DIR, fileName), buf);
  const updated = upsertProvider(id, {
    config: {
      ...provider.config,
      workflow: fileName,
      promptNode: textEncoders[0]?.[0],
      negativeNode: textEncoders[1]?.[0],
      seedNode: samplers[0]?.[0],
      outputNode: saves[0]?.[0],
    },
  });
  return {
    ok: true,
    provider: updated,
    detected: {
      promptNode: textEncoders[0]?.[0],
      negativeNode: textEncoders[1]?.[0],
      seedNode: samplers[0]?.[0],
      outputNode: saves[0]?.[0],
      nodes: entries.length,
    },
  };
});

/* ---------------------------------- 设置 ---------------------------------- */

app.get('/api/settings', async () => ({
  ai: publicAiConfig(),
  ui: getSettings().ui,
}));

app.patch('/api/settings/ai', async (req) => patchAiSettings(req.body ?? {}));

/* ---------------------------------- AI 对话 ------------------------------- */

app.post('/api/ai/chat', async (req, reply) => {
  const body = (req.body ?? {}) as {
    designId?: string;
    message?: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  };
  if (!body.designId || !body.message?.trim()) {
    return reply.code(400).send({ error: '缺少 designId 或 message' });
  }
  const design = getDesign(body.designId);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const send = (event: ChatEvent) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  res.write(': connected\n\n');

  try {
    const result = await runChat({
      design,
      message: body.message,
      history: body.history ?? [],
      emit: send,
    });
    persistDesign(result.design);
  } catch (err) {
    app.log.error(err);
    send({ type: 'error', message: (err as Error).message });
  } finally {
    res.end();
  }
});

/* -------------------------------- 生产静态兜底 ------------------------------ */

app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/') || req.url.startsWith('/files/') || req.url.startsWith('/prints/')) {
    return reply.code(404).send({ error: 'not found' });
  }
  const index = path.join(webDist, 'index.html');
  if (fs.existsSync(index)) return reply.type('text/html').send(fs.readFileSync(index));
  return reply.code(200).type('text/plain').send('API 在线。前端请用 npm run dev 启动 http://localhost:5173');
});

await app.listen({ port: PORT, host: HOST });
app.log.info(`痛车生成器 API → http://${HOST}:${PORT}`);