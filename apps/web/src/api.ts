import type { JobRecord, PreflightReport, VehicleSpec } from '@tokusya/shared';
import type {
  AiEngineConfig,
  ConversationMessage,
  ConversationSummary,
  Anchor,
  ChatEvent,
  DesignDoc,
  DesignVersion,
  MediaAsset,
  PrintManifest,
  Provider,
  RetargetReport,
  SurfaceId,
} from '@tokusya/shared';

export type CutPdfManifest = {
  code: string;
  url: string;
  pages: Array<{ panelId: string; panelName: string; paperMm: [number, number]; px: [number, number] }>;
  rasterDpi: number;
  /** 图案在 PDF 里的色彩空间 */
  imageColorSpace: 'DeviceCMYK';
  /** 色彩管理路径：系统 ICC / 内置 profile / 朴素换算 */
  iccProfile: 'system' | 'builtin' | 'naive';
  /** 图案总墨量统计 */
  ink: {
    pixels: number;
    maxPct: number;
    avgPct: number;
    limitPct: number;
    overLimitPixels: number;
    overLimitRatio: number;
  };
  spot: { name: string; colorspace: 'Separation'; tint: string };
  verified: {
    separation: boolean;
    spotName: string | null;
    pages: number;
    mediaBoxMm: Array<[number, number]>;
    imageColorSpaces: string[];
    hasDeviceRgb: boolean;
  };
  warnings: string[];
};

export type ShareLink = {
  token: string;
  designId: string;
  title: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  allowComments: boolean;
  path: string;
  active?: boolean;
  daysLeft?: number;
};

export type ShareComment = {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  /** 面内锚点（原点在面中心，±0.5 覆盖整面） */
  anchor?: { surface: SurfaceId; u: number; v: number };
};

export type DesignComment = ShareComment & { index: number };

export type DesignCommentLinks = {
  total: number;
  links: Array<{
    token: string;
    title: string;
    active: boolean;
    daysLeft: number;
    allowComments: boolean;
    comments: DesignComment[];
  }>;
};

