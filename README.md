# 痛车生成器 · TOKUSYA STUDIO

3D 车身贴花设计工作台：真实车模 + 语义贴花 + 三视图 + 对话式 AI 迭代 + 打印定位锚点与比例校验。

- 前端：React 19 + three.js（`DecalGeometry` 投影贴花，不依赖车模 UV）
- 服务端：Fastify + 文件存储（设计稿 / 素材 / 版本 / 打印包）
- AI：OpenAI 兼容协议 + function calling；无密钥时自动降级为本地指令解析
- 素材：供应商（媒体模型）体系，内置上传 / URL 导入 / ComfyUI / OpenAI 图片接口适配器

---

## 1. 快速开始

```bash
npm install
npm run dev          # api :8787 + web :5173
```

打开 http://127.0.0.1:5173

想复现 `g6-official` 演示车（厂商版权资产，不随仓库分发）：

```bash
npm run fetch:vehicles   # 从官方公开地址取回 G6.glb 与轮毂
```

不执行也能用：默认车系可直接切到 `xpeng-g6`（参数化原创车身）或 `toycar`（CC0）。

生产模式：

```bash
npm run build        # 构建 apps/web/dist
npm start            # 由 API 同端口托管前端，访问 http://127.0.0.1:8787
```

环境变量（可选，见 `.env.example`）：`OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL` / `PORT` / `TOKUSYA_DATA_DIR`。

---

## 2. 目录结构

```
apps/
  api/                    设计服务（Fastify）
    src/index.ts          路由：设计稿 / 版本 / 素材 / 供应商 / 打印 / AI 对话(SSE)
    src/store.ts          JSON 文件存储 + 种子数据
    src/ai/tools.ts       工具定义与执行（改设计稿的唯一入口）
    src/ai/engine.ts      OpenAI 兼容 Agent 循环
    src/ai/rules.ts       无密钥时的本地指令解析
    src/media/adapters.ts ComfyUI / OpenAI 图片 / URL 导入
    src/media/print.ts    打印模板 (SVG, 毫米单位) 与锚点
    src/media/builtin.ts  内置透明底图案（代码生成，无外部素材授权问题）
    data/                 运行时数据（已 gitignore）
  web/
    src/studio/CarStudio.ts   three.js 引擎：车模加载、换漆、贴花、多视口
    src/studio/procedural.ts  参数化 G6 车身（原创几何）
    src/components/           工作台 / 三视图 / 对话 / 素材 / 打印 / 设置
    public/vehicles/          车模资产
    public/draco/             Draco 解码器
packages/
  shared/src/types.ts     设计 DSL、供应商、打印、SSE 事件（zod）
  shared/src/vehicles.ts  车系注册表 + 默认锚点布局
```

---

## 3. 关键设计

### 3.1 设计 DSL

`DesignDoc` 只存语义参数，不存画布坐标：

```jsonc
{
  "vehicleId": "g6-official",
  "paint": { "color": "#f2b9d0", "metalness": 0.35, "roughness": 0.3, "clearcoat": 1 },
  "decals": [
    { "surface": "hood", "url": "/files/...", "u": 0.2, "v": -0.16,
      "width": 0.5, "height": 0.5, "rotation": -8, "opacity": 0.95, "blend": "normal" }
  ],
  "anchors": [{ "surface": "hood", "label": "A", "u": -0.46, "v": 0.42 }],
  "print": { "paper": "A3", "scaleFactor": 1, "calibrationMm": 100 }
}
```

`surface` 只有六个语义面：`hood / roof / left / right / front / rear`。
`u/v` 是面内锚点（`-0.5~0.5`，0 为面中心），`width/height` 是占该面满幅的比例。

### 3.2 贴花为什么能换车不换素材

贴花用 three.js `DecalGeometry` 投影，不做 UV 展开：

1. 每个语义面用一条「探针射线」在车身上找命中点（未命中时自动网格搜索，兼容不同车模曲面）；
2. 以面的固定法线 + 面内正交基构造投影器，尺寸按面的真实米制尺寸换算；
3. `DecalGeometry` 要求**世界坐标与世界尺寸**（内部会再乘 `mesh.matrixWorld`），投影结果直接落在世界空间。

因此新增车系只需给 `VehicleSpec` 填包围盒归一化的探针，不需要车模 UV 干净。

### 3.3 AI Loop

- 模型只能通过工具改设计稿：`add_decal / update_decal / remove_decal / set_paint / set_camera / set_vehicle / search_media / generate_image / get_design`
- 一轮对话可连续多次工具调用，前端通过 SSE 实时看到「工具卡片 + 设计稿快照」
- **真流式**：请求带 `stream: true` + `stream_options.include_usage`，逐 token 解析 `delta.content` 推送；
  工具调用增量按 `index` 聚合，`usage.completion_tokens` 用于真实 token 统计；端点不支持流式时自动退回一次性响应
