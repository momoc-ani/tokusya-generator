import type { Anchor, PanelSpec, SurfaceId, VehicleSpec } from './types';

/**
 * 车系注册表。
 *
 * - xpeng-g6：按小鹏 G6 公开尺寸（4753×1920×1650，轴距 2890）参数化生成的车身。
 *   几何为项目原创，不含厂商商标与 logo；用于演示真实比例下的痛车排版。
 * - toycar：Khronos glTF Sample Assets 的 ToyCar（CC0），验证「换车模不改代码」。
 */
export const VEHICLES: VehicleSpec[] = [
  {
    id: 'g6-official',
    name: '小鹏 G6（官方模型）',
    subtitle: '官方活动页 GLB · 4 720 车长 · 仅演示',
    license: '厂商版权资产 · 仅限本地演示，不可商用分发',
    kind: 'model',
    modelUrl: '/vehicles/g6/G6.glb',
    format: 'glb',
    targetLength: 4.753,
    rotationY: 0,
    demoOnly: true,
    note: '来自小鹏活动页的官方资产，仅用于本地视觉验证；对外发布请替换为授权模型或使用参数化车系。',
    mount: { upAxis: 'y', frontAxis: 'x', frontSign: -1 },
    wheels: {
      glbUrl: '/vehicles/g6/G6_20_wheel.glb',
      wheelbaseMm: 2890,
      trackMm: 1619,
      radiusMm: 376,
    },
    bodyMeshes: ['cheshengwaike', '车漆部分'],
    paintMaterials: ['G_Carpaint.001'],
    ignoreMeshes: ['RYY', '固定摄像头'],
    dimensions: { length: 4753, width: 1920, height: 1650, wheelbase: 2890 },
    surfaces: {
      hood: {
        normal: [0, 1, 0],
        extent: [1.25, 1.15],
        probe: { origin: [0.5, 1.9, 0.80], dir: [0, -1, 0] },
      },
      roof: {
        normal: [0, 1, 0],
        extent: [1.05, 1.25],
        probe: { origin: [0.5, 2.2, 0.42], dir: [0, -1, 0] },
      },
      left: {
        normal: [-1, 0, 0],
        extent: [2.6, 0.8],
        probe: { origin: [-1.4, 0.42, 0.5], dir: [1, 0, 0] },
        mirrorable: true,
      },
      right: {
        normal: [1, 0, 0],
        extent: [2.6, 0.8],
        probe: { origin: [2.4, 0.42, 0.5], dir: [-1, 0, 0] },
        mirrorable: true,
      },
      front: {
        normal: [0, 0, 1],
        extent: [1.45, 0.42],
        probe: { origin: [0.5, 0.4, 1.6], dir: [0, 0, -1] },
      },
      rear: {
        normal: [0, 0, -1],
        extent: [1.35, 0.5],
        probe: { origin: [0.5, 0.48, -0.7], dir: [0, 0, 1] },
      },
    },
    panels: [
      {
        id: 'front-door-l',
        name: '左前门',
        surface: 'left',
        uRange: [0.59, 0.97],
        vRange: [0.14, 0.86],
        sizeMm: { widthMm: 980, heightMm: 620 },
        referencePoints: [
          { label: '上后角', u: 0.97, v: 0.14 },
          { label: '下前角', u: 0.59, v: 0.86 },
          { label: '把手孔', u: 0.76, v: 0.42 },
        ],
      },
      {
        id: 'rear-door-l',
        name: '左后门',
        surface: 'left',
        uRange: [0.26, 0.56],
        vRange: [0.14, 0.86],
        sizeMm: { widthMm: 900, heightMm: 600 },
        referencePoints: [
          { label: '上前角', u: 0.56, v: 0.14 },
          { label: '下后角', u: 0.26, v: 0.86 },
        ],
      },
      {
        id: 'front-door-r',
        name: '右前门',
        surface: 'right',
        uRange: [0.03, 0.41],
        vRange: [0.14, 0.86],
        sizeMm: { widthMm: 980, heightMm: 620 },
        referencePoints: [
          { label: '上后角', u: 0.03, v: 0.14 },
          { label: '下前角', u: 0.41, v: 0.86 },
        ],
      },
      {
        id: 'rear-door-r',
        name: '右后门',
        surface: 'right',
        // 与左侧后门 [0.26,0.56] 镜像对称（右侧身 u+ 指向车尾）
        uRange: [0.44, 0.74],
        vRange: [0.14, 0.86],
        sizeMm: { widthMm: 900, heightMm: 600 },
        referencePoints: [
          { label: '上后角', u: 0.44, v: 0.14 },
          { label: '下前角', u: 0.74, v: 0.86 },
        ],
      },
    ],

    views: {
      front: [0, 0.14, 1],
      side: [1, 0.1, 0],
      top: [0, 1, 0.0001],
      rear: [0, 0.14, -1],
    },
  },
  {
    id: 'xpeng-g6',
    name: '小鹏 G6',
    subtitle: '参数化示意车身 · 4 753 / 1 920 / 1 650',
    license: '原创几何（按公开尺寸参数化）',
    kind: 'procedural',
    targetLength: 4.753,
    rotationY: 0,
    bodyMeshes: ['g6-body'],
    ignoreMeshes: ['g6-glass', 'g6-tire', 'g6-rim', 'g6-trim', 'g6-light'],
    dimensions: { length: 4753, width: 1920, height: 1650, wheelbase: 2890 },
    surfaces: {
      hood: {
        normal: [0, 1, 0],
        extent: [1.24, 1.05],
        probe: { origin: [0.5, 2.2, 0.73], dir: [0, -1, 0] },
      },
      roof: {
        normal: [0, 1, 0],
        extent: [1.10, 1.25],
        probe: { origin: [0.5, 2.2, 0.42], dir: [0, -1, 0] },
      },
      left: {
        normal: [-1, 0, 0],
        extent: [2.55, 0.74],
        probe: { origin: [-1.4, 0.40, 0.5], dir: [1, 0, 0] },
        mirrorable: true,
      },
      right: {
        normal: [1, 0, 0],
        extent: [2.55, 0.74],
        probe: { origin: [2.4, 0.40, 0.5], dir: [-1, 0, 0] },
        mirrorable: true,
      },
      front: {
        normal: [0, 0, 1],
        extent: [1.38, 0.40],
        probe: { origin: [0.5, 0.38, 1.6], dir: [0, 0, -1] },
      },
      rear: {
        normal: [0, 0, -1],
        extent: [1.32, 0.46],
        probe: { origin: [0.5, 0.46, -0.7], dir: [0, 0, 1] },
      },
    },
    // 四门板件：u 分档与官方模型一致（左侧 u+ 指车头，右侧镜像），B 柱落在 [0.56,0.59] / [0.41,0.44]
    panels: [
      {
        id: 'front-door-l',
        name: '左前门',
        surface: 'left',
        uRange: [0.59, 0.97],
        vRange: [0.18, 0.84],
        // 0.38 × 2 550mm ≈ 970mm 门宽；0.66 × 740mm ≈ 490mm
        sizeMm: { widthMm: 970, heightMm: 490 },
        referencePoints: [
          { label: '上后角', u: 0.97, v: 0.18 },
          { label: '下前角', u: 0.59, v: 0.84 },
        ],
      },
      {
        id: 'rear-door-l',
        name: '左后门',
        surface: 'left',
        uRange: [0.26, 0.56],
        vRange: [0.18, 0.84],
        sizeMm: { widthMm: 765, heightMm: 490 },
        referencePoints: [
          { label: '上前角', u: 0.56, v: 0.18 },
          { label: '下后角', u: 0.26, v: 0.84 },
        ],
      },
      {
        id: 'front-door-r',
        name: '右前门',
        surface: 'right',
        uRange: [0.03, 0.41],
        vRange: [0.18, 0.84],
        sizeMm: { widthMm: 970, heightMm: 490 },
        referencePoints: [
          { label: '上后角', u: 0.03, v: 0.18 },
          { label: '下前角', u: 0.41, v: 0.84 },
        ],
      },
      {
        id: 'rear-door-r',
        name: '右后门',
        surface: 'right',
        uRange: [0.44, 0.74],
        vRange: [0.18, 0.84],
        sizeMm: { widthMm: 765, heightMm: 490 },
        referencePoints: [
          { label: '上后角', u: 0.44, v: 0.18 },
          { label: '下前角', u: 0.74, v: 0.84 },
        ],
      },
    ],
    views: {
      front: [0, 0.14, 1],
      side: [1, 0.1, 0],
      top: [0, 1, 0.0001],
      rear: [0, 0.14, -1],
    },
  },
  {
    id: 'byd-atto3-eu-2025',
    name: '比亚迪 ATTO 3（近似模型）',
    subtitle: '欧洲 Comfort · 2025 年 4 月规格 · 按侧视轮廓生成',
    license: '项目生成的参数化几何，尺寸参考比亚迪欧洲规格册',
    note: '车长、车身宽度、车高和轴距按公开规格定标。前后围、灯具和门板曲面为估算，仅作外观排版预览。',
    kind: 'model',
    modelUrl: '/vehicles/byd-atto3-eu-2025/body.glb',
    format: 'glb',
    targetLength: 4.455,
    rotationY: 0,
    bodyMeshes: ['BodyPaintMesh'],
    paintMaterials: ['CarPaint'],
    dimensions: { length: 4455, width: 1875, height: 1615, wheelbase: 2720 },
    // 六面的探针来自该 GLB 的几何标定，extent 是投影画幅的米制尺寸。
    surfaces: {
      hood: {
        normal: [0, 1, 0], extent: [1.088, 1.158],
        probe: { origin: [0.5, 1.295, 0.775], dir: [0, -1, 0] },
      },
      roof: {
        normal: [0, 1, 0], extent: [0.938, 1.336],
        probe: { origin: [0.5, 1.598, 0.46], dir: [0, -1, 0] },
      },
      left: {
        normal: [-1, 0, 0], extent: [2.495, 0.808],
        probe: { origin: [-0.596, 0.45, 0.522], dir: [1, 0, 0] },
        mirrorable: true,
      },
      right: {
        normal: [1, 0, 0], extent: [2.495, 0.808],
        probe: { origin: [1.596, 0.45, 0.5], dir: [-1, 0, 0] },
        mirrorable: true,
      },
      front: {
        normal: [0, 0, 1], extent: [1.35, 0.485],
        probe: { origin: [0.5, 0.42, 1.587], dir: [0, 0, -1] },
      },
      rear: {
        normal: [0, 0, -1], extent: [1.35, 0.452],
        probe: { origin: [0.44, 0.46, -0.576], dir: [0, 0, 1] },
      },
    },
    views: {
      front: [0, 0.14, 1],
      side: [1, 0.1, 0],
      top: [0, 1, 0.0001],
      rear: [0, 0.14, -1],
    },
  },
  {
    id: 'toycar',
    name: 'Toy Car',
    subtitle: 'CC0 · Khronos glTF Sample Assets',
    license: 'CC0-1.0',
    kind: 'model',
    modelUrl: '/vehicles/toycar.glb',
    format: 'glb',
    targetLength: 4.4,
    rotationY: 0,
    bodyMeshes: ['ToyCar'],
    ignoreMeshes: ['Glass', 'Fabric'],
    surfaces: {
      hood: {
        normal: [0, 1, 0],
        extent: [1.15, 0.95],
        probe: { origin: [0.5, 1.9, 0.80], dir: [0, -1, 0] },
      },
      roof: {
        normal: [0, 1, 0],
        extent: [1.05, 1.15],
        probe: { origin: [0.5, 2.2, 0.44], dir: [0, -1, 0] },
      },
      left: {
        normal: [-1, 0, 0],
        extent: [2.4, 0.7],
        probe: { origin: [-1.4, 0.44, 0.5], dir: [1, 0, 0] },
        mirrorable: true,
      },
      right: {
        normal: [1, 0, 0],
        extent: [2.4, 0.7],
        probe: { origin: [2.4, 0.44, 0.5], dir: [-1, 0, 0] },
        mirrorable: true,
      },
      front: {
        normal: [0, 0, 1],
        extent: [1.3, 0.38],
        probe: { origin: [0.5, 0.36, 1.6], dir: [0, 0, -1] },
      },
      rear: {
        normal: [0, 0, -1],
        extent: [1.3, 0.42],
        probe: { origin: [0.5, 0.42, -0.7], dir: [0, 0, 1] },
      },
    },
    // 双门跑车：只有前门，没有后门——用来检验换车时「缺对应关系」的处理
    panels: [
      {
        id: 'front-door-l',
        name: '左前门',
        surface: 'left',
        uRange: [0.56, 0.9],
        vRange: [0.18, 0.84],
        sizeMm: { widthMm: 900, heightMm: 560 },
        referencePoints: [
          { label: '上后角', u: 0.9, v: 0.18 },
          { label: '下前角', u: 0.56, v: 0.84 },
        ],
      },
      {
        id: 'front-door-r',
        name: '右前门',
        surface: 'right',
        uRange: [0.1, 0.44],
        vRange: [0.18, 0.84],
        sizeMm: { widthMm: 900, heightMm: 560 },
        referencePoints: [
          { label: '上后角', u: 0.1, v: 0.18 },
          { label: '下前角', u: 0.44, v: 0.84 },
        ],
      },
    ],
    views: {
      front: [0, 0.14, 1],
      side: [1, 0.1, 0],
      top: [0, 1, 0.0001],
      rear: [0, 0.14, -1],
    },
  },
];

