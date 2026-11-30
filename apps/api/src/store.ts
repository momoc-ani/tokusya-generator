import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  aiEnginePatchSchema,
  defaultAnchorsForSurface,
  createDesign,
  designInputSchema,
  DEFAULT_PAINT,
  DEFAULT_VEHICLE_ID,
  type AiEngineConfig,
  type DesignDoc,
  type DesignVersion,
  type MediaAsset,
  type Provider,
} from '@tokusya/shared';
import { BUILTIN_PATTERNS } from './media/builtin';

export const API_ROOT = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = process.env.TOKUSYA_DATA_DIR
  ? path.resolve(process.env.TOKUSYA_DATA_DIR)
  : path.join(API_ROOT, 'data');

const DESIGN_DIR = path.join(DATA_DIR, 'designs');
const VERSION_DIR = path.join(DATA_DIR, 'versions');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const WORKFLOW_DIR = path.join(DATA_DIR, 'workflows');
const PROVIDER_FILE = path.join(DATA_DIR, 'providers.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

export function ensureDirs() {
  for (const dir of [DATA_DIR, DESIGN_DIR, VERSION_DIR, MEDIA_DIR, WORKFLOW_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const newId = (prefix = '') => prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 16);

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/* ---------------------------------- 设计稿 --------------------------------- */

export function listDesigns(): DesignDoc[] {
  return fs
    .readdirSync(DESIGN_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson<DesignDoc | null>(path.join(DESIGN_DIR, f), null))
    .filter((d): d is DesignDoc => !!d)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getDesign(id: string): DesignDoc | undefined {
  return readJson<DesignDoc | undefined>(path.join(DESIGN_DIR, `${id}.json`), undefined);
}

export function persistDesign(doc: DesignDoc): DesignDoc {
  writeJson(path.join(DESIGN_DIR, `${doc.id}.json`), doc);
  return doc;
}

export function createNewDesign(input?: unknown): DesignDoc {
  const parsed = designInputSchema.parse({
    name: '未命名痛车',
    vehicleId: DEFAULT_VEHICLE_ID,
    paint: DEFAULT_PAINT,
    decals: [],
    camera: { yaw: 32, pitch: 12, distance: 8.4 },
    ...(input && typeof input === 'object' ? input : {}),
  });
  const doc = createDesign({ ...parsed, id: newId('dsg_') });
  return persistDesign(doc);
}

export function patchDesign(id: string, patch: unknown): DesignDoc | undefined {
  const current = getDesign(id);
  if (!current) return undefined;
  const merged = { ...current, ...(patch as object) };
  const parsed = designInputSchema.parse(merged);
  const doc: DesignDoc = { ...parsed, id: current.id, createdAt: current.createdAt, updatedAt: new Date().toISOString() };
  return persistDesign(doc);
}

export function deleteDesign(id: string) {
  const file = path.join(DESIGN_DIR, `${id}.json`);
  if (fs.existsSync(file)) fs.rmSync(file);
  const vfile = path.join(VERSION_DIR, `${id}.json`);
  if (fs.existsSync(vfile)) fs.rmSync(vfile);
}

/* ---------------------------------- 版本 ---------------------------------- */

export function listVersions(designId: string): DesignVersion[] {
  const file = path.join(VERSION_DIR, `${designId}.json`);
  const versions = readJson<DesignVersion[]>(file, []);
  // 老数据没有 seq，按时间顺序补齐，保证「第 N 版」连续
  let changed = false;
  versions.forEach((version, index) => {
    if (!version.seq) {
      version.seq = index + 1;
      changed = true;
    }
  });
  if (changed) writeJson(file, versions);
  return versions;
}

export function addVersion(designId: string, label: string, source: DesignVersion['source'], doc: DesignDoc) {
  const versions = listVersions(designId);
  const seq = versions.reduce((max, item) => Math.max(max, item.seq ?? 0), 0) + 1;
  const version: DesignVersion = {
    id: newId('ver_'),
    designId,
    seq,
    label,
    source,
    doc,
    createdAt: new Date().toISOString(),
  };
  versions.push(version);
  writeJson(path.join(VERSION_DIR, `${designId}.json`), versions.slice(-60));
  return version;
}

export function restoreVersion(designId: string, versionId: string): DesignDoc | undefined {
  const versions = listVersions(designId);
  const version = versions.find((v) => v.id === versionId);
  if (!version) return undefined;
  const seq = version.seq ?? versions.indexOf(version) + 1;
  const doc: DesignDoc = { ...version.doc, id: designId, updatedAt: new Date().toISOString() };
  persistDesign(doc);
  addVersion(designId, `恢复自第 ${seq} 版`, 'restore', doc);
  return doc;
}

/* ---------------------------------- 素材 ---------------------------------- */

const MEDIA_INDEX = path.join(DATA_DIR, 'media.json');

export function listMedia(): MediaAsset[] {
  return readJson<MediaAsset[]>(MEDIA_INDEX, []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function addMedia(asset: Omit<MediaAsset, 'id' | 'createdAt'> & { id?: string }): MediaAsset {
  const list = readJson<MediaAsset[]>(MEDIA_INDEX, []);
  const item: MediaAsset = {
    ...asset,
    id: asset.id ?? newId('med_'),
    createdAt: new Date().toISOString(),
  };
  list.push(item);
  writeJson(MEDIA_INDEX, list);
  return item;
}

export function removeMedia(id: string): boolean {
  const list = readJson<MediaAsset[]>(MEDIA_INDEX, []);
  const target = list.find((m) => m.id === id);
  if (!target) return false;
  writeJson(
    MEDIA_INDEX,
    list.filter((m) => m.id !== id),
  );
  if (target.url.startsWith('/files/')) {
    const rel = target.url.replace('/files/', '');
    const abs = path.resolve(MEDIA_DIR, rel);
    if (abs.startsWith(MEDIA_DIR) && fs.existsSync(abs)) fs.rmSync(abs);
  }
  return true;
}

/** 轻量尺寸嗅探：只读文件头，避免引入图像解码依赖 */
export function sniffImageSize(buf: Buffer): { width: number; height: number } {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) {
          off++;
          continue;
        }
        const marker = buf[off + 1];
        const len = buf.readUInt16BE(off + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
        }
        off += 2 + len;
      }
    }
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      if (buf.toString('ascii', 12, 16) === 'VP8X') {
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      }
    }
  } catch {
    /* 嗅探失败不阻塞上传 */
  }
  return { width: 0, height: 0 };
}

/* -------------------------------- 供应商 --------------------------------- */

function seedProviders(): Provider[] {
  const now = new Date().toISOString();
  const mk = (p: Omit<Provider, 'createdAt' | 'updatedAt' | 'enabled' | 'builtin'> & { builtin?: boolean }) =>
    ({ enabled: true, builtin: false, ...p, createdAt: now, updatedAt: now }) as Provider;

  return [
    mk({
      id: 'local-flux2-klein',
      name: '本地 FLUX.2 Klein 9B',
      kindLabel: '图片生成',
      subtitle: 'localFluxKlein.ts',
      version: 'v2.1.0',
      runtime: 'comfyui',
      models: [{ id: 'flux2-klein-9b', name: 'FLUX.2 Klein 9B', kind: 'image.generate' }],
      config: {
        baseUrl: 'http://192.168.38.226:8190',
        workflow: 'flux2-klein-9b.api.json',
        promptNode: '6',
        seedNode: '25',
        outputNode: '9',
        timeoutSec: 240,
      },
    }),
    mk({
      id: 'local-minimax-h3',
      name: '本地 MiniMax H3',
      kindLabel: '视频生成',
      subtitle: 'localMinimaxH3.ts',
      version: 'v2.8.1',
      runtime: 'comfyui',
      models: [{ id: 'minimax-h3-video', name: 'MiniMax H3 Video', kind: 'video.generate' }],
      config: {
        baseUrl: 'http://192.168.38.226:8190',
        workflow: 'minimax-h3-video.api.json',
        timeoutSec: 600,
      },
    }),
    mk({
      id: 'local-minimax-h3-image',
      name: '本地 MiniMax H3 Image',
      kindLabel: '图片生成/编辑',
      subtitle: 'localMinimaxH3Image.ts',
      version: 'v2.1.0',
      runtime: 'comfyui',
      models: [
        { id: 'minimax-h3-t2i', name: 'MiniMax H3 · 文生图', kind: 'image.generate' },
        { id: 'minimax-h3-edit', name: 'MiniMax H3 · 图像编辑', kind: 'image.edit' },
      ],
      config: {
        baseUrl: 'http://192.168.38.226:8190',
        workflow: 'image_minimax_h3_image_t2i.api.json',
        timeoutSec: 240,
      },
    }),
    mk({
      id: 'local-qwen-image',
      name: '本地 Qwen-Image 2.1',
      kindLabel: '图像生成与编辑',
      subtitle: 'localQwenImage2.1.ts',
      version: 'v2.0.0',
      runtime: 'comfyui',
      models: [{ id: 'qwen-image-2.1', name: 'Qwen-Image 2.1', kind: 'image.generate' }],
      config: {
        baseUrl: 'http://192.168.38.226:8190',
        workflow: 'qwen-image-2.1.api.json',
        timeoutSec: 240,
      },
    }),
    mk({
      id: 'internal-upload',
      name: '内置素材上传',
      kindLabel: '素材',
      subtitle: 'builtinUpload.ts',
      version: 'v1.0.0',
      runtime: 'upload',
      builtin: true,
      models: [{ id: 'upload', name: '本地上传', kind: 'asset' }],
      config: {},
    }),
    mk({
      id: 'internal-url',
      name: 'URL 导入',
      kindLabel: '素材',
      subtitle: 'urlImport.ts',
      version: 'v1.0.0',
      runtime: 'url-import',
      builtin: true,
      models: [{ id: 'url', name: '网络图片导入', kind: 'asset' }],
      config: {},
    }),
  ];
}

export function listProviders(): Provider[] {
  if (!fs.existsSync(PROVIDER_FILE)) {
    const seeded = seedProviders();
    writeJson(PROVIDER_FILE, seeded);
    return seeded;
  }
  return readJson<Provider[]>(PROVIDER_FILE, []);
}

export function saveProviders(list: Provider[]) {
  writeJson(PROVIDER_FILE, list);
}

export function upsertProvider(id: string | null, input: Partial<Provider>): Provider {
  const list = listProviders();
  const now = new Date().toISOString();
  if (id) {
    const idx = list.findIndex((p) => p.id === id);
    if (idx >= 0) {
      const merged: Provider = {
        ...list[idx],
        ...input,
        id: list[idx].id,
        builtin: list[idx].builtin,
        config: { ...list[idx].config, ...(input.config ?? {}) },
        updatedAt: now,
      };
      list[idx] = merged;
      saveProviders(list);
      return merged;
    }
  }
  const provider: Provider = {
    id: newId('prv_'),
    name: input.name ?? '自定义供应商',
    kindLabel: input.kindLabel ?? '图片生成',
    subtitle: input.subtitle ?? 'customProvider.ts',
    version: input.version ?? 'v1.0.0',
    runtime: input.runtime ?? 'comfyui',
    models: input.models ?? [],
    config: input.config ?? {},
    enabled: input.enabled ?? true,
    builtin: false,
    createdAt: now,
    updatedAt: now,
  };
  list.push(provider);
  saveProviders(list);
  return provider;
}

export function removeProvider(id: string): boolean {
  const list = listProviders();
  const target = list.find((p) => p.id === id);
  if (!target || target.builtin) return false;
  saveProviders(list.filter((p) => p.id !== id));
  return true;
}

/* --------------------------------- 设置 ---------------------------------- */

export interface StoredSettings {
  ai: { baseUrl: string; model: string; apiKey: string; temperature: number; maxSteps: number };
  ui: { grid: boolean; environment: 'studio' | 'sunset' | 'night' };
}

const DEFAULT_SETTINGS: StoredSettings = {
  ai: {
    baseUrl: process.env.OPENAI_BASE_URL ?? '',
    model: process.env.OPENAI_MODEL ?? 'qwen-plus',
    apiKey: process.env.OPENAI_API_KEY ?? '',
    temperature: 0.4,
    maxSteps: 6,
  },
  ui: { grid: true, environment: 'studio' },
};

export function getSettings(): StoredSettings {
  const stored = readJson<Partial<StoredSettings>>(SETTINGS_FILE, {});
  return {
    ai: { ...DEFAULT_SETTINGS.ai, ...(stored.ai ?? {}) },
    ui: { ...DEFAULT_SETTINGS.ui, ...(stored.ui ?? {}) },
  };
}

export function patchAiSettings(patch: unknown): AiEngineConfig {
  const parsed = aiEnginePatchSchema.parse(patch);
  const current = getSettings();
  const ai = { ...current.ai, ...parsed };
  writeJson(SETTINGS_FILE, { ...current, ai });
  return publicAiConfig(ai);
}

export function publicAiConfig(ai = getSettings().ai): AiEngineConfig {
  return {
    baseUrl: ai.baseUrl,
    model: ai.model,
    temperature: ai.temperature,
    maxSteps: ai.maxSteps,
    hasApiKey: ai.apiKey.length > 0,
  };
}

export function resolveAiKey(): string {
  return getSettings().ai.apiKey || process.env.OPENAI_API_KEY || '';
}

/* --------------------------------- 种子数据 -------------------------------- */

export function seedIfEmpty() {
  ensureDirs();
  listProviders();

  const media = listMedia();
  const dir = path.join(MEDIA_DIR, 'builtin');
  fs.mkdirSync(dir, { recursive: true });
  for (const pattern of BUILTIN_PATTERNS) {
    const id = `med_builtin_${pattern.id}`;
    if (media.some((m) => m.id === id)) continue;
    fs.writeFileSync(path.join(dir, `${pattern.id}.svg`), pattern.svg, 'utf8');
    addMedia({
      id,
      name: pattern.name,
      url: `/files/builtin/${pattern.id}.svg`,
      width: pattern.svg.includes('width="1200"') ? 1200 : 640,
      height: pattern.svg.includes('height="1200"') ? 1200 : 640,
      tags: pattern.tags,
      source: 'builtin',
    });
  }

  if (listDesigns().length === 0) {
    const created = createNewDesign({ name: 'G6 · 樱色巡游' });
    const doc: DesignDoc = {
      ...created,
      paint: { ...DEFAULT_PAINT, color: '#f2b9d0', metalness: 0.35, roughness: 0.3 },
      anchors: [...defaultAnchorsForSurface('hood'), ...defaultAnchorsForSurface('right')],
      decals: [
        {
          id: newId('dec_'),
          name: '樱花乱舞',
          url: '/files/builtin/sakura.svg',
          surface: 'hood',
          u: 0.02,
          v: 0.05,
          width: 0.56,
          height: 0.56,
          rotation: -8,
          opacity: 0.95,
          blend: 'normal',
          flipX: false,
          visible: true,
          mediaId: 'med_builtin_sakura',
        },
        {
          id: newId('dec_'),
          name: '霓虹星屑',
          url: '/files/builtin/neon-stars.svg',
          surface: 'right',
          u: -0.08,
          v: 0.02,
          width: 0.62,
          height: 0.58,
          rotation: 0,
          opacity: 0.9,
          blend: 'normal',
          flipX: false,
          visible: true,
          mediaId: 'med_builtin_neon-stars',
        },
      ],
    };
    persistDesign(doc);
    addVersion(doc.id, '初始设计', 'manual', doc);
  }
}