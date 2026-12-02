import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import {
  defaultAnchorsForSurface,
  designInputSchema,
  retargetDesign,
  summarizeRetarget,
  listVehiclePanels,
  SURFACE_LABELS,
  MEDIA_CONTRACT_DOC,
  mirrorDecalsToOtherSide,
  hasMirroredCopy,
  isValidAnchor,
  sortAnchored,
  runPreflight,
  AGENT_PROFILE,
  AGENT_PROFILE_MARKDOWN,
  buildLiverySystemPrompt,
  type ChatEvent,
  type ChatMetrics,
  type DesignDoc,
  type SurfaceId,
} from '@tokusya/shared';
import {
  API_ROOT,
  addVersion,
  appendConversationMessages,
  conversationSummaries,
  createConversationRecord,
  deleteConversationRecord,
  getConversationRecord,
  listConversationMessages,
  saveConversationThumbnail,
  seedConversations,
  touchConversation,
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
import { listAdapters, CUSTOM_PROVIDER_DIR, invalidateAdapterCache } from './media/registry';
import { validateProviderFile } from './media/validate';
import { buildIntegrationPrompt } from './media/contract-prompt';
import { calibrateVehicle } from './calibration/calibrate';
import { listVehicleDrafts, resolveModelPath, saveVehicleDraft, updateDraftSpec } from './calibration/drafts';
import { adoptDraft, draftToVehicleSpec, listRegistry, removeFromRegistry } from './calibration/registry';
import { probePoints, type ProbeRequest } from './calibration/probe';
import { listAllVehicles, resolveVehicle } from './vehicles';
import { cancelJob, enqueueJob, getJob, jobSummary, listJobs, retryJob } from './jobs';
import { buildPhotoDraft, findPanel, resolvePanelSize } from './photo/draft';
import { TOOL_DEFINITIONS, findBuiltinPattern } from './ai/tools';
import { mapPhotoPoint, quadCenter } from './photo/frame';
import { demoPanelSummary, ensurePanelDemo } from './demo';
import { isShareActive, shareDaysLeft, sharePath, shareStore, type ShareComment } from './share';
import {
  computeSheetFrame,
  exportPanelSheets,
  exportCutPdf,
  exportNestSheet,
  exportPrintSheets,
  exportTiledSheets,
  printFileDir,
  printableSurfaces,
} from './media/print';
import { runChat } from './ai/engine';
import { buildAgentFacts } from './ai/facts';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';

ensureDirs();
seedIfEmpty();
seedConversations();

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
    vehicles: listAllVehicles().map((vehicle) => vehicle.id),
  };
});

/* ---------------------------------- 会话 ---------------------------------- */

app.get('/api/conversations', async () => conversationSummaries());

app.post('/api/conversations', async (req) => {
  const body = (req.body ?? {}) as { name?: string; vehicleId?: string };
  const design = createNewDesign({ name: body.name ?? '新建会话', ...(body.vehicleId ? { vehicleId: body.vehicleId } : {}) });
  const record = createConversationRecord(design.id, design.vehicleId);
  addVersion(design.id, '初始设计', 'manual', design);
  return {
    conversation: conversationSummaries().find((c) => c.id === record.id),
    design,
  };
});

app.get('/api/conversations/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const record = getConversationRecord(id);
  if (!record) return reply.code(404).send({ error: '会话不存在' });
  const design = getDesign(record.designId);
  if (!design) return reply.code(404).send({ error: '会话对应的设计稿不存在' });
  return {
    conversation: conversationSummaries().find((c) => c.id === id),
    design,
    messages: listConversationMessages(id),
    versions: listVersions(design.id),
  };
});

app.patch('/api/conversations/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const record = getConversationRecord(id);
  if (!record) return reply.code(404).send({ error: '会话不存在' });
  const body = (req.body ?? {}) as { name?: string };
  if (body.name?.trim()) patchDesign(record.designId, { name: body.name.trim() });
  touchConversation(id);
  return conversationSummaries().find((c) => c.id === id);
});

app.delete('/api/conversations/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const record = getConversationRecord(id);
  if (!record) return reply.code(404).send({ error: '会话不存在' });
  deleteConversationRecord(id);
  deleteDesign(record.designId);
  return { ok: true };
});