export const DEFAULT_VEHICLE_ID = 'g6-official';

export function getVehicle(id: string): VehicleSpec {
  return VEHICLES.find((v) => v.id === id) ?? VEHICLES[0];
}

/** 车型板件资料（车门等），没资料返回空数组 */
export function listVehiclePanels(vehicle: VehicleSpec): PanelSpec[] {
  return vehicle.panels ?? [];
}

export function listVehicleIds(): string[] {
  return VEHICLES.map((v) => v.id);
}

export const ALL_SURFACES: SurfaceId[] = ['hood', 'roof', 'left', 'right', 'front', 'rear'];

export function getAllSurfaces(): SurfaceId[] {
  return [...ALL_SURFACES];
}
/** 默认锚点布局：面内四角，A 左上、B 右上、C 左下、D 右下（面内坐标系，0 为面中心） */
export function defaultAnchorsForSurface(surface: SurfaceId): Anchor[] {
  const layout: Array<[string, number, number]> = [
    ['A', -0.46, 0.42],
    ['B', 0.46, 0.42],
    ['C', -0.46, -0.42],
    ['D', 0.46, -0.42],
  ];
  return layout.map(([label, u, v]) => ({ id: `anc_${surface}_${label.toLowerCase()}`, surface, label, u, v }));
}
