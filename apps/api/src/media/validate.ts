import { pathToFileURL } from 'node:url';
import type { MediaProvider } from '@tokusya/shared';
import { invalidateAdapterCache } from './registry';

/** 导入前自检：能加载、按契约导出、关键钩子齐全 */
export async function validateProviderFile(file: string): Promise<{ ok: boolean; detail: string }> {
  try {
    invalidateAdapterCache();
    const mod = (await import(`${pathToFileURL(file).href}?v=${Date.now()}`)) as { default?: MediaProvider };
    const provider = mod.default;
    if (!provider) return { ok: false, detail: '缺少默认导出（export default defineMediaProvider({...})）' };
    if (typeof provider.id !== 'string' || !provider.id) return { ok: false, detail: '缺少 id' };
    if (typeof provider.generate !== 'function') return { ok: false, detail: '未实现 generate()' };
    if (!provider.capabilities?.length) return { ok: false, detail: '未声明 capabilities' };
    if (!Array.isArray(provider.configSchema)) return { ok: false, detail: '未声明 configSchema' };
    if (typeof provider.validateConfig !== 'function') return { ok: false, detail: '未实现 validateConfig()' };
    if (typeof provider.probe !== 'function') return { ok: false, detail: '未实现 probe()' };
    return {
      ok: true,
      detail: `契约自检通过：${provider.name}（${provider.capabilities.join(' / ')}，${provider.configSchema.length} 个配置字段）`,
    };
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
}