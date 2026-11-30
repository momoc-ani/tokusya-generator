import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MediaProvider } from '@tokusya/shared';
import { DATA_DIR } from '../store';
import comfyui from './providers/comfyui';
import openaiImages from './providers/openai-images';
import { assetProviders } from './providers/assets';

/** 开发者 / AI 新增的 TS 实现放在这里，启动后自动加载 */
export const CUSTOM_PROVIDER_DIR = path.join(DATA_DIR, 'providers');

let cache: Map<string, MediaProvider> | null = null;

async function loadCustom(): Promise<MediaProvider[]> {
  fs.mkdirSync(CUSTOM_PROVIDER_DIR, { recursive: true });
  const files = fs
    .readdirSync(CUSTOM_PROVIDER_DIR)
    .filter((f) => (f.endsWith('.ts') || f.endsWith('.js')) && !f.endsWith('.test.ts'));
  const loaded: MediaProvider[] = [];
  for (const file of files) {
    try {
      // 加时间戳绕过 ESM 缓存，改完文件重新检测即可生效
      const mod = (await import(`${pathToFileURL(path.join(CUSTOM_PROVIDER_DIR, file)).href}?v=${Date.now()}`)) as {
        default?: MediaProvider;
        provider?: MediaProvider;
      };
      const provider = mod.default ?? mod.provider;
      if (provider?.id && typeof provider.generate === 'function') loaded.push(provider);
      else console.warn(`[media] ${file} 未按契约导出 defineMediaProvider(...)`);
    } catch (err) {
      console.error(`[media] 加载自定义供应商 ${file} 失败：${(err as Error).message}`);
    }
  }
  return loaded;
}

export async function listAdapters(force = false): Promise<MediaProvider[]> {
  if (cache && !force) return [...cache.values()];
  const map = new Map<string, MediaProvider>();
  for (const provider of [comfyui, openaiImages, ...assetProviders]) map.set(provider.id, provider);
  for (const provider of await loadCustom()) map.set(provider.id, provider);
  cache = map;
  return [...map.values()];
}

export async function getAdapter(id: string): Promise<MediaProvider | undefined> {
  const adapters = await listAdapters();
  return adapters.find((a) => a.id === id);
}

export async function adapterIds(): Promise<string[]> {
  return (await listAdapters()).map((a) => a.id);
}

export function invalidateAdapterCache() {
  cache = null;
}