export type ShareView = {
  share: { token: string; title: string; allowComments: boolean; daysLeft: number };
  design: DesignDoc;
  vehicle: { id: string; name: string; dimensions: VehicleSpec['dimensions'] };
  preview: { surface: SurfaceId; surfaceLabel: string; realWidthMm: number; realHeightMm: number; decalCount: number }[];
  print: DesignDoc['print'];
  comments: ShareComment[];
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      detail = data.error ?? detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export const api = {
  conversations: () => request<ConversationSummary[]>('/api/conversations'),
  conversation: (id: string) =>
    request<{
      conversation: ConversationSummary;
      design: DesignDoc;
      messages: ConversationMessage[];
      versions: DesignVersion[];
    }>(`/api/conversations/${id}`),
  createConversation: (body: { name?: string; vehicleId?: string } = {}) =>
    request<{ conversation: ConversationSummary; design: DesignDoc }>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  renameConversation: (id: string, name: string) =>
    request<ConversationSummary>(`/api/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteConversation: (id: string) =>
    request<{ ok: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' }),
  setConversationThumbnail: (id: string, dataUrl: string) =>
    request<{ url: string; conversation: ConversationSummary }>(`/api/conversations/${id}/thumbnail`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    }),

  photoMap: (body: {
    vehicleId: string;
    panelId: string;
    corners: [number, number][];
    point?: [number, number];
    sizeMm?: { widthMm: number; heightMm: number };
    imageAspect?: number;
  }) =>
    request<{ mapping: { u: number; v: number; mmPerUnitX: number; mmPerUnitY: number; inside: boolean } }>(
      '/api/photo/map',
      { method: 'POST', body: JSON.stringify(body) },
    ),

  photoDraft: (body: {
    vehicleId: string;
    panelId: string;
    mediaId: string;
    patternId?: string;
    corners: [number, number][];
    point?: [number, number];
    sizeMm?: { widthMm: number; heightMm: number };
    decalWidthMm?: number;
    name?: string;
  }) =>
    request<{
      design: DesignDoc;
      version: DesignVersion;
      conversation: ConversationSummary;
      mapping: { u: number; v: number; mmPerUnitX: number; mmPerUnitY: number; inside: boolean };
      notes: string[];
    }>('/api/photo/draft', { method: 'POST', body: JSON.stringify(body) }),

  retarget: (designId: string, body: { vehicleId: string; dryRun?: boolean; name?: string }) =>
    request<{
      dryRun?: boolean;
      report: RetargetReport;
      summary: string;
      preview?: DesignDoc;
      design?: DesignDoc;
      conversation?: ConversationSummary;
    }>(`/api/designs/${designId}/retarget`, { method: 'POST', body: JSON.stringify(body) }),

  health: () => request<{ ok: boolean; engine: string; ai: AiEngineConfig }>('/api/health'),

  designs: () => request<DesignDoc[]>('/api/designs'),
  design: (id: string) => request<DesignDoc>(`/api/designs/${id}`),
  createDesign: (body: Partial<DesignDoc>) =>
    request<DesignDoc>('/api/designs', { method: 'POST', body: JSON.stringify(body) }),
  patchDesign: (id: string, body: Partial<DesignDoc>) =>
    request<DesignDoc>(`/api/designs/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteDesign: (id: string) => request<{ ok: boolean }>(`/api/designs/${id}`, { method: 'DELETE' }),

  versions: (id: string) => request<DesignVersion[]>(`/api/designs/${id}/versions`),
  snapshot: (id: string, label: string) =>
    request<DesignVersion>(`/api/designs/${id}/versions`, { method: 'POST', body: JSON.stringify({ label }) }),
  restore: (id: string, versionId: string) =>
    request<DesignDoc>(`/api/designs/${id}/versions/${versionId}/restore`, { method: 'POST' }),

  generateAnchors: (id: string, surfaces: SurfaceId[]) =>
    request<DesignDoc>(`/api/designs/${id}/anchors`, { method: 'POST', body: JSON.stringify({ surfaces }) }),
  moveAnchor: (id: string, anchorId: string, patch: { u?: number; v?: number; label?: string }) =>
    request<DesignDoc>(`/api/designs/${id}/anchors/${anchorId}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  printPreview: (id: string) =>
    request<{ print: DesignDoc['print']; preview: unknown[]; anchors: Anchor[] }>(`/api/designs/${id}/print`),
  printSheets: (id: string) => request<PrintManifest>(`/api/designs/${id}/print/sheets`, { method: 'POST' }),
  patchPanelCheck: (
    id: string,
    panelId: string,
    body: { offsetXMm: number; offsetYMm: number; marginMm?: number; photoUrl?: string; note?: string },
  ) =>
    request<DesignDoc>(`/api/designs/${id}/panels/${panelId}/check`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  clearPanelCheck: (id: string, panelId: string) =>
    request<DesignDoc>(`/api/designs/${id}/panels/${panelId}/check`, { method: 'DELETE' }),
  printPanels: (id: string) =>
    request<{
      code: string;
      vehicleName: string;
      warnings: string[];
      panels: Array<{
        panelId: string;
        name: string;
        surface: string;
        widthMm: number;
        heightMm: number;
        scale: number;
        bleedMm: number;
        checked: boolean;
        offsetXMm: number;
        offsetYMm: number;
        paperKey: string;
        url: string;
        code: string;
        overlapMm?: number;
        hasCutLine?: boolean;
      }>;
      seams: Array<{
        code: string;
        surface: string;
        u: number;
        panels: [string, string];
        decals: Array<{ id: string; name: string }>;
      }>;
    }>(`/api/designs/${id}/print/panels`, { method: 'POST' }),
  createShare: (id: string, body: { title?: string; expiresInDays?: number | null; allowComments?: boolean }) =>
    request<ShareLink>(`/api/designs/${id}/share`, { method: 'POST', body: JSON.stringify(body) }),

  listShares: (id: string) => request<ShareLink[]>(`/api/designs/${id}/shares`),

  preflight: (id: string) => request<PreflightReport>(`/api/designs/${id}/preflight`),

  /** 刀线专色 PDF（Separation /CutContour） */
  cutPdf: (id: string) => request<CutPdfManifest>(`/api/designs/${id}/print/cut-pdf`, { method: 'POST' }),

  /** 工作台侧：各分享链接下的批注（编号与分享页一致） */
  designComments: (id: string) => request<DesignCommentLinks>(`/api/designs/${id}/comments`),

  revokeShare: (token: string) => request<{ ok: boolean }>(`/api/shares/${token}`, { method: 'DELETE' }),

  /** 公开接口：不依赖本地设计稿状态 */
  share: (token: string) => request<ShareView>(`/api/share/${token}`),

  addShareComment: (token: string, body: { author?: string; body: string }) =>
    request<ShareComment>(`/api/share/${token}/comments`, { method: 'POST', body: JSON.stringify(body) }),

  listJobs: () =>
    request<{ jobs: JobRecord[]; summary: Record<string, number> }>('/api/jobs'),

  enqueueJob: (body: {
    type: 'nest' | 'panels' | 'tiles' | 'ai-views' | 'cutpdf';
    designId: string;
    params?: Record<string, unknown>;
  }) =>
    request<{ job: JobRecord; summary: Record<string, number> }>('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getJob: (id: string) => request<JobRecord>(`/api/jobs/${id}`),

  cancelJob: (id: string) =>
    request<{ job: JobRecord; summary: Record<string, number> }>(`/api/jobs/${id}/cancel`, { method: 'POST' }),

  retryJob: (id: string) =>
    request<{ job: JobRecord; summary: Record<string, number> }>(`/api/jobs/${id}/retry`, { method: 'POST' }),

  printNest: (id: string, body: { rollWidthMm?: number; gapMm?: number }) =>
    request<{
      code: string;
      rollWidthMm: number;
      rollLengthMm: number;
      utilization: number;
      gapMm: number;
      pieces: Array<{ panelId: string; name: string; x: number; y: number; width: number; height: number }>;
      url: string;
      warnings: string[];
    }>(`/api/designs/${id}/print/nest`, { method: 'POST', body: JSON.stringify(body) }),

  addColorSample: (id: string, body: { material?: string; code?: string; note?: string; photoUrl?: string }) =>
    request<{ design: DesignDoc }>(`/api/designs/${id}/color-samples`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  removeColorSample: (id: string, sampleId: string) =>
    request<DesignDoc>(`/api/designs/${id}/color-samples/${sampleId}`, { method: 'DELETE' }),

  printTiles: (id: string, paper = 'A1') =>
    request<{
      code: string;
      scale: '1:1';
      paper: string;
      warnings: string[];
      surfaces: Array<{
        surface: string;
        surfaceLabel: string;
        realWidthMm: number;
        realHeightMm: number;
        outputWidthMm: number;
        outputHeightMm: number;
        deviceScale: number;
        cols: number;
        rows: number;
        tileWidthMm: number;
        tileHeightMm: number;
        overlapMm: number;
        tiles: Array<{ row: number; col: number; url: string; code: string; x0: number; y0: number }>;
      }>;
    }>(`/api/designs/${id}/print/tiles`, { method: 'POST', body: JSON.stringify({ paper }) }),
  verifyPrint: (id: string, body: { surface: SurfaceId; measuredMm: number; code?: string }) =>
    request<{ print: DesignDoc['print']; expectedMm: number; deltaPct: number; scaleFactor: number }>(
      `/api/designs/${id}/print/verify`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  media: () => request<MediaAsset[]>('/api/media'),
  uploadMedia: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<MediaAsset>('/api/media/upload', { method: 'POST', body: form });
  },
  importMedia: (url: string) =>
    request<MediaAsset>('/api/media/import', { method: 'POST', body: JSON.stringify({ url }) }),
  deleteMedia: (id: string) => request<{ ok: boolean }>(`/api/media/${id}`, { method: 'DELETE' }),
  mirrorSide: (id: string, from?: 'left' | 'right') =>
    request<{ design: DesignDoc; mirrored: boolean }>(`/api/designs/${id}/mirror-side`, {
      method: 'POST',
      body: JSON.stringify({ from }),
    }),

  generateMedia: (body: {
    providerId?: string;
    modelId?: string;
    prompt: string;
    negative?: string;
    sourceImageUrl?: string;
    maskImageUrl?: string;
    name?: string;
  }) => request<{ asset: MediaAsset }>('/api/media/generate', { method: 'POST', body: JSON.stringify(body) }),

  providers: () => request<Provider[]>('/api/providers'),
  providerImplementations: () =>
    request<
      Array<{
        id: string;
        name: string;
        description: string;
        capabilities: string[];
        configSchema: Array<{
          key: string;
          label: string;
          type: 'string' | 'number' | 'boolean' | 'select' | 'text' | 'secret';
          required?: boolean;
          placeholder?: string;
          help?: string;
          options?: Array<{ value: string; label: string }>;
          default?: string | number | boolean;
        }>;
      }>
    >('/api/providers/implementations'),
  providerContract: () =>
    request<{
      version: string;
      entry: string;
      request: Array<{ key: string; type: string; required?: boolean; note: string }>;
      artifact: Array<{ key: string; type: string; required?: boolean; note: string }>;
      context: Array<{ key: string; type: string; note: string }>;
      hooks: Array<{ key: string; note: string }>;
    }>('/api/providers/contract'),
  integrationPrompt: (params: { name?: string; description?: string; kind?: string }) => {
    const search = new URLSearchParams();
    if (params.name) search.set('name', params.name);
    if (params.description) search.set('description', params.description);
    if (params.kind) search.set('kind', params.kind);
    return request<{ prompt: string; chars: number; version: string }>(
      `/api/providers/integration-prompt?${search.toString()}`,
    );
  },
  importProviderTs: (body: { source: string; fileName?: string }) =>
    request<{
      provider: Provider;
      adapter: { id: string; name: string; capabilities: string[] };
      file: string;
      validation: { ok: boolean; detail: string };
      probe: { ok: boolean; detail: string };
      replaced: boolean;
    }>('/api/providers/import-ts', { method: 'POST', body: JSON.stringify(body) }),
  createProvider: (body: Partial<Provider>) =>
    request<Provider>('/api/providers', { method: 'POST', body: JSON.stringify(body) }),
  patchProvider: (id: string, body: Partial<Provider>) =>
    request<Provider>(`/api/providers/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteProvider: (id: string) => request<{ ok: boolean }>(`/api/providers/${id}`, { method: 'DELETE' }),
  probeProvider: (id: string) =>
    request<{ ok: boolean; detail: string }>(`/api/providers/${id}/probe`, { method: 'POST' }),
  uploadWorkflow: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ ok: boolean; detected: Record<string, unknown> }>(`/api/providers/${id}/workflow`, {
      method: 'POST',
      body: form,
    });
  },

  settings: () => request<{ ai: AiEngineConfig; ui: { grid: boolean; environment: string } }>('/api/settings'),
  patchAi: (body: Record<string, unknown>) =>
    request<AiEngineConfig>('/api/settings/ai', { method: 'PATCH', body: JSON.stringify(body) }),
};

export interface ChatHandlers {
  onEvent: (event: ChatEvent) => void;
  signal?: AbortSignal;
}

export async function chatStream(
  body: {
    conversationId?: string;
    designId?: string;
    message: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  },
  handlers: ChatHandlers,
): Promise<void> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: handlers.signal,
  });
  if (!res.ok || !res.body) throw new Error(`对话服务不可用：${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read().catch((err: Error) => {
      if (err.name === 'AbortError') return { done: true, value: undefined } as ReadableStreamReadResult<Uint8Array>;
      throw err;
    });
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf('\n\n');
    while (index >= 0) {
      const chunk = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (line) {
        try {
          handlers.onEvent(JSON.parse(line.slice(6)) as ChatEvent);
        } catch {
          /* 忽略心跳等非 JSON 行 */
        }
      }
      index = buffer.indexOf('\n\n');
    }
  }
}