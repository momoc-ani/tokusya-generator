import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DesignDoc } from '@tokusya/shared';

// 必须在导入 store 之前指向临时数据目录，避免污染项目 data/
process.env.TOKUSYA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tokusya-livery-tools-'));

let editorMod: typeof import('./tools');
let liveryMod: typeof import('./liveryTools');
let store: typeof import('../store');

function baseDesign(): DesignDoc {
  return {
    id: 'dsg_livery_test',
    name: '意图工具测试稿',
    vehicleId: 'g6-official',
    paint: { color: '#e6e8ef', metalness: 0.2, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.1 },
    decals: [],
    anchors: [],
    camera: { yaw: -90, pitch: 4, distance: 8.4 },
    panelChecks: [],
    print: {
      paper: 'A1',
      orientation: 'landscape',
      anchorMarginMm: 14,
      calibrationMm: 100,
      scaleFactor: 1,
      bleedMm: 10,
      materialStretchPct: 0,
      cutLineColor: '#ff00ff',
      seamOverlapMm: 12,
    },
    wrap: { enabled: false, url: '', scale: 1.1, offsetX: 0, offsetY: 0, rotation: 0, opacity: 0.94 },
    surfaceSizes: {},
    surfaceCurvature: {},
    paintLayers: [],
    cutPaths: [],
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  } as unknown as DesignDoc;
}

function newEditor() {
  return new editorMod.DesignEditor(baseDesign());
}

beforeAll(async () => {
  store = await import('../store');
  editorMod = await import('./tools');
  liveryMod = await import('./liveryTools');
  store.addMedia({
    name: '角色立绘',
    url: '/files/character.png',
    source: 'upload',
    tags: ['角色'],
    width: 1024,
    height: 1387,
  });
  store.addMedia({
    name: '底纹背景',
    url: '/files/bg.png',
    source: 'upload',
    tags: ['底纹'],
    width: 2048,
    height: 2048,
  });
});

function findMedia(name: string): string {
  const asset = store.listMedia().find((m) => m.name === name);
  if (!asset) throw new Error(`素材 ${name} 未注册`);
  return asset.id;
}

describe('compose_livery · 涂装风格与背景', () => {
  it('不指定风格时默认大留白，稿子上被标成 sparse', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool('compose_livery', { paint_color: '#ffffff' }, editor);
    expect(outcome?.ok).toBe(true);
    expect(editor.doc.liveryStyle).toBe('sparse');
  });

  it('满版风格：稿子标成 full-wrap，背景铺满整面', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool(
      'compose_livery',
      {
        style: 'full-wrap',
        background_media_id: findMedia('底纹背景'),
        background_surface: 'left',
      },
      editor,
    );
    expect(outcome?.ok).toBe(true);
    expect(editor.doc.liveryStyle).toBe('full-wrap');
    expect(outcome?.summary).toContain('满版/带背景');

    const bg = editor.doc.decals.find((d) => d.mediaId === findMedia('底纹背景'));
    expect(bg).toBeTruthy();
    expect(bg!.surface).toBe('left');
    // 满幅：宽高各等于一面
    expect(bg!.width).toBe(1);
    expect(bg!.height).toBe(1);
    expect(bg!.u).toBe(0);
    expect(bg!.v).toBe(0);
  });

  it('满版风格但没给背景素材时如实提示，不静默', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool('compose_livery', { style: 'full-wrap' }, editor);
    expect(outcome?.ok).toBe(true);
    expect(outcome?.summary).toContain('底图需客户确认');
  });

  it('背景素材不存在时明确报错，不编造', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool(
      'compose_livery',
      { background_media_id: 'med_not_exist' },
      editor,
    );
    expect(outcome?.ok).toBe(false);
    expect(outcome?.summary).toContain('不存在');
  });
});

describe('place_character · 角色落在前门且不压 B 柱', () => {
  it('角色落在左前门板件内，横向不越过 B 柱（0.56–0.59）', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool(
      'place_character',
      { media_id: findMedia('角色立绘'), panel: 'front-door-l' },
      editor,
    );
    expect(outcome?.ok).toBe(true);
    const decal = editor.doc.decals[0];
    expect(decal.panelId).toBe('front-door-l');
    expect(decal.surface).toBe('left');
    // 面内 u → 0..1 的 s 坐标，必须落在前门 [0.59, 0.97] 内
    const s = decal.u + 0.5;
    expect(s).toBeGreaterThanOrEqual(0.59);
    expect(s).toBeLessThanOrEqual(0.97);
    // 半宽也不能越出前门后缘
    const half = (decal.width / 2) * 0.5;
    expect(s - half).toBeGreaterThan(0.59);
  });
});

describe('add_band · 色带跨缝要被拆片', () => {
  it('横贯侧身时报告跨了几条缝', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool(
      'add_band',
      { color: '#6b3fa0', surface: 'left', from: 0.05, to: 0.95 },
      editor,
    );
    expect(outcome?.ok).toBe(true);
    expect(outcome?.summary).toContain('跨缝');
    expect(outcome?.summary).toMatch(/跨 \d+ 条板件缝/);
  });
});

describe('set_wrap · 整车包覆', () => {
  it('开启后写进设计稿的 wrap', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool(
      'set_wrap',
      { media_id: findMedia('底纹背景'), scale: 0.8, opacity: 0.9 },
      editor,
    );
    expect(outcome?.ok).toBe(true);
    expect(editor.doc.wrap.enabled).toBe(true);
    expect(editor.doc.wrap.scale).toBe(0.8);
    expect(editor.doc.wrap.opacity).toBe(0.9);
    expect(editor.doc.wrap.mediaId).toBe(findMedia('底纹背景'));
  });

  it('可以单独关闭', async () => {
    const editor = newEditor();
    const outcome = await liveryMod.executeLiveryTool('set_wrap', { enabled: false }, editor);
    expect(outcome?.ok).toBe(true);
    expect(editor.doc.wrap.enabled).toBe(false);
  });
});

describe('run_preflight · 意图工具里也能查', () => {
  it('满版稿不再报留白不足', async () => {
    const editor = newEditor();
    editor.doc.liveryStyle = 'full-wrap';
    editor.doc.decals.push({
      id: 'dec_bg',
      name: '背景',
      url: '/files/bg.png',
      surface: 'left',
      u: 0,
      v: 0,
      width: 1,
      height: 1,
      rotation: 0,
      opacity: 1,
      blend: 'normal',
      flipX: false,
      visible: true,
    });
    const outcome = await liveryMod.executeLiveryTool('run_preflight', {}, editor);
    expect(outcome?.ok).toBe(true);
    const result = outcome?.result as { items: Array<{ id: string; level: string; title: string }> };
    const white = result.items.find((i) => i.id === 'white-space');
    expect(white?.level).toBe('pass');
    expect(white?.title).toContain('满版');
  });
});
