# 车型资料输入

完整实例随项目样车存放在 `apps/web/public/vehicles/byd-atto3-eu-2025/vehicle.json`。给用户交付的资料和 GLB 保持相邻，便于修改后重建。

| 字段 | 写法与含义 |
| --- | --- |
| `vehicle` | `make`、`model`、`market`、`edition` 标识厂牌、型号、市场与年款或配置。没有明确销售年款时可写规格册版次。 |
| `vehicle.bodyStyle` | `suv`、`sedan`、`hatchback`、`wagon`、`fastback`、`mpv`、`pickup`。可选 `doorsPerSide` 为 1 或 2，缺省为 2。 |
| `sources[]` | 每条含唯一 `id`、`title`、实际 `url` 或本地材料路径、`locator`（页码、表行或图的位置）。可加 `accessed`。实测记录可以是本地带日期的测量单。 |
| `dimensionsMm` | 生成需要 `length`、`width`（车身口径）、`height`、`wheelbase`。可选 `frontTrack`、`rearTrack`、`frontOverhang`、`clearance`、`tireDiameter`、`tireWidth`、`rimDiameter`。均为毫米，`frontOverhang` 指前保险杠至前轴中心。 |
| 每个尺寸项 | 例如 `{"value":2720,"kind":"published","source":"oem-eu"}`。`kind` 可取 `published`、`measured` 或 `estimated`。估算值填 `note` 解释方法；有可定位的来源也填 `source`。请保留原资料的测量口径。 |
| `shape` | 可省略；自定义时用 `source` 和/或 `note` 记录来源与推断。 |
| `shape.roofline` | 正侧视上包络，点为 `[沿车长的位置, 高度/整车高度]`。前端为 0，车尾为 1，坐标递增且覆盖两个端点。最高点为 1。 |
| `shape.widths` | 正俯视半宽轮廓，点为 `[沿车长的位置, 局部半宽/车身最大半宽]`，最宽点为 1。 |
| `shape.windows` 与 `shape.pillar` | 四个递增位置为前风挡起点、车顶前缘、后风挡起点、后风挡末端；`pillar` 为侧窗中柱位置。全部按车长比例输入。 |

生成器会将资料、预览用途、默认估算的附加尺寸写入 GLB 的 `Vehicle` 节点附加数据。车身包围盒以车身宽度为基准，模型省略外后视镜。门线、灯具、横截面与轮圈仅作示意。需要某一处的贴膜尺寸时另附该板件的实测资料。
