import { defineMediaProvider, type MediaProvider } from '@tokusya/shared';

/**
 * 素材类「供应商」：不生成内容，只声明素材入库通道。
 * 放在同一份注册表里，UI 才能用一套卡片展示全部媒体来源。
 */

const uploadProvider = defineMediaProvider({
  id: 'upload',
  name: '本地上传',
  description: '拖拽 / 选择本地图片入素材库',
  capabilities: ['asset'],
  configSchema: [],
  validateConfig: () => ({ ok: true, errors: [] }),
  async probe() {
    return { ok: true, detail: '本地能力，无需连接' };
  },
  async generate() {
    throw new Error('本地上传不支持生成，请使用素材上传入口');
  },
});

const urlImportProvider = defineMediaProvider({
  id: 'url-import',
  name: 'URL 导入',
  description: '把网络图片抓取到素材库',
  capabilities: ['asset'],
  configSchema: [
    { key: 'allowHosts', label: '白名单域名', type: 'text', help: '逗号分隔，留空不限制' },
  ],
  validateConfig: () => ({ ok: true, errors: [] }),
  async probe() {
    return { ok: true, detail: '本地能力，无需连接' };
  },
  async generate() {
    throw new Error('URL 导入不支持生成，请使用素材导入入口');
  },
});

export const assetProviders: MediaProvider[] = [uploadProvider, urlImportProvider];