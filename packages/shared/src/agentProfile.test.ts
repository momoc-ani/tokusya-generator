import { describe, expect, it } from 'vitest';
import { AGENT_PROFILE, AGENT_PROFILE_MARKDOWN, buildLiverySystemPrompt, type AgentRuntimeFacts } from './agentProfile';

const facts: AgentRuntimeFacts = {
  vehicle: {
    id: 'g6-official',
    name: '小鹏 G6',
    dimensions: { length: 4753, width: 1920, height: 1650, wheelbase: 2890 },
    demoOnly: true,
  },
  vehicles: [
    { id: 'g6-official', name: '小鹏 G6', demoOnly: true },
    { id: 'xpeng-g6', name: 'G6 参数化车身' },
  ],
  panels: [
    {
      id: 'front-door-l',
      name: '左前门',
      surface: 'left',
      uRange: [0.59, 0.97],
      vRange: [0.14, 0.86],
      sizeMm: { widthMm: 980, heightMm: 710 },
      referencePoints: [],
    },
  ],
  bPillars: { left: [[0.56, 0.59]] },
  media: [{ id: 'med_1', name: '遐蝶立绘', tags: ['角色'], source: 'upload', width: 1024, height: 1387 }],
  providers: [{ id: 'prv_1', name: 'MiniMax H3', kind: '图片', models: ['h3-image'], ready: true }],
  design: {
    liveryStyle: 'sparse',
    paint: { color: '#e6e8ef' },
    decals: [{ id: 'dec_1', name: '角色立绘', surface: 'left', u: 0.28, v: 0, width: 0.26, height: 0.62, rotation: 0 }],
    camera: { yaw: -90, pitch: 4, distance: 8.4 },
  },
};

describe('痛车 Agent 系统提示词', () => {
  it('包含身份、准则、坐标契约、工具协议与输出契约五段', () => {
    const prompt = buildLiverySystemPrompt(facts);
    for (const section of ['# 身份', '# 痛车设计准则', '# 坐标契约', '# 工具协议', '# 输出契约', '# 当前运行时事实']) {
      expect(prompt).toContain(section);
    }
  });

  it('把准则逐条写成硬规则并给出来由', () => {
    const prompt = buildLiverySystemPrompt(facts);
    for (const principle of AGENT_PROFILE.principles) {
      expect(prompt).toContain(principle.rule);
      expect(prompt).toContain(principle.why);
    }
    expect(prompt).toContain('留白 ≥60%');
    expect(prompt).toContain('B 柱');
  });

  it('注入运行时事实：车系尺寸、板件、B 柱、素材与当前稿', () => {
    const prompt = buildLiverySystemPrompt(facts);
    expect(prompt).toContain('小鹏 G6');
    expect(prompt).toContain('4753');
    expect(prompt).toContain('front-door-l');
    expect(prompt).toContain('0.56–0.59');
    expect(prompt).toContain('med_1');
    expect(prompt).toContain('仅本地演示');
  });

  it('强调不要自己算坐标，要用意图级工具', () => {
    const prompt = buildLiverySystemPrompt(facts);
    expect(prompt).toContain('不要自己算 u/v');
    expect(prompt).toContain('place_character');
    expect(prompt).toContain('add_band');
  });

  it('明确 u 正方向随面而变', () => {
    const prompt = buildLiverySystemPrompt(facts);
    expect(prompt).toContain('left 指向车头');
    expect(prompt).toContain('right 指向车尾');
  });

  it('素材库为空时明确说明，不编造', () => {
    const prompt = buildLiverySystemPrompt({ ...facts, media: [] });
    expect(prompt).toContain('素材库为空');
  });

  it('留白是默认而非铁律：写明例外（满版/带背景）', () => {
    const prompt = buildLiverySystemPrompt(facts);
    expect(prompt).toContain('默认，可被客户口味覆盖');
    expect(prompt).toContain('满版彩绘');
    expect(prompt).toContain('留白比例本身要客户拍板');
    // 其它准则仍标为硬规则
    expect(prompt).toContain('（硬规则）');
  });

  it('当前稿的风格会写进提示词，满版时提示留白目标不适用', () => {
    const sparse = buildLiverySystemPrompt(facts);
    expect(sparse).toContain('涂装风格：大留白');
    const full = buildLiverySystemPrompt({
      ...facts,
      design: { ...facts.design, liveryStyle: 'full-wrap' },
    });
    expect(full).toContain('涂装风格：满版/带背景');
    expect(full).toContain('留白目标不适用');
  });
});

describe('外部 Agent 规范（codex-cli 风格）', () => {
  it('包含工作流、准则、工具分组与接入接口', () => {
    expect(AGENT_PROFILE_MARKDOWN).toContain('## Agent 的工作方式');
    expect(AGENT_PROFILE_MARKDOWN).toContain('## 预设工具');
    expect(AGENT_PROFILE_MARKDOWN).toContain('GET /api/agent/profile');
    expect(AGENT_PROFILE_MARKDOWN).toContain('GET /api/designs/:id/preflight');
    expect(AGENT_PROFILE_MARKDOWN).toContain('compose_livery');
    expect(AGENT_PROFILE_MARKDOWN).toContain('run_preflight');
  });

  it('工具分组覆盖事实/设计/生产/逃生舱四类', () => {
    expect(Object.keys(AGENT_PROFILE.tools)).toEqual(['facts', 'design', 'production', 'escape']);
  });
});
