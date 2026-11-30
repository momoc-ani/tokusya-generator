import {
  SURFACE_LABELS,
  defaultAnchorsForSurface,
  type DesignDoc,
  type MediaAsset,
  type SurfaceId,
} from '@tokusya/shared';
import { DesignEditor } from './tools';
import { findBuiltinPattern } from './tools';
import { listMedia } from '../store';

const COLOR_WORDS: Array<[RegExp, string]> = [
  [/樱花粉|樱粉|粉色|粉红|猛男粉/, '#f2b9d0'],
  [/玫红|桃红/, '#e8467c'],
  [/深海蓝|藏青|深蓝/, '#16305c'],
  [/天蓝|浅蓝|宝宝蓝/, '#8fd0f0'],
  [/宝蓝|蓝色|蓝/, '#2f6df6'],
  [/青色|赛博青|薄荷/, '#1ad1c4'],
  [/黑色|纯黑|黑/, '#14161c'],
  [/白色|纯白|白/, '#f2f3f7'],
  [/奶油|米白|奶白/, '#f2e6d0'],
  [/红色|大红|红/, '#d81f2a'],
  [/紫色|葡萄紫|紫/, '#7b4bd8'],
  [/金色|香槟金|金/, '#d6a94a'],
  [/银色|银/, '#c9ccd4'],
  [/绿色|墨绿|绿/, '#1fa36b'],
  [/橙色|橘色|橙/, '#f2732b'],
  [/灰色|水泥灰|灰/, '#6a6f78'],
];

const SURFACE_WORDS: Array<[RegExp, SurfaceId]> = [
  [/引擎盖|机盖|发动机盖|前盖|hood/i, 'hood'],
  [/车顶|顶部|天窗|roof/i, 'roof'],
  [/左侧|左面|左门|左边|左车身|left/i, 'left'],
  [/右侧|右面|右门|右边|右车身|right/i, 'right'],
  [/前脸|车头|前保险杠|前杠|前部|front/i, 'front'],
  [/车尾|尾部|屁股|后杠|后备箱盖|rear/i, 'rear'],
];

const FINISH_WORDS: Array<[RegExp, string]> = [
  [/哑光|磨砂|matte/i, 'matte'],
  [/缎面|半哑|satin/i, 'satin'],
  [/珍珠|珠光|pearl/i, 'pearl'],
  [/电镀|镜面|chrome/i, 'chrome'],
  [/亮光|高光|钢琴漆|gloss/i, 'gloss'],
];

const VIEW_WORDS: Array<[RegExp, 'front' | 'side' | 'rear' | 'top' | 'perspective']> = [
  [/侧面|侧视|正侧|side/i, 'side'],
  [/正面|正前|前视|front/i, 'front'],
  [/后面|尾部|后视|rear/i, 'rear'],
  [/顶视|俯视|从上往下|top/i, 'top'],
  [/透视|自由视角|斜侧|perspective/i, 'perspective'],
];