app.post('/api/conversations/:id/thumbnail', async (req, reply) => {
  const { id } = req.params as { id: string };
  const body = (req.body ?? {}) as { dataUrl?: string };
  if (!body.dataUrl) return reply.code(400).send({ error: '缺少 dataUrl' });
  const url = saveConversationThumbnail(id, body.dataUrl);
  if (!url) return reply.code(400).send({ error: '缩略图格式或大小不合法' });
  return { url, conversation: conversationSummaries().find((c) => c.id === id) };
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

/* -------------------------------- 分享链接 -------------------------------- */

/** 生成（或复用）只读分享链接；标题/有效期/是否允许批注 */
app.post('/api/designs/:id/share', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { title?: string; expiresInDays?: number | null; allowComments?: boolean };
  const record = shareStore.create(id, {
    title: body.title,
    designName: design.name,
    expiresInDays: body.expiresInDays,
    allowComments: body.allowComments,
  });
  return { ...record, path: sharePath(record.token) };
});

app.get('/api/designs/:id/shares', async (req) => {
  const { id } = req.params as { id: string };
  return shareStore.listByDesign(id).map((s) => ({ ...s, path: sharePath(s.token) }));
});

/** 工作台侧：按设计稿汇总批注，编号与分享页 `sortAnchored` 顺序一致 */
app.get('/api/designs/:id/comments', async (req, reply) => {
  const { id } = req.params as { id: string };
  if (!getDesign(id)) return reply.code(404).send({ error: '设计稿不存在' });
  const links = shareStore.listByDesign(id).map((link) => ({
    token: link.token,
    title: link.title,
    active: link.active,
    daysLeft: link.daysLeft,
    allowComments: link.allowComments,
    comments: sortAnchored(shareStore.listComments(link.token)).map((c, i) => ({ ...c, index: i + 1 })),
  }));
  return { total: links.reduce((n, l) => n + l.comments.length, 0), links };
});

app.delete('/api/shares/:token', async (req, reply) => {
  const { token } = req.params as { token: string };
  if (!shareStore.revoke(token)) return reply.code(404).send({ error: '分享链接不存在' });
  return { ok: true };
});

/** 公开只读快照：不含对话、供应商配置等内部信息 */
app.get('/api/share/:token', async (req, reply) => {
  const { token } = req.params as { token: string };
  const record = shareStore.find(token);
  if (!record) return reply.code(404).send({ error: '分享链接不存在或已被撤销' });
  const design = getDesign(record.designId);
  if (!design) return reply.code(404).send({ error: '设计稿已删除' });
  if (!isShareActive(record)) return reply.code(410).send({ error: '分享链接已过期或被撤销' });

  const vehicle = resolveVehicle(design.vehicleId);
  const preview = printableSurfaces(design).map((surface) => {
    const frame = computeSheetFrame(design, vehicle, surface);
    return {
      surface,
      surfaceLabel: SURFACE_LABELS[surface],
      realWidthMm: Math.round(frame.realWmm),
      realHeightMm: Math.round(frame.realHmm),
      decalCount: design.decals.filter((d) => d.surface === surface && d.visible).length,
    };
  });

  return {
    share: { token: record.token, title: record.title, allowComments: record.allowComments, daysLeft: shareDaysLeft(record) },
    /** 整个设计稿（字段与 DesignDoc 对齐，前端可直接复用只读渲染） */
    design,
    vehicle: { id: vehicle.id, name: vehicle.name, dimensions: vehicle.dimensions },
    preview,
    print: design.print,
    comments: shareStore.listComments(token),
  };
});

app.post('/api/share/:token/comments', async (req, reply) => {
  const { token } = req.params as { token: string };
  const record = shareStore.find(token);
  if (!record) return reply.code(404).send({ error: '分享链接不存在或已被撤销' });
  if (!isShareActive(record)) return reply.code(410).send({ error: '分享链接已过期或被撤销' });
  if (!record.allowComments) return reply.code(403).send({ error: '该分享未开放批注' });
  const body = (req.body ?? {}) as { author?: string; body?: string; anchor?: unknown };
  if (body.anchor !== undefined && !isValidAnchor(body.anchor)) {
    return reply.code(400).send({ error: '锚点不合法：面必须存在，u/v 需在 ±0.6 内' });
  }
  const comment = shareStore.addComment(token, {
    author: body.author,
    body: body.body ?? '',
    anchor: body.anchor as ShareComment['anchor'],
  });
  if (!comment) return reply.code(400).send({ error: '批注内容为空' });
  return comment;
});

app.get('/api/share/:token/comments', async (req) => {
  const { token } = req.params as { token: string };
  return shareStore.listComments(token);
});

/** 分享页入口：/s/<token> 交给前端只读视图（history 路由由前端处理） */
app.get('/s/:token', async (_req, reply) => {
  const indexFile = path.join(webDist, 'index.html');
  if (!fs.existsSync(indexFile)) return reply.code(404).send({ error: '前端未构建' });
  return reply.type('text/html').send(fs.readFileSync(indexFile));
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

/** 左右镜像构图：把一侧的贴花搬到另一侧，位置取反、图案翻转、旋转取反 */
app.post('/api/designs/:id/mirror-side', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { from?: SurfaceId; flipArtwork?: boolean; replace?: boolean };

  // 没指定就从“贴花更多的那一侧”源出
  const left = design.decals.filter((d) => d.surface === 'left').length;
  const right = design.decals.filter((d) => d.surface === 'right').length;
  const from: SurfaceId = body.from ?? (left >= right ? 'left' : 'right');
  if (from !== 'left' && from !== 'right') {
    return reply.code(400).send({ error: '只有左侧身和右侧身可以互相镜像' });
  }
  if (!design.decals.some((d) => d.surface === from)) {
    return reply.code(400).send({ error: '该侧还没有贴花可以镜像' });
  }

  const stamp = Date.now().toString(36);
  const decals = mirrorDecalsToOtherSide(design.decals, from, {
    makeId: (i) => `dec_mirror_${stamp}_${i}`,
    flipArtwork: body.flipArtwork ?? true,
  });

  const next: DesignDoc = {
    ...design,
    decals,
    // 目标侧也要有锚点，否则打印锚点会缺
    anchors: [
      ...design.anchors,
      ...defaultAnchorsForSurface(from === 'left' ? 'right' : 'left').filter(
        (a) =>
          !design.anchors.some((x) => x.surface === a.surface && x.label === a.label),
      ),
    ],
    updatedAt: new Date().toISOString(),
  };
  return { design: persistDesign(next), mirrored: hasMirroredCopy(decals, from) };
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

/* -------------------------------- 实车照片建稿 -------------------------------- */

/** 照片坐标 → 板件坐标的实时换算（界面上点一下就能预览落点） */
app.post('/api/photo/map', async (req, reply) => {
  const body = (req.body ?? {}) as {
    vehicleId?: string;
    panelId?: string;
    corners?: [number, number][];
    point?: [number, number];
    sizeMm?: { widthMm: number; heightMm: number };
    imageAspect?: number;
  };
  const vehicle = resolveVehicle(body.vehicleId ?? '');
  const list = listVehiclePanels(vehicle);
  const panel = list.find((p) => p.id === body.panelId);
  if (!panel) return reply.code(400).send({ error: '该车型没有这个板件' });
  if (!Array.isArray(body.corners) || body.corners.length !== 4) {
    return reply.code(400).send({ error: '需要 4 个板件角点' });
  }
  try {
    const mapping = mapPhotoPoint(
      body.corners,
      panel,
      resolvePanelSize(panel, vehicle, body.sizeMm),
      body.point ?? quadCenter(body.corners),
      body.imageAspect ?? 1,
    );
    return { mapping, panel: { id: panel.id, name: panel.name, sizeMm: panel.sizeMm } };
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

/** 照片建稿：四角标定 + 图案落位 → 生成带版本与对话的设计稿 */
app.post('/api/photo/draft', async (req, reply) => {
  const body = (req.body ?? {}) as {
    vehicleId?: string;
    panelId?: string;
    mediaId?: string;
    patternId?: string;
    corners?: [number, number][];
    point?: [number, number];
    sizeMm?: { widthMm: number; heightMm: number };
    decalWidthMm?: number;
    name?: string;
  };
  const media = listMedia();
  const photo = media.find((m) => m.id === body.mediaId);
  if (!photo) return reply.code(400).send({ error: '照片不存在，请先上传' });
  const pattern = body.patternId
    ? media.find((m) => m.id === body.patternId || m.name === body.patternId)
    : findBuiltinPattern('floral-livery', media);
  if (!pattern) return reply.code(400).send({ error: '找不到要落的图案' });

  const vehicle = resolveVehicle(body.vehicleId ?? '');
  const panel = findPanel(vehicle, body.panelId ?? '');
  if (!panel) return reply.code(400).send({ error: '该车型没有这个板件' });
  if (!Array.isArray(body.corners) || body.corners.length !== 4) {
    return reply.code(400).send({ error: '需要 4 个板件角点' });
  }

  try {
    const built = buildPhotoDraft({
      vehicle,
      panel,
      photo,
      pattern,
      corners: body.corners,
      point: body.point,
      sizeMm: body.sizeMm,
      decalWidthMm:
        body.decalWidthMm ?? Math.round(resolvePanelSize(panel, vehicle, body.sizeMm).widthMm * 0.4),
      name: body.name,
    });
    const design = createNewDesign({ ...built.input, print: { bleedMm: 10 } });
    const version = addVersion(design.id, `照片建稿：${panel.name} 四角标定 + ${pattern.name} 落位`, 'manual', design);
    const conversation = createConversationRecord(design.id, vehicle.id);
    return { design, version, conversation, mapping: built.mapping, notes: built.notes };
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

/* -------------------------------- 换车适配 -------------------------------- */

/**
 * 把设计稿迁到另一款车：
 * - 固定毫米元素保宽（签名、门号）；
 * - 跟随面元素按目标面比例重新落位；
 * - 绑定板件的元素按同名板件居中，缺件则标 needsAttention。
 * dryRun=true 只算方案不落库，给界面做预览。
 */
app.post('/api/designs/:id/retarget', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { vehicleId?: string; name?: string; dryRun?: boolean };
  if (!body.vehicleId) return reply.code(400).send({ error: '缺少目标车系 vehicleId' });

  const source = resolveVehicle(design.vehicleId);
  const target = resolveVehicle(body.vehicleId);
  if (target.id === source.id) return reply.code(400).send({ error: '目标车系与当前车系相同' });

  const { design: retargeted, report } = retargetDesign(design, source, target);
  const summary = summarizeRetarget(report);

  if (body.dryRun) {
    return { dryRun: true, report, summary, preview: retargeted };
  }

  const created = createNewDesign({
    ...retargeted,
    name: body.name ?? `${design.name} · 适配 ${target.name}`,
  });
  const version = addVersion(created.id, `换车适配：${source.name} → ${target.name}（${summary}）`, 'manual', created);
  const conversation = createConversationRecord(created.id, target.id);

  return { design: created, version, conversation, report, summary };
});

/* -------------------------------- 示例工程 -------------------------------- */

/** 第 2 步演示工程：G6 左前门（参考图 + 实测板件 + 局部贴花 + 三段版本） */
app.post('/api/demo/panel-project', async () => {
  const result = ensurePanelDemo();
  return { ...result, summary: demoPanelSummary(result.designId) };
});

/* -------------------------------- 车模标定 -------------------------------- */

/** 服务端几何标定：读模型 → 归一化 → 六面探针推断（AI agent 可调用） */
app.post('/api/vehicles/calibrate', async (req, reply) => {
  const body = (req.body ?? {}) as {
    path?: string;
    targetLength?: number;
    front?: 'auto' | 'keep' | 'flip';
    saveDraft?: boolean;
    wheelsPath?: string;
  };
  const resolved = resolveModelPath(body.path ?? 'vehicles/g6/G6.glb');
  if (!resolved.file) return reply.code(400).send({ error: resolved.error });

  let wheels: { file: string; url: string } | undefined;
  if (body.wheelsPath) {
    const wheelResolved = resolveModelPath(body.wheelsPath);
    if (!wheelResolved.file) return reply.code(400).send({ error: wheelResolved.error });
    wheels = {
      file: wheelResolved.file,
      url: '/' + body.wheelsPath.replace(/^\/+/, '').replace(/^vehicles\//, 'vehicles/'),
    };
  }

  try {
    const started = Date.now();
    const result = await calibrateVehicle(resolved.file, body.targetLength, body.front ?? 'auto', wheels);
    const draft =
      body.saveDraft === false
        ? null
        : saveVehicleDraft(result.spec, {
            file: path.relative(API_ROOT, resolved.file),
            stats: result.stats,
            warnings: result.warnings,
            normalization: result.normalization,
          });
    return {
      ...result,
      file: path.relative(API_ROOT, resolved.file),
      elapsedMs: Date.now() - started,
      draftId: draft?.id,
    };
  } catch (err) {
    app.log.error(err);
    return reply.code(500).send({ error: (err as Error).message });
  }
});

app.patch('/api/vehicles/drafts/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const body = (req.body ?? {}) as { spec?: unknown };
  if (!body.spec) return reply.code(400).send({ error: '缺少 spec' });
  return updateDraftSpec(id, body.spec) ? { ok: true } : reply.code(404).send({ error: '草稿不存在' });
});

/** 探针试打：用服务端几何算命中点，面板调参时实时校验 */
app.post('/api/vehicles/probe', async (req, reply) => {
  const body = (req.body ?? {}) as {
    path?: string;
    probes?: ProbeRequest[];
    normalization?: { rotateToZ: boolean; flipped: boolean; translate: [number, number, number] };
  };
  const resolved = resolveModelPath(body.path ?? 'vehicles/g6/G6.glb');
  if (!resolved.file) return reply.code(400).send({ error: resolved.error });
  if (!Array.isArray(body.probes) || !body.probes.length) return reply.code(400).send({ error: '缺少 probes' });
  try {
    return { hits: await probePoints(resolved.file, body.probes, body.normalization) };
  } catch (err) {
    return reply.code(500).send({ error: (err as Error).message });
  }
});

app.get('/api/vehicles/drafts', async () =>
  listVehicleDrafts().map((draft) => ({ ...draft, vehicle: draftToVehicleSpec(draft) })),
);

/* ------------------------------ Agent 规范 ------------------------------ */

/**
 * 痛车 Agent 的公开规范。
 * 外部 Agent（codex-cli / claude code 等）按这个文件接入：
 *   GET /api/agent/agents.md   读规范（人读）
 *   GET /api/agent/profile     读规范 + 完整工具 schema + 当前稿件的系统提示词（机器读）
 */
app.get('/api/agent/agents.md', async (_req, reply) => {
  reply.type('text/markdown; charset=utf-8');
  return AGENT_PROFILE_MARKDOWN;
});

app.get('/api/agent/profile', async (req) => {
  const { designId } = (req.query ?? {}) as { designId?: string };
  const design = designId ? getDesign(designId) : undefined;
  const facts = design ? buildAgentFacts(design) : undefined;
  return {
    profile: AGENT_PROFILE,
    agentsMarkdown: AGENT_PROFILE_MARKDOWN,
    tools: TOOL_DEFINITIONS,
    systemPrompt: facts ? buildLiverySystemPrompt(facts) : null,
    facts: facts ?? null,
    endpoints: {
      vehicles: 'GET /api/vehicles',
      media: 'GET /api/media',
      design: 'GET /api/designs/:id',
      patchDesign: 'PATCH /api/designs/:id',
      preflight: 'GET /api/designs/:id/preflight',
      jobs: 'POST /api/jobs',
      printPanels: 'POST /api/designs/:id/print/panels',
      printTiles: 'POST /api/designs/:id/print/tiles',
      cutPdf: 'POST /api/designs/:id/print/cut-pdf',
    },
  };
});

/** 设计器车系列表：静态车系 + 已采用草稿 */
app.get('/api/vehicles', async () => listAllVehicles());

app.post('/api/vehicles/adopt', async (req, reply) => {
  const body = (req.body ?? {}) as { draftId?: string; name?: string };
  if (!body.draftId) return reply.code(400).send({ error: '缺少 draftId' });
  const result = adoptDraft(body.draftId, body.name);
  if ('error' in result) return reply.code(400).send(result);
  return result;
});

app.delete('/api/vehicles/registry/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  return removeFromRegistry(id) ? { ok: true } : reply.code(404).send({ error: '车系不在注册表' });
});

/* --------------------------------- 打印校验 -------------------------------- */

app.get('/api/designs/:id/print', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const vehicle = resolveVehicle(design.vehicleId);
  const surfaces = printableSurfaces(design);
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

/** 印前检查：出图前把出血/跨缝/尺寸依据等经验规则跑一遍 */
app.get('/api/designs/:id/preflight', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const vehicle = resolveVehicle(design.vehicleId);
  return runPreflight({
    print: design.print,
    paint: design.paint,
    decals: design.decals,
    panels: listVehiclePanels(vehicle),
    liveryStyle: design.liveryStyle,
    surfaceSizes: design.surfaceSizes,
    surfaceCurvature: design.surfaceCurvature,
    paintLayerCount: design.paintLayers.length,
  });
});

app.post('/api/designs/:id/print/sheets', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });

  const surfaces = printableSurfaces(design);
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
  const manifest = await exportPrintSheets(withAnchors, resolveVehicle(withAnchors.vehicleId));
  persistDesign({ ...withAnchors, print: { ...withAnchors.print, lastCode: manifest.code } });
  return manifest;
});

/** 记录板件试贴回填：偏移、余量、照片；出图时并入补偿 */
app.patch('/api/designs/:id/panels/:panelId/check', async (req, reply) => {
  const { id, panelId } = req.params as { id: string; panelId: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });

  const body = (req.body ?? {}) as {
    offsetXMm?: number;
    offsetYMm?: number;
    marginMm?: number;
    photoUrl?: string;
    note?: string;
  };

  const check = {
    panelId,
    offsetXMm: Number(body.offsetXMm ?? 0),
    offsetYMm: Number(body.offsetYMm ?? 0),
    ...(body.marginMm !== undefined ? { marginMm: Number(body.marginMm) } : {}),
    ...(body.photoUrl ? { photoUrl: body.photoUrl } : {}),
    ...(body.note ? { note: body.note } : {}),
    checkedAt: new Date().toISOString(),
  };

  const next = {
    ...design,
    panelChecks: [...(design.panelChecks ?? []).filter((item) => item.panelId !== panelId), check],
    updatedAt: new Date().toISOString(),
  };
  return persistDesign(next);
});

app.delete('/api/designs/:id/panels/:panelId/check', async (req, reply) => {
  const { id, panelId } = req.params as { id: string; panelId: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  return persistDesign({
    ...design,
    panelChecks: (design.panelChecks ?? []).filter((item) => item.panelId !== panelId),
    updatedAt: new Date().toISOString(),
  });
});

/** 板件级出图：按车门等真实钣金件出 1:1 图，带 P1–P4 与参考点 */
app.post('/api/designs/:id/print/panels', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const vehicle = resolveVehicle(design.vehicleId);
  try {
    return await exportPanelSheets(design, vehicle);
  } catch (err) {
    app.log.error(err);
    return reply.code(500).send({ error: (err as Error).message });
  }
});

/** 1:1 分块打印包：按页出图，带拼版号、接缝重叠与对位标记 */
/** 刀线专色 PDF：Separation /CutContour，供割字机识别 */
app.post('/api/designs/:id/print/cut-pdf', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  try {
    return await exportCutPdf(design, resolveVehicle(design.vehicleId));
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

app.post('/api/designs/:id/print/tiles', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });

  const surfaces = printableSurfaces(design);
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
    persistDesign(withAnchors);
  }

  const body = (req.body ?? {}) as { paper?: string };
  const paper = ['A3', 'A2', 'A1', 'A0'].includes(body.paper ?? '') ? (body.paper as string) : 'A1';
  const manifest = await exportTiledSheets(withAnchors, resolveVehicle(withAnchors.vehicleId), paper);
  return manifest;
});

app.post('/api/designs/:id/print/verify', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { surface?: SurfaceId; measuredMm?: number; code?: string };
  if (!body.measuredMm || body.measuredMm < 10) return reply.code(400).send({ error: '请输入实测锚点间距（毫米）' });
  const surface = body.surface ?? design.decals[0]?.surface ?? 'hood';
  const frame = computeSheetFrame(design, resolveVehicle(design.vehicleId), surface);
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
    maskImageUrl?: string;
    name?: string;
  };
  if (!body.prompt) return reply.code(400).send({ error: '缺少 prompt' });
  const provider = listProviders().find((p) => p.id === body.providerId) ?? listProviders()[0];
  if (!provider) return reply.code(400).send({ error: '没有可用供应商' });
  try {
    const result = await generateWithProvider({
      provider,
      modelId: body.modelId,
      prompt: body.prompt,
      negativePrompt: body.negative,
      sourceImageUrl: body.sourceImageUrl,
      name: body.name,
      extra: body.maskImageUrl ? { maskImageUrl: body.maskImageUrl } : undefined,
    });
    return { ...result, asset: result.assets[0] };
  } catch (err) {
    return reply.code(502).send({ error: (err as Error).message });
  }
});