- 每轮结束推送 `metrics`：首字耗时、总耗时、字符数、token 数（provider / estimated）、tok/s、工具次数、落成的版本号
- 每次改稿自动存档版本，**版本号从 1 连续递增**（`第 N 版`），可在「版本」里回滚；恢复本身也会生成新版本
- 没有 API Key 时，`apps/api/src/ai/rules.ts` 用同一套 `DesignEditor` 执行本地指令（漆色、贴花、方位、旋转、透明度、视角、对称、删除…）

### 3.4 供应商（媒体模型）：TS 契约驱动

一个媒体来源 = 一份 TS 实现（`MediaProvider` 契约）+ 一条供应商记录（配置）。
实现只管「把请求变成字节流」，落盘、入库、鉴权、UI 全部由宿主统一处理。

```ts
export interface MediaProvider {
  id: string;                 // 适配器标识，写入供应商记录的 runtime
  name: string;
  description: string;
  capabilities: ('image.generate' | 'image.edit' | 'video.generate' | 'asset')[];

  // 声明式配置字段：设置页「编辑模型」完全按它渲染，前端不写死任何字段
  configSchema: ConfigField[];

  validateConfig(config): { ok: boolean; errors: string[]; warnings?: string[] };
  probe(config, ctx): Promise<{ ok: boolean; detail: string }>;

  generate(
    request: {
      kind: 'image.generate' | 'image.edit' | 'video.generate';
      prompt: string; negativePrompt?: string; modelId?: string;
      sourceImageUrl?: string; width?: number; height?: number;
      seed?: number; count?: number; extra?: Record<string, unknown>;
    },
    config, models,
    ctx: {
      fetch; logger; saveArtifact; readResource; now(); signal?;
    },
  ): Promise<Array<{ buffer: Uint8Array; mime: string; width?: number; height?: number; name?: string }>>;
}
```

`defineMediaProvider()` 用于获得完整类型检查；内置实现见
`apps/api/src/media/providers/`（ComfyUI、OpenAI 兼容、上传、URL 导入）。

**新增供应商的推荐流程**（接入由外部 AI 决定，项目只提供契约）：

1. 「设置 → 媒体模型 → 复制接入提示词」：复制一段包含完整契约、文件位置、注册命令、验收清单的提示词；
2. 粘贴给 Claude / Cursor / 任意 AI，让它按提示词产出 `apps/api/data/providers/<id>.ts`；
3. 「设置 → 媒体模型 → 添加供应商」：上传该 `.ts` 文件，或直接把代码粘贴进来；
4. 服务端做契约自检（能否加载、`id`/`generate`/`capabilities`/`configSchema` 是否齐全），落盘后自动注册供应商；
5. 在供应商卡片点「编辑模型」，表单字段来自该实现的 `configSchema`，填完点「检测连接」。

适配器目录 `apps/api/data/providers/` 由注册表动态加载（开发态 `tsx watch` 已排除该目录，写文件不会重启服务）。

内置运行时：

| runtime | 用途 | 关键配置（由 TS 声明） |
| --- | --- | --- |
| `comfyui` | 本地 ComfyUI 工作流 | `baseUrl`、`workflow`、`promptNode`、`outputNode`、`timeoutSec` |
| `openai-images` | OpenAI 兼容 `/images/generations` | `baseUrl`、`model`、`apiKeyEnv`、`size` |
| `upload` / `url-import` | 素材入库通道 | — |

相关接口：`GET /api/providers/implementations`（实现与字段）、`GET /api/providers/contract`（契约自描述）、
`GET /api/providers/integration-prompt`（生成提示词）、`POST /api/providers/import-ts`（导入 TS）。

### 3.5 整车包覆（整版彩绘）

贴花是「单面平面投影」，适合局部图案；整版彩绘用 **wrap** 模式：

- 一张整版图按**世界坐标三向投影**（triplanar）铺满车身，跨面连续，没有单面贴花的接缝；
- 参数：`scale`（一格对应真实米数，越小越密）、`rotation`、`opacity`、`offsetX/Y`；
- 实现：`CarStudio.applyWrap()` 往车漆材质的 shader 注入采样代码，与车漆颜色混合；关闭时自动还原；
- 与贴花可以叠加：包覆做底纹，贴花做局部点缀（如门上的蝴蝶结、车尾的主视觉）。

数据字段：`design.wrap = { enabled, url, scale, rotation, opacity, mediaId? }`。

### 3.6 打印定位锚点与校验

痛点：3D 里的贴花位置，怎么落到实车？

