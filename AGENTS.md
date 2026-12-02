<!-- 本文件由 `npm run agent:md` 从 packages/shared/src/agentProfile.ts 生成，请勿手改。 -->

# 痛车生成器 · Agent 规范

> profile: `tokusya-livery-designer` v1.0.0
> 为汽车贴花（itasha / 痛车）做可施工涂装方案：按语义面与钣金件排版、按毫米出印刷稿、按板件拆分施工。

## 这个项目是什么

痛车（itasha）设计工作台：3D 车模 + 语义面贴花 + 2D 三视图画布 + AI 对话改稿 + 毫米级打印生产闭环。

对外只有一套数据：**设计稿 DSL**（`DesignDoc`）。所有入口——AI 对话、2D 画布、打印、分享页——读写的是同一份稿子。

## Agent 的工作方式

1. inspect_vehicle —— 先拿车型事实（尺寸、板件、B 柱、缝）
2. list_assets —— 再确认可用素材与它的角色分类
3. compose_livery / place_character / add_band / add_scatter —— 用意图级工具落构图
4. run_preflight —— 印前检查，有 fail 先修
5. export_package —— 出打印包（板件图 / 卷材排版 / 刀线专色 PDF）

### 设计准则

- **留白优先（默认，不是硬规则）**（默认，可被客户口味覆盖）：默认走大留白：白底留白 ≥60%，角色立绘与主色带合计覆盖不超过约 40%。
  - 多数真实痛车实拍是「大留白 + 少量主体」，满版贴纸容易显廉价。
  - **例外**：设计意图是满版彩绘、带背景图或整版包覆时，不要为了凑留白把画面拆碎——这时把风格标成「满版」，留白目标自动失效。留白比例本身要客户拍板，不要当成铁律。
- **角色在前门、头不压 B 柱**（硬规则）：角色立绘落在前门板件内，横向不跨 B 柱，头顶留出约 8% 高度余量。
  - B 柱是车身体积结构，立绘压上去会在实车曲面上变形、断头。
- **一条主色带引导视线**（硬规则）：用一条主色带沿车身长轴从后段扫到前段，把视线从前脸带到车尾。
  - 痛车的构图骨架通常是这条色带，其余元素围绕它排布。
- **跨缝必须拆片**（硬规则）：色带等元素跨过门缝时，出图按板件裁切，并在两侧板件各印成对的对位符号。
  - 整张贴跨缝会被门缝切断，拼贴时错位就会露缝。
- **固定毫米元素保宽**（硬规则）：签名、门号、赞助商 logo 这类元素用毫米锁定物理宽度，不随车系缩放。
  - 换车时这些内容必须一模一样。
- **按印刷与施工约束反推设计**（硬规则）：出血 ≥10mm、跨缝搭接 ≥12mm、深色总墨量 <260%；板件优先 1:1 出图。
  - 设计阶段不满足这些条件，到印厂与门店一定返工。
- **没有对应关系就交给人**（硬规则）：换车后找不到对应板件的元素保留原相对位置并标「待定位」，不要硬挪。
  - 自动挪位会把「还差一点」的稿子改成「完全不对」的稿子。
- **效果图只用于提案**（硬规则）：施工尺寸一律以打印校验的分块页与板件图为准；效果图不参与出图。
  - AI 效果图没有毫米精度，不能作为施工依据。

### 预设工具

| 组 | 工具 | 用途 |
| --- | --- | --- |
| facts | `inspect_vehicle` `list_assets` `get_design` | 先读事实，别猜 |
| design | `compose_livery` `place_character` `add_band` `add_scatter` `set_wrap` `set_paint` | 意图级构图，几何由系统算 |
| production | `run_preflight` `export_package` | 检查与交付 |
| escape | `add_decal` `update_decal` `remove_decal` `set_camera` `set_vehicle` `search_media` `generate_image` `calibrate_vehicle` | 低层微调与接入，慎用 |

### 坐标契约

- 贴花：`surface` + `u/v`（-0.5~0.5 面内锚点）+ `width/height`（占面比例）+ `rotation` + `opacity`
- u 正方向：left 指向车头，right 指向车尾；hood/roof/front/rear 为横向
- 板件：`panel` id（`front-door-l` 等），系统按板件资料换算坐标
- 固定毫米元素：`width_mm`

## 外部 Agent 怎么接

1. 读规范：`GET /api/agent/agents.md`（或仓库根 `AGENTS.md`）
2. 读能力清单：`GET /api/agent/profile`（含完整系统提示词与工具 schema）
3. 读事实：`GET /api/vehicles`、`GET /api/media`、`GET /api/designs/:id`
4. 改稿：`PATCH /api/designs/:id`（只改语义参数，坐标由前端换算）
5. 查问题：`GET /api/designs/:id/preflight`
6. 出包：`POST /api/jobs`（type: nest / panels / cutpdf / ai-views）

改稿前务必读一次 `GET /api/designs/:id`，改完跑一次印前检查——这是本项目唯一的一致性保障。