function detectColor(text: string): string | undefined {
  const hex = text.match(/#([0-9a-fA-F]{6})\b/);
  if (hex) return `#${hex[1].toLowerCase()}`;
  for (const [re, color] of COLOR_WORDS) if (re.test(text)) return color;
  return undefined;
}

function detectSurfaces(text: string): SurfaceId[] {
  const hits: SurfaceId[] = [];
  for (const [re, id] of SURFACE_WORDS) if (re.test(text) && !hits.includes(id)) hits.push(id);
  return hits;
}

function detectPattern(text: string, media: MediaAsset[]): MediaAsset | undefined {
  const ranked = media
    .map((m) => {
      let score = 0;
      if (text.includes(m.name)) score += 5;
      for (const tag of m.tags) if (text.includes(tag)) score += 3;
      if (text.includes(m.id)) score += 4;
      return { m, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.m ?? findBuiltinPattern(text, media);
}

function parseModifiers(text: string): {
  scale?: number;
  rotation?: number;
  opacity?: number;
  du?: number;
  dv?: number;
  center?: boolean;
} {
  const out: { scale?: number; rotation?: number; opacity?: number; du?: number; dv?: number; center?: boolean } = {};
  if (/放大|大一点|大一些|更大|再大/.test(text)) out.scale = 1.35;
  if (/缩小|小一点|小一些|更小|再小/.test(text)) out.scale = 0.72;

  const rot = text.match(/(?:旋转|斜|倾斜|转)\s*(-?\d+(?:\.\d+)?)\s*度/);
  if (rot) out.rotation = Number(rot[1]);
  else if (/向左斜|左斜/.test(text)) out.rotation = -15;
  else if (/向右斜|右斜/.test(text)) out.rotation = 15;

  if (/半透明/.test(text)) out.opacity = 0.55;
  if (/全透明|很淡|淡淡/.test(text)) out.opacity = 0.3;
  if (/不透明|实色/.test(text)) out.opacity = 1;

  if (/往左|左移|向左移/.test(text)) out.du = -0.12;
  if (/往右|右移|向右移/.test(text)) out.du = 0.12;
  if (/往上|上移|向上移|高一点/.test(text)) out.dv = 0.12;
  if (/往下|下移|向下移|低一点/.test(text)) out.dv = -0.12;
  if (/居中|中间|正中/.test(text)) out.center = true;
  return out;
}

/**
 * 无模型密钥时的本地指令解析：覆盖痛车设计里最高频的 8 类操作。
 * 它不是"假 AI"，命中的操作与 LLM 走的是同一套工具与设计 DSL。
 */
export function runRuleEngine(editor: DesignEditor, message: string): string {
  const media = listMedia();
  const clauses = message
    .split(/[，,。;；\n]+|然后|接着|再帮我|顺便/)
    .map((c) => c.trim())
    .filter(Boolean);

  const done: string[] = [];
  const failed: string[] = [];

  for (const clause of clauses) {
    const surfaces = detectSurfaces(clause);
    const color = detectColor(clause);
    const mods = parseModifiers(clause);

    if (/锚点|定位|打印校验|打印模板/.test(clause)) {
      for (const surface of surfaces.length ? surfaces : (['hood'] as SurfaceId[])) {
        if (!editor.doc.anchors.some((a) => a.surface === surface)) {
          editor.doc.anchors.push(...defaultAnchorsForSurface(surface));
        }
      }
      done.push('已生成四角定位锚点（A/B/C/D），可在「打印校验」导出带锚点的模板');
      continue;
    }

    if (/换(个|一辆|台)?车|车系/.test(clause)) {
      if (/toy|玩具/i.test(clause)) {
        editor.setVehicle('toycar');
        done.push('车系切换为 Toy Car（CC0 演示模型）');
      } else if (/参数|示意/.test(clause)) {
        editor.setVehicle('xpeng-g6');
        done.push('车系切换为参数化 G6 车身');
      } else {
        editor.setVehicle('g6-official');
        done.push('车系切换为小鹏 G6 官方模型（仅演示）');
      }
      continue;
    }

    if (/删除|去掉|移除|清除|不要/.test(clause)) {
      if (/全部|所有|清空/.test(clause) && !surfaces.length) {
        const n = editor.removeDecal('all');
        done.push(n ? `已清空 ${n} 张贴花` : '当前没有贴花');
      } else if (surfaces.length) {
        let n = 0;
        for (const s of surfaces) n += editor.removeDecal(s);
        done.push(n ? `已删除${surfaces.map((s) => SURFACE_LABELS[s]).join('、')}上的 ${n} 张贴花` : '这些面上没有贴花');
      } else {
        const n = editor.removeDecal('last');
        done.push(n ? '已删除最后一张贴花' : '当前没有可删除的贴花');
      }
      continue;
    }

    const wantsPaint = /车漆|漆面|涂装|配色|颜色|改色|喷漆|换个色|变个色/.test(clause);
    if (wantsPaint || (color && /换成|改成|变成|要|做/.test(clause) && !surfaces.length)) {
      const finish = FINISH_WORDS.find(([re]) => re.test(clause))?.[1];
      if (!color && !finish) {
        failed.push('没识别出颜色，试试「改成樱花粉」或给出 #RRGGBB');
        continue;
      }
      const paint = editor.setPaint({ color, finish });
      done.push(`车漆改为 ${paint.color}${finish ? `（${finish}）` : ''}`);
      continue;
    }

    const view = VIEW_WORDS.find(([re]) => re.test(clause))?.[1];
    if (view && /看|视角|视图|切到|转到|镜头|来一张/.test(clause)) {
      const preset: Record<string, { yaw: number; pitch: number; distance: number }> = {
        front: { yaw: 0, pitch: 6, distance: 8.8 },
        side: { yaw: 90, pitch: 4, distance: 9.2 },
        rear: { yaw: 180, pitch: 6, distance: 8.8 },
        top: { yaw: 0, pitch: 78, distance: 9.4 },
        perspective: { yaw: 32, pitch: 12, distance: 8.6 },
      };
      editor.setCamera(preset[view]);
      done.push(`机位切到 ${view === 'side' ? '侧面' : view === 'front' ? '正面' : view === 'rear' ? '车尾' : view === 'top' ? '俯视' : '自由视角'}`);
      continue;
    }

    const wantsDecal = /贴|加|放|来一张|来一个|来张|覆盖|图案|花纹|装饰/.test(clause);
    const asset = detectPattern(clause, media);
    if (wantsDecal || (asset && surfaces.length)) {
      const pattern = asset ?? detectPattern('樱花', media);
      if (!pattern) {
        failed.push('素材库里没有可用图案，先在「素材中心」上传或生成一张');
        continue;
      }
      const surface = surfaces[0] ?? 'hood';
      const width = Math.min(1.4, 0.5 * (mods.scale ?? 1));
      // 方位词：右上 / 左下 / 偏右 …
      let cu = mods.du ?? 0;
      let cv = mods.dv ?? 0;
      if (/右上|右上方|右上角/.test(clause)) {
        cu = 0.2;
        cv = 0.16;
      } else if (/右下|右下方|右下角/.test(clause)) {
        cu = 0.2;
        cv = -0.16;
      } else if (/左上|左上方|左上角/.test(clause)) {
        cu = -0.2;
        cv = 0.16;
      } else if (/左下|左下方|左下角/.test(clause)) {
        cu = -0.2;
        cv = -0.16;
      } else if (/偏右|靠右/.test(clause)) {
        cu = 0.18;
      } else if (/偏左|靠左/.test(clause)) {
        cu = -0.18;
      }
      const decal = editor.addDecal({
        url: pattern.url,
        name: pattern.name,
        surface,
        width,
        height: width,
        rotation: mods.rotation ?? 0,
        opacity: mods.opacity ?? 1,
        u: cu,
        v: cv,
        mediaId: pattern.id,
        mirror: /对称|两侧|左右/.test(clause),
      });
      done.push(
        `在${SURFACE_LABELS[surface]}贴上「${pattern.name}」${mods.rotation ? `，旋转 ${mods.rotation}°` : ''}${decal.u ? '，已偏移' : ''}`,
      );
      continue;
    }

    const targetsLast = /它|这个|这张|刚才|贴花/.test(clause) || Object.keys(mods).length > 0;
    if (targetsLast) {
      const last = editor.decals[editor.decals.length - 1];
      if (!last) {
        failed.push('还没有贴花可以调整');
        continue;
      }
      const scale = mods.scale ?? 1;
      editor.updateDecal(last.id, {
        width: last.width * scale,
        height: last.height * scale,
        rotation: mods.rotation ?? last.rotation,
        opacity: mods.opacity ?? last.opacity,
        u: mods.center ? 0 : last.u + (mods.du ?? 0),
        v: mods.center ? 0 : last.v + (mods.dv ?? 0),
      });
      done.push(`已调整「${last.name}」`);
      continue;
    }
  }

  if (!done.length && !failed.length) {
    return [
      '我可以直接改车：说「换成樱花粉」「引擎盖贴樱花」「右侧贴星屑，旋转 15 度」「贴花小一点」「看侧视图」「生成一张赛博夜景贴纸」。',
      '也可以让我一次做多步，例如：把车漆改成深海蓝，然后在左右侧身各贴一张青海波。',
    ].join('\n');
  }

  const lines = done.map((d) => `· ${d}`);
  if (failed.length) lines.push(...failed.map((f) => `! ${f}`));
  return lines.join('\n');
}