1. 每个已贴面生成 A/B/C/D 四角锚点（面内 `±0.46 / ±0.42`），3D 视图可显示，便于核对位置；
2. 「打印校验 → 导出打印模板」输出**毫米单位**的 A3/A4 SVG：语义面整面按比例铺开、贴花按真实尺寸摆放、锚点十字 + 编号 + 面内坐标、A–B 尺寸线、100mm 校验标尺、校验码与贴装步骤；
3. 打印店按 100% 出图（禁止「适应页面」）；
4. 量取纸面 A–B 锚点间距，在「打印校验」里填入实测毫米数：
   `scaleFactor ← scaleFactor × 理论间距 ÷ 实测间距`
5. 重新导出，比例已补偿；贴装时把 A/B/C/D 对准车身基准，图案位置与 3D 预览一致。

图纸打开方式：浏览器打开 SVG → ⌘P/Ctrl+P → 实际大小 100%。

---

## 4. 车系

| id | 说明 | 授权 |
| --- | --- | --- |
| `g6-official` | 小鹏 G6 官方活动页 GLB（含独立 20 寸轮毂） | **厂商版权资产，仅本地演示，不可商用分发；不随仓库提供，需自行执行 `npm run fetch:vehicles` 拉取** |
| `xpeng-g6` | 按 G6 公开尺寸参数化生成的车身（4753×1920×1650，轴距 2890） | 原创几何，商用安全 |
| `toycar` | Khronos glTF Sample Assets · ToyCar | CC0-1.0 |

新增车系（`packages/shared/src/vehicles.ts`）：

```ts
{
  id: 'my-car', name: '示例车', kind: 'glb', glbUrl: '/vehicles/my.glb',
  targetLength: 4.7,
  mount: { upAxis: 'y', frontAxis: 'z', frontSign: 1 },  // 统一成 Y-up、车头 +Z
  wheels: { glbUrl: '/vehicles/wheel.glb', wheelbaseMm: 2800, trackMm: 1600, radiusMm: 350 },
  bodyMeshes: ['body'],            // 或 paintMaterials: ['CarPaint']
  surfaces: { hood: { normal: [0,1,0], extent: [1.2,1.0], probe: { origin: [0.5,1.9,0.78], dir: [0,-1,0] } }, ... },
  views: { front: [0,0.14,1], side: [1,0.1,0], top: [0,1,0.0001], rear: [0,0.14,-1] }
}
```

探针坐标是包围盒归一化值（x 左→右，y 下→上，z 后→前）；未命中会自动网格搜索。

---

## 5. API 速查

```
GET    /api/health
GET    /api/designs                     POST /api/designs
GET    /api/designs/:id                 PATCH/DELETE /api/designs/:id
GET    /api/designs/:id/versions        POST /api/designs/:id/versions
POST   /api/designs/:id/versions/:vid/restore
POST   /api/designs/:id/anchors         PATCH /api/designs/:id/anchors/:anchorId
GET    /api/designs/:id/print           POST /api/designs/:id/print/sheets
POST   /api/designs/:id/print/verify
GET    /api/media                       POST /api/media/upload | /import | /generate
GET    /api/providers                   POST /api/providers   PATCH/DELETE /api/providers/:id
POST   /api/providers/:id/probe         POST /api/providers/:id/workflow
GET    /api/providers/implementations   GET /api/providers/contract
GET    /api/providers/integration-prompt
POST   /api/providers/import-ts         （上传或粘贴 TS 适配器）
GET    /api/settings                    PATCH /api/settings/ai
POST   /api/ai/chat                     SSE：status / tool_call / tool_result / design / version / text / done
```

---

## 6. 已知限制

- 打印模板是**单面整幅**：侧面 2.6m 在 A3 上只能缩到约 1:6，实车贴装需要分块打印或大幅面设备（导出时会给出比例警告）。
- 贴花跨面（如从引擎盖绕到翼子板）目前按单面投影，跨面会被裁断；需要时按面相接两张。
- 本地指令解析只覆盖高频句式，复杂需求请接入文本模型。
- ComfyUI 供应商需要自备 API 格式工作流；仓库不附带模型权重。

---

## 7. 版权说明

- `g6-official` 来自小鹏官方活动页，**仅用于本地视觉验证**，不得商用、不得随产品分发。因此这两个 GLB **不在本仓库里**；需要复现演示时执行 `npm run fetch:vehicles` 从官方公开地址取回（仅本机使用）。对外发布请切换到 `xpeng-g6`（原创参数化车身，商用安全）或自有授权模型。
- `byd-atto3-eu-2025` 是按比亚迪 ATTO 3 欧洲版公开规格册（尺寸与侧视轮廓）**自行参数化生成**的车身，几何原创、不含厂商 3D 资产；规格数据来源记录在 `apps/web/public/vehicles/byd-atto3-eu-2025/vehicle.json`。
- `toycar` 为 CC0，可自由使用。
- `toycar` 为 CC0，可自由使用。
- 内置图案（樱花 / 霓虹星屑 / 青海波…）由 `apps/api/src/media/builtin.ts` 代码生成，无第三方素材授权问题。