/** 卷材排版：按门店卷宽把板件排到一卷，出排版图 */
app.post('/api/designs/:id/print/nest', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { rollWidthMm?: number; gapMm?: number };
  const vehicle = resolveVehicle(design.vehicleId);
  try {
    return await exportNestSheet(design, vehicle, {
      rollWidthMm: body.rollWidthMm,
      gapMm: body.gapMm,
    });
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

/** 门店色样：新增 / 删除 */
app.post('/api/designs/:id/color-samples', async (req, reply) => {
  const { id } = req.params as { id: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const body = (req.body ?? {}) as { material?: string; code?: string; note?: string; photoUrl?: string };
  if (!body.material && !body.code) return reply.code(400).send({ error: '至少填材料或色号' });
  const sample = {
    id: `cs_${Math.random().toString(36).slice(2, 10)}`,
    material: body.material ?? '',
    code: body.code ?? '',
    note: body.note ?? '',
    photoUrl: body.photoUrl,
    createdAt: new Date().toISOString(),
  };
  const next: DesignDoc = {
    ...design,
    colorSamples: [...(design.colorSamples ?? []), sample],
    updatedAt: new Date().toISOString(),
  };
  return { design: persistDesign(next), sample };
});

app.delete('/api/designs/:id/color-samples/:sampleId', async (req, reply) => {
  const { id, sampleId } = req.params as { id: string; sampleId: string };
  const design = getDesign(id);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const next: DesignDoc = {
    ...design,
    colorSamples: (design.colorSamples ?? []).filter((s) => s.id !== sampleId),
    updatedAt: new Date().toISOString(),
  };
  return persistDesign(next);
});

/* --------------------------------- 任务队列 --------------------------------- */

/** 提交任务：返回 job，界面轮询进度 */
app.post('/api/jobs', async (req, reply) => {
  const body = (req.body ?? {}) as {
    type?: 'nest' | 'panels' | 'tiles' | 'ai-views' | 'cutpdf';
    designId?: string;
    params?: Record<string, unknown>;
  };
  if (!body.type) return reply.code(400).send({ error: '缺少任务类型' });
  if (!body.designId) return reply.code(400).send({ error: '缺少设计稿 id' });
  if (!['nest', 'panels', 'tiles', 'ai-views', 'cutpdf'].includes(body.type)) {
    return reply.code(400).send({ error: '未知任务类型' });
  }
  const design = getDesign(body.designId);
  if (!design) return reply.code(404).send({ error: '设计稿不存在' });
  const job = enqueueJob({
    type: body.type,
    designId: design.id,
    designName: design.name,
    params: body.params,
  });
  return { job, summary: jobSummary() };
});

app.get('/api/jobs', async () => ({ jobs: listJobs(), summary: jobSummary() }));

app.get('/api/jobs/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const job = getJob(id);
  if (!job) return reply.code(404).send({ error: '任务不存在' });
  return job;
});

app.post('/api/jobs/:id/cancel', async (req, reply) => {
  const { id } = req.params as { id: string };
  const job = cancelJob(id);
  if (!job) return reply.code(404).send({ error: '任务不存在' });
  return { job, summary: jobSummary() };
});

app.post('/api/jobs/:id/retry', async (req, reply) => {
  const { id } = req.params as { id: string };
  const job = retryJob(id);
  if (!job) return reply.code(404).send({ error: '任务不存在' });
  return { job, summary: jobSummary() };
});

/* --------------------------------- 供应商 --------------------------------- */

app.get('/api/providers', async () => listProviders());

/** 公共契约自描述（输入 / 输出 / 上下文 / 钩子） */
app.get('/api/providers/contract', async () => MEDIA_CONTRACT_DOC);

/** 已加载的适配器实现（含声明式配置字段，设置页据此渲染表单） */
app.get('/api/providers/implementations', async () => {
  const adapters = await listAdapters();
  return adapters.map((a) => ({
    id: a.id,
    name: a.name,
    description: a.description,
    capabilities: a.capabilities,
    configSchema: a.configSchema,
  }));
});

/** 生成可直接复制给其他 AI 的接入提示词（契约由服务端统一维护） */
app.get('/api/providers/integration-prompt', async (req) => {
  const query = (req.query ?? {}) as { name?: string; description?: string; kind?: string };
  const prompt = buildIntegrationPrompt({
    name: query.name,
    description: query.description,
    kind:
      query.kind === 'image.edit' || query.kind === 'video.generate'
        ? (query.kind as 'image.edit' | 'video.generate')
        : 'image.generate',
  });
  return { prompt, chars: prompt.length, version: MEDIA_CONTRACT_DOC.version };
});

/** 导入一份 TS 适配器：上传文件或粘贴源码，校验契约后注册为供应商 */
app.post('/api/providers/import-ts', async (req, reply) => {
  const body = (req.body ?? {}) as { source?: string; fileName?: string };
  const source = body.source ?? '';
  if (!source.trim()) return reply.code(400).send({ error: '没有收到 TS 代码' });
  if (!/defineMediaProvider\s*\(/.test(source)) {
    return reply.code(400).send({ error: '代码里没有调用 defineMediaProvider()，不是合规的媒体供应商实现' });
  }

  const declared = source.match(/id:\s*['"`]([a-z][a-z0-9-]{2,40})['"`]/);
  const fromFile = (body.fileName ?? '').replace(/\.(ts|js)$/i, '').toLowerCase();
  const id = declared?.[1] ?? (/^[a-z][a-z0-9-]{2,40}$/.test(fromFile) ? fromFile : '');
  if (!id) {
    return reply.code(400).send({ error: '无法确定适配器 id：请在代码里写 id: "my-vendor"，或用文件名 my-vendor.ts' });
  }

  fs.mkdirSync(CUSTOM_PROVIDER_DIR, { recursive: true });
  const file = path.join(CUSTOM_PROVIDER_DIR, `${id}.ts`);
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  fs.writeFileSync(file, source, 'utf8');
  invalidateAdapterCache();

  try {
    const check = await validateProviderFile(file);
    if (!check.ok) throw new Error(check.detail);
    const adapter = (await listAdapters(true)).find((a) => a.id === id);
    if (!adapter) throw new Error('模块未按契约导出 defineMediaProvider');

    const labelOf = (capabilities: readonly string[]) =>
      capabilities.includes('video.generate')
        ? '视频生成'
        : capabilities.includes('image.edit')
          ? '图片生成/编辑'
          : capabilities.includes('asset')
            ? '素材'
            : '图片生成';

    const provider = upsertProvider(
      listProviders().find((p) => p.runtime === id)?.id ?? null,
      {
        name: adapter.name,
        kindLabel: labelOf(adapter.capabilities),
        subtitle: `${id}.ts`,
        version: 'v0.1.0',
        runtime: id,
        models: adapter.capabilities
          .filter((c) => c !== 'asset')
          .map((kind) => ({
            id: `${id}-${kind.split('.')[1] ?? 'default'}`,
            name: `${adapter.name} · ${kind === 'image.edit' ? '编辑' : kind === 'video.generate' ? '视频' : '默认'}`,
            kind,
          })),
      },
    );

    const probe = await probeProvider(provider);
    return {
      provider,
      adapter: { id: adapter.id, name: adapter.name, capabilities: adapter.capabilities },
      file: path.relative(API_ROOT, file),
      validation: check,
      probe,
      replaced: !!previous,
    };
  } catch (err) {
    // 导入失败回滚到上一个文件，避免半成品留在磁盘
    if (previous !== null) fs.writeFileSync(file, previous, 'utf8');
    else fs.rmSync(file, { force: true });
    invalidateAdapterCache();
    return reply.code(400).send({ error: `导入失败：${(err as Error).message}` });
  }
});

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
    conversationId?: string;
    designId?: string;
    message?: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  };
  if (!body.message?.trim()) return reply.code(400).send({ error: '缺少 message' });

  const record = body.conversationId ? getConversationRecord(body.conversationId) : undefined;
  const designId = record?.designId ?? body.designId;
  const design = designId ? getDesign(designId) : undefined;
  if (!design) return reply.code(404).send({ error: '会话或设计稿不存在' });

  const history =
    body.history ??
    (record
      ? listConversationMessages(record.id)
          .filter((m) => m.text.trim())
          .slice(-8)
          .map((m) => ({ role: m.role, content: m.text }))
      : []);

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  const startedAt = new Date().toISOString();
  const assistantMessage = {
    id: newId('msg_'),
    role: 'assistant' as const,
    text: '',
    tools: [] as Array<{ callId: string; name: string; title: string; ok?: boolean; summary?: string }>,
    createdAt: startedAt,
    engine: undefined as 'llm' | 'rules' | undefined,
  };
  let metrics: ChatMetrics | undefined;

  const send = (event: ChatEvent) => {
    if (event.type === 'text') assistantMessage.text += event.delta;
    if (event.type === 'tool_call') {
      assistantMessage.tools.push({ callId: event.callId, name: event.name, title: event.title });
    }
    if (event.type === 'tool_result') {
      const target = assistantMessage.tools.find((t) => t.callId === event.callId);
      if (target) {
        target.ok = event.ok;
        target.summary = event.summary;
      }
    }
    if (event.type === 'metrics') metrics = event.metrics;
    if (event.type === 'done') assistantMessage.engine = event.engine;

    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  res.write(': connected\n\n');

  try {
    const result = await runChat({ design, message: body.message, history, emit: send });
    persistDesign(result.design);

    if (record) {
      appendConversationMessages(record.id, [
        {
          id: newId('msg_'),
          role: 'user',
          text: body.message,
          tools: [],
          createdAt: startedAt,
        },
        { ...assistantMessage, metrics },
      ]);
      touchConversation(record.id);
    }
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
