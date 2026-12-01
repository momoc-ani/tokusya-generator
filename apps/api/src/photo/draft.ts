import {
  defaultAnchorsForSurface,
  listVehiclePanels,
  type Decal,
  type DesignDoc,
  type MediaAsset,
  type PanelSpec,
  type PhotoCalibration,
  type VehicleSpec,
} from '@tokusya/shared';
import { quadCenter, mapPhotoPoint } from './frame';

export interface PhotoDraftInput {
  vehicle: VehicleSpec;
  panel: PanelSpec;
  photo: MediaAsset;
  corners: PhotoCalibration['corners'];
  pattern: MediaAsset;
  /** 图案在照片上的落点（0..1）；不给就用板件四角的透视中心 */
  point?: [number, number];
  /** 照片上标定的板件实测宽高，缺省用板件资料 */
  sizeMm?: { widthMm: number; heightMm: number };
  /** 图案的物理宽度（毫米） */
  decalWidthMm: number;
  name?: string;
}

export interface PhotoDraftResult {
  input: {
    name: string;
    vehicleId: string;
    referenceImageUrl: string;
    photo: PhotoCalibration;
    sizeSource: 'photo';
    anchors: ReturnType<typeof defaultAnchorsForSurface>;
    camera: { yaw: number; pitch: number; distance: number };
    decals: Decal[];
  };
  mapping: ReturnType<typeof mapPhotoPoint>;
  notes: string[];
}

/**
 * 照片建稿：把照片上的四角标定变成一条可编辑的贴花。
 * 只负责算参数，落库交给调用方，方便单测。
 */
export function buildPhotoDraft(input: PhotoDraftInput): PhotoDraftResult {
  const { vehicle, panel, photo, corners, pattern } = input;
  const sizeMm = resolvePanelSize(panel, vehicle, input.sizeMm);
  const aspect = photo.width && photo.height ? photo.width / photo.height : 1;
  const point = input.point ?? quadCenter(corners);
  const mapping = mapPhotoPoint(corners, panel, sizeMm, point, aspect);

  const surface = vehicle.surfaces[panel.surface];
  const surfaceWmm = surface.extent[0] * 1000;
  const surfaceHmm = surface.extent[1] * 1000;
  const imageAspect = pattern.height && pattern.width ? pattern.height / pattern.width : 1;
  const decalWidthMm = Math.min(input.decalWidthMm, sizeMm.widthMm);
  const decalHeightMm = decalWidthMm * imageAspect;

  const notes: string[] = [];
  if (!mapping.inside) notes.push('落点在标定框外，已照算但建议在画布上确认位置');
  if (decalWidthMm > sizeMm.widthMm * 0.9) notes.push('图案宽度接近整块板件，门缝余量可能不足');
  if (Math.abs(mapping.mmPerUnitX - mapping.mmPerUnitY) / mapping.mmPerUnitX > 0.25) {
    notes.push('照片横纵比例差较大（斜拍），落位误差会偏大，建议正对重拍或试贴复核');
  }

  const decal: Decal = {
    id: `dec_photo_${Date.now().toString(36)}`,
    name: `${pattern.name}（照片落位）`,
    url: pattern.url,
    surface: panel.surface,
    panelId: panel.id,
    sizing: 'fixed-mm',
    widthMm: Math.round(decalWidthMm),
    heightMm: Math.round(decalHeightMm),
    // 投标点算出来的是面板坐标（0..1，v 自上而下），贴花用的是面内坐标（−0.5..0.5，v 自下而上），
    // 与 panelPlacement/n() 同一套换算，否则落点会整体偏到面板右上方。
    u: Number((mapping.u - 0.5).toFixed(4)),
    v: Number((0.5 - mapping.v).toFixed(4)),
    width: Number((decalWidthMm / surfaceWmm).toFixed(4)),
    height: Number((decalHeightMm / surfaceHmm).toFixed(4)),
    rotation: 0,
    opacity: 1,
    blend: 'normal',
    flipX: false,
    visible: true,
    mediaId: pattern.id,
  };

  return {
    input: {
      name: input.name ?? `照片建稿 · ${vehicle.name} ${panel.name}`,
      vehicleId: vehicle.id,
      referenceImageUrl: photo.url,
      photo: { mediaId: photo.id, panelId: panel.id, corners, sizeMm },
      sizeSource: 'photo',
      anchors: defaultAnchorsForSurface(panel.surface),
      // yaw=90 对应车身右侧（相机 +X），-90 对应左侧；朝向写反会让贴花落在背对镜头的一面
      camera: { yaw: panel.surface === 'right' ? 90 : -90, pitch: 4, distance: 8.6 },
      decals: [decal],
    },
    mapping,
    notes,
  };
}

/**
 * 板件尺寸的取值优先级：调用方给的 > 板件资料 > 按面尺寸和板件范围推算。
 * 照片建稿必须有毫米基准，否则落位没法算物理尺寸。
 */
export function resolvePanelSize(
  panel: PanelSpec,
  vehicle: VehicleSpec,
  given?: { widthMm: number; heightMm: number },
) {
  if (given) return given;
  if (panel.sizeMm) return panel.sizeMm;
  const surface = vehicle.surfaces[panel.surface];
  return {
    widthMm: Math.round((panel.uRange[1] - panel.uRange[0]) * surface.extent[0] * 1000),
    heightMm: Math.round((panel.vRange[1] - panel.vRange[0]) * surface.extent[1] * 1000),
  };
}

/** 板件尺寸的取值优先级：照片标定 > 板件资料 */
export function panelSizeFor(panel: PanelSpec, design: DesignDoc) {
  return design.photo?.panelId === panel.id ? design.photo.sizeMm : panel.sizeMm;
}

export function findPanel(vehicle: VehicleSpec, panelId: string): PanelSpec | undefined {
  return listVehiclePanels(vehicle).find((p) => p.id === panelId